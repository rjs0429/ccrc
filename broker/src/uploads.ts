import fs from "node:fs";
import path from "node:path";
import { isUtf8 } from "node:buffer";
import { randomBytes } from "node:crypto";
import { ensureDir } from "./config.ts";
import { attachedFiles, imageType } from "./sessions/attachments.ts";
import type { ContentBlock } from "./sessions/core.ts";
import type { ReattachedFile, UploadInfo } from "./protocol.ts";

type Kind = UploadInfo["kind"];

const MB = 1024 * 1024;
const LIMITS: Record<Kind, number> = { image: 5 * MB, pdf: 10 * MB, text: 200 * 1024 };
// The largest body the upload route reads.
export const MAX_UPLOAD_BYTES = 10 * MB;
// All attachments of a message reach Claude Code base64-encoded in one line, which has to pass the wrapper link.
export const MAX_MESSAGE_BYTES = 10 * MB;
// The most that line may hold of them as JSON, a text document's escapes included, so that with a message's longest
// text it stays within the link's buffer.
export const MAX_MESSAGE_LINE = 15 * MB;
const KEEP_MS = 24 * 3600_000;
const SWEEP_MS = 3600_000;
const ID = /^[0-9a-f]{32}$/;
// A page that gives up an upload before it reads the answer never learns its id: it deletes it by the key it sent with
// it, for this long after the upload or the deletion, whichever came first.
export const UPLOAD_KEY = /^[0-9a-f]{32}$/;
const KEY_MS = 10 * 60_000;
const KEYS_KEPT = 500;
const STORED = /^[0-9a-f]{32}(\.json)?$/;

const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "gif", "webp"]);
const TEXT_EXT = new Set(
  (
    "txt md markdown rst adoc org tex csv tsv log json jsonl ndjson yaml yml toml ini cfg conf properties env xml html htm svg css scss sass less " +
    "js mjs cjs jsx ts mts cts tsx vue svelte astro py pyi ipynb rb go rs java kt kts scala groovy gradle swift m mm c h cc cpp cxx hh hpp hxx cs fs " +
    "php pl pm lua r dart ex exs erl hrl hs ml mli clj cljs elm zig nim jl sql graphql gql proto thrift sh bash zsh fish ps1 bat cmd " +
    "dockerfile makefile mk cmake tf hcl nix diff patch lock gitignore gitattributes editorconfig"
  ).split(" "),
);
const TEXT_NAMES = new Set(["makefile", "dockerfile", "license", "readme", "changelog", "procfile", "gemfile", "rakefile", "jenkinsfile"]);
const TEXT_MIME = new Set(["application/json", "application/xml", "application/yaml", "application/x-yaml", "application/javascript", "application/x-sh", "application/toml", "application/sql"]);

// An upload the route answers with an HTTP status; `message` is the error code sent to the client, `cause` what the
// system said, for the log.
export class UploadError extends Error {
  status: number;

  constructor(status: number, code: string, cause?: unknown) {
    super(code, cause === undefined ? undefined : { cause });
    this.status = status;
  }
}

interface Stored {
  name: string;
  kind: Kind;
  mediaType: string;
  size: number;
  at: number;
}

function isText(data: Buffer, name: string, ext: string, mime: string): boolean {
  const known = TEXT_EXT.has(ext) || TEXT_NAMES.has(name.toLowerCase()) || mime.startsWith("text/") || TEXT_MIME.has(mime) || /\+(json|xml)$/.test(mime);
  return known && isUtf8(data) && !data.includes(0);
}

// The kind is decided by the content; the name and the browser's type only say which kinds to try.
function detect(data: Buffer, name: string, mime: string): { kind: Kind; mediaType: string } | undefined {
  const ext = path.extname(name).slice(1).toLowerCase() || (name.startsWith(".") ? name.slice(1).toLowerCase() : "");
  const image = imageType(data);
  if (image && (mime.startsWith("image/") || IMAGE_EXT.has(ext))) return { kind: "image", mediaType: image };
  if ((mime === "application/pdf" || ext === "pdf") && data.subarray(0, 1024).includes("%PDF-")) return { kind: "pdf", mediaType: "application/pdf" };
  if (isText(data, name, ext, mime)) return { kind: "text", mediaType: "text/plain" };
  return undefined;
}

function cleanName(name: string): string {
  const base = name.replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "").split(/[\\/]/).pop() ?? "";
  return base.trim().slice(0, 200) || "file";
}

// The block the VS Code extension builds for the same file.
function block(s: Stored, data: Buffer): ContentBlock {
  if (s.kind === "image") return { type: "image", source: { type: "base64", media_type: s.mediaType, data: data.toString("base64") } };
  if (s.kind === "pdf") return { type: "document", source: { type: "base64", media_type: "application/pdf", data: data.toString("base64") }, title: s.name };
  return { type: "document", source: { type: "text", media_type: "text/plain", data: data.toString("utf8").replace(/^\uFEFF/, "") }, title: s.name };
}

// Files uploaded from the web client for the next message, kept briefly on this machine.
export class Uploads {
  readonly dir: string;
  private sweeper: NodeJS.Timeout;
  // How many messages being made read each upload.
  private held = new Map<string, number>();
  // Uploads by their page's key, and keys deleted before their upload was saved.
  private keyed = new Map<string, { id: string; at: number }>();
  private dropped = new Map<string, number>();

  constructor(dir: string) {
    this.dir = dir;
    ensureDir(dir);
    fs.chmodSync(dir, 0o700);
    void this.sweep();
    this.sweeper = setInterval(() => void this.sweep(), SWEEP_MS);
    this.sweeper.unref();
  }

  async save(data: Buffer, name: string, mime: string): Promise<UploadInfo> {
    if (!data.length) throw new UploadError(400, "empty");
    const type = detect(data, name, mime);
    if (!type) throw new UploadError(415, "unsupported");
    if (data.length > LIMITS[type.kind]) throw new UploadError(413, "too_large");
    const id = randomBytes(16).toString("hex");
    const stored: Stored = { name: cleanName(name), ...type, size: data.length, at: Date.now() };
    // A file not saved whole leaves nothing behind.
    try {
      await fs.promises.mkdir(this.dir, { recursive: true, mode: 0o700 });
      await fs.promises.writeFile(path.join(this.dir, id), data, { mode: 0o600, flag: "wx" });
      await fs.promises.writeFile(path.join(this.dir, `${id}.json`), JSON.stringify(stored), { mode: 0o600, flag: "wx" });
    } catch (e) {
      await this.take([id]).catch(() => {});
      const full = ["ENOSPC", "EDQUOT"].includes((e as NodeJS.ErrnoException).code ?? "");
      throw new UploadError(full ? 507 : 500, full ? "no_space" : "failed", e);
    }
    return { id, name: stored.name, kind: stored.kind, size: stored.size };
  }

  // The images and documents among a message's blocks uploaded again, in the order the message holds them, the first `max`.
  async again(blocks: readonly Record<string, unknown>[], max = Infinity): Promise<ReattachedFile[]> {
    const out: ReattachedFile[] = [];
    for (const f of attachedFiles(blocks, max)) {
      if ("failed" in f) out.push(f);
      else
        out.push(
          await this.save(f.data, f.name, f.mediaType).then(
            (upload) => ({ upload }),
            (e: unknown) => ({ failed: e instanceof UploadError && e.status === 413 ? ("too_large" as const) : ("unreadable" as const) }),
          ),
        );
    }
    return out;
  }

  // Claude Code content blocks for uploaded files, in the given order.
  async blocks(ids: string[]): Promise<ContentBlock[]> {
    for (const id of ids) this.held.set(id, (this.held.get(id) ?? 0) + 1);
    try {
      const stored = await Promise.all(ids.map((id) => this.stored(id)));
      if (stored.reduce((n, s) => n + s.size, 0) > MAX_MESSAGE_BYTES) throw Error("attachments too large");
      const blocks = await Promise.all(ids.map(async (id, i) => block(stored[i], await this.read(id))));
      if (Buffer.byteLength(JSON.stringify(blocks)) > MAX_MESSAGE_LINE) throw Error("attachments too large");
      return blocks;
    } finally {
      for (const id of ids) {
        const n = this.held.get(id)! - 1;
        if (n) this.held.set(id, n);
        else this.held.delete(id);
      }
    }
  }

  // Removes uploads now, for a message that leaves nothing on this machine.
  async take(ids: string[]): Promise<void> {
    for (const id of ids.filter((i) => ID.test(i))) for (const name of [id, `${id}.json`]) await fs.promises.rm(path.join(this.dir, name), { force: true });
  }

  // Removes an upload taken out of a message before it was sent, unless a message is being made from it. Answers what
  // was removed, if anything.
  async forget(id: string): Promise<Stored | undefined> {
    if (!ID.test(id)) throw new UploadError(400, "invalid");
    const meta = await fs.promises.readFile(path.join(this.dir, `${id}.json`), "utf8").catch(() => undefined);
    if (this.held.has(id)) return undefined;
    await this.take([id]);
    try {
      return meta === undefined ? undefined : (JSON.parse(meta) as Stored);
    } catch {
      return undefined;
    }
  }

  // Notes a saved upload's key; false when the key was deleted first, and the upload is then the caller's to remove.
  claim(key: string, id: string): boolean {
    this.prune();
    if (this.dropped.delete(key)) return false;
    this.keyed.set(key, { id, at: Date.now() });
    return true;
  }

  // Removes the upload saved with the key, or the one saved with it later. Answers what was removed now, if anything.
  async forgetKey(key: string): Promise<Stored | undefined> {
    if (!UPLOAD_KEY.test(key)) throw new UploadError(400, "invalid");
    this.prune();
    const kept = this.keyed.get(key);
    if (!kept) {
      this.dropped.set(key, Date.now());
      return undefined;
    }
    this.keyed.delete(key);
    return this.forget(kept.id);
  }

  private prune(now = Date.now()): void {
    for (const [key, k] of this.keyed) if (now - k.at > KEY_MS || this.keyed.size > KEYS_KEPT) this.keyed.delete(key);
    for (const [key, at] of this.dropped) if (now - at > KEY_MS || this.dropped.size > KEYS_KEPT) this.dropped.delete(key);
  }

  // Removes uploads older than a day.
  async sweep(now = Date.now()): Promise<void> {
    let names: string[];
    try {
      names = await fs.promises.readdir(this.dir);
    } catch {
      return;
    }
    for (const name of names.filter((n) => STORED.test(n))) {
      const file = path.join(this.dir, name);
      try {
        if (now - (await fs.promises.stat(file)).mtimeMs > KEEP_MS) await fs.promises.rm(file, { force: true });
      } catch {}
    }
  }

  private async stored(id: string): Promise<Stored> {
    if (!ID.test(id)) throw Error("invalid request");
    let s: Stored;
    try {
      s = JSON.parse(await fs.promises.readFile(path.join(this.dir, `${id}.json`), "utf8")) as Stored;
    } catch {
      throw Error("attachment expired");
    }
    if (!(s.kind in LIMITS) || typeof s.size !== "number" || !(Date.now() - s.at <= KEEP_MS)) throw Error("attachment expired");
    return s;
  }

  private async read(id: string): Promise<Buffer> {
    try {
      return await fs.promises.readFile(path.join(this.dir, id));
    } catch {
      throw Error("attachment expired");
    }
  }
}
