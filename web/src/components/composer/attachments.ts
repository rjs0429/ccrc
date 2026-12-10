import { useSyncExternalStore } from "react";
import type { ReattachResult, UploadInfo, UserAttachment } from "../../../../broker/src/protocol.ts";
import { ApiError, api } from "../../api.ts";
import { t } from "../../i18n/index.ts";
import { sizeText } from "../../labels.ts";
import type { SentImage } from "../../sentPreviews.ts";
import { call, holdReload, loggedOut, toast } from "../../state.ts";
import type { ReattachFailure } from "../messageActions.ts";
import { LEVELS, LOWEST, MAX_ATTACHMENTS, MAX_MESSAGE_BYTES, fitSize, guessBytes, keptAsIs, plan, type Size, type Sizer } from "./attachPlan.ts";

type Kind = UploadInfo["kind"];

export interface Attachment {
  key: number;
  name: string;
  kind: Kind;
  // What the chip shows: the object URL of a small copy of the image as it is sent, or the broker's copy.
  thumb?: string;
  image?: Blob;
  progress: number;
  uploaded?: UploadInfo;
  // The bytes it is sent as, once known.
  size?: number;
  // An image's size as sent.
  px?: Size;
}

const MB = 1024 * 1024;
// The short side of the small copy that chips and sent messages' thumbnails draw: the larger of the two, a sent
// message's, at three device pixels per CSS pixel. A phone keeps each image it draws decoded at full size.
const THUMB_SIDE = 216;
// The broker's limits per file.
const LIMITS: Record<Kind, number> = { image: 5 * MB, pdf: 10 * MB, text: 200 * 1024 };
const LIMIT_LABEL: Record<Kind, string> = { image: "5MB", pdf: "10MB", text: "200KB" };
// The image types the broker serves from a transcript.
export const SERVED_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "gif", "webp", "heic", "heif"]);
const TEXT_EXT = (
  "txt md markdown rst csv tsv log json jsonl yaml yml toml ini cfg conf env xml html htm svg css scss less js mjs cjs jsx ts mts cts tsx " +
  "vue svelte py rb go rs java kt kts scala gradle swift m c h cc cpp hpp cs php pl lua r dart ex exs hs sql graphql proto sh bash zsh fish " +
  "ps1 bat dockerfile makefile cmake tf nix diff patch lock"
).split(" ");

// One list for images and documents, so iOS offers its library, camera and files in a single menu.
export const ATTACH_ACCEPT = ["image/*", "application/pdf", ".pdf", "text/*", ...TEXT_EXT.map((e) => `.${e}`)].join(",");

// Attachments are kept per session, and for the new-session screen under this name whatever folder it starts in.
export const NEW_SESSION_SCOPE = "new";

// What a picked image is made as at a level: its own file, or a JPEG made for that level.
type Shape = number | "asis";

// A picked image, kept whole while the app is open so that it is always made from the original.
interface Source {
  file: File;
  // undefined until read; null when the browser cannot read it, so it goes as it is.
  dims?: Size | null;
  made?: { shape: Shape; blob: Blob; px?: Size };
  // The bytes it came to as each shape it was made as.
  sizes: Map<Shape, number>;
}

// What came of the picks into one message, told once its images have settled: the files left out for their format, for
// their own size, past the count and past the bytes, and the level the images were at before.
interface Batch {
  picked: number;
  formats: string[];
  large: { name: string; kind: Kind }[];
  over: number;
  dropped: number;
  from: number;
}

const lists = new Map<string, Attachment[]>();
// The level the images of each message are made at; it only goes down until the message is sent or emptied.
const levels = new Map<string, number>();
const sources = new Map<number, Source>();
// Documents waiting for their upload.
const files = new Map<number, File>();
const aborts = new Map<number, AbortController>();
const batches = new Map<string, Batch>();
const running = new Set<string>();
const listeners = new Set<() => void>();
const NONE: Attachment[] = [];
let seq = 0;
holdReload(() => lists.size > 0);

function set(scope: string, list: Attachment[]): void {
  if (list.length) lists.set(scope, list);
  else {
    lists.delete(scope);
    levels.delete(scope);
  }
  for (const l of listeners) l();
}

// The broker's copy of a file, deleted once no chip holds it. The files of a message that goes out leave their chips
// without this.
function forget(upload: UploadInfo | undefined): void {
  if (upload) api.forgetUpload(upload.id).catch(() => {});
}

// Wherever the attachment is now, as a fork's files move to the fork. Answers whether it is still there.
function patch(key: number, p: Partial<Attachment>): boolean {
  for (const [scope, list] of lists) {
    const a = list.find((x) => x.key === key);
    if (!a) continue;
    if ("uploaded" in p && a.uploaded !== p.uploaded) forget(a.uploaded);
    set(scope, list.map((x) => (x.key === key ? { ...x, ...p } : x)));
    return true;
  }
  return false;
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

// The files attached to the next message of a session; they stay while the app is open.
export function useAttachments(sessionId?: string): Attachment[] {
  return useSyncExternalStore(subscribe, () => (sessionId ? lists.get(sessionId) : undefined) ?? NONE);
}

// The level the images of a message are made at, an index of LEVELS.
export function useAttachLevel(scope: string): number {
  return useSyncExternalStore(subscribe, () => levels.get(scope) ?? 0);
}

function drop(a: Attachment): void {
  aborts.get(a.key)?.abort();
  aborts.delete(a.key);
  sources.delete(a.key);
  files.delete(a.key);
  forget(a.uploaded);
  if (a.thumb?.startsWith("blob:")) URL.revokeObjectURL(a.thumb);
}

export function removeAttachment(sessionId: string, key: number): void {
  const list = lists.get(sessionId) ?? [];
  list.filter((a) => a.key === key).forEach(drop);
  set(sessionId, list.filter((a) => a.key !== key));
}

export function clearAttachments(sessionId: string): void {
  (lists.get(sessionId) ?? []).forEach(drop);
  batches.delete(sessionId);
  set(sessionId, []);
}

// Where the broker serves an image of a user message from the session's transcript; index counts its images and documents.
export function messageImageUrl(sessionId: string, messageId: string, index: number): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/attachments/${index}`;
}

// Attaches again to a composer (scope) the images and documents of a message the session holds, which the broker
// uploads anew from the transcript at the size they were sent; they show at once and wait like uploads. replace: they
// take the place of what the composer had. Those past the count or the bytes one message carries are left out. Answers
// why each one that could not be was left out.
export async function reattachMessage(scope: string, sessionId: string, messageId: string, list: UserAttachment[], replace = false): Promise<ReattachFailure[]> {
  if (replace) clearAttachments(scope);
  if (!list.length) return [];
  const have = lists.get(scope) ?? [];
  const level = levels.get(scope) ?? 0;
  let bytes = have.reduce((n, a) => n + sizer(a, 1)(level).bytes, 0);
  let fit = 0;
  while (fit < list.length && have.length + fit < MAX_ATTACHMENTS && bytes + list[fit].size <= MAX_MESSAGE_BYTES) bytes += list[fit++].size;
  const placed: Attachment[] = list.slice(0, fit).map((a, i) => ({
    key: ++seq,
    name: a.name || (a.kind === "image" ? t("이미지") : t("문서")),
    kind: a.kind === "image" ? "image" : a.mediaType === "application/pdf" ? "pdf" : "text",
    ...(a.kind === "image" && SERVED_IMAGES.has(a.mediaType) ? { thumb: messageImageUrl(sessionId, messageId, i) } : {}),
    progress: 0,
    size: a.size,
  }));
  const skipped = list.slice(fit).map((_, i): ReattachFailure => (have.length + fit + i >= MAX_ATTACHMENTS ? "too_many" : "over_total"));
  set(scope, [...(lists.get(scope) ?? []), ...placed]);
  let result: ReattachResult;
  try {
    result = await call(sessionId, "reattach", { messageId });
  } catch {
    placed.forEach((a) => removeAttachment(scope, a.key));
    return [...placed.map((): ReattachFailure => "failed"), ...skipped];
  }
  const failures = placed.flatMap((a, i): ReattachFailure[] => {
    const f = result.files[i];
    if (f && "upload" in f) {
      if (!patch(a.key, { uploaded: f.upload, name: f.upload.name, kind: f.upload.kind, size: f.upload.size, progress: 1 })) forget(f.upload);
      else if (a.thumb) void readSize(a.thumb).then((px) => px && patch(a.key, { px }));
      return [];
    }
    removeAttachment(scope, a.key);
    return [f ? f.failed : "gone"];
  });
  return [...failures, ...skipped];
}

// Hands the files attached in one place, all uploaded, over to another, as a fork's message goes to the fork.
export function moveAttachments(from: string, to: string): void {
  const list = lists.get(from) ?? [];
  if (!list.length) return;
  const level = Math.max(levels.get(from) ?? 0, levels.get(to) ?? 0);
  lists.delete(from);
  levels.delete(from);
  batches.delete(from);
  set(to, [...(lists.get(to) ?? []), ...list]);
  levels.set(to, level);
  void pump(to);
}

// Empties the list of a message that went out; its images pass to the caller, one entry per attachment, with their
// chips' small copies.
export function takeAttachments(sessionId: string): SentImage[] {
  const list = lists.get(sessionId) ?? [];
  const sent = list.map((a): SentImage =>
    a.image ? { url: URL.createObjectURL(a.image), thumb: a.thumb?.startsWith("blob:") ? a.thumb : undefined, blob: a.image, name: a.name, file: sources.get(a.key)?.file } : undefined,
  );
  for (const a of list) {
    sources.delete(a.key);
    files.delete(a.key);
    aborts.delete(a.key);
  }
  batches.delete(sessionId);
  set(sessionId, []);
  return sent;
}

// Attaches again the files of a message taken back, from the originals kept of its images (in attachment order);
// answers how many could not be, such as documents or a message sent from another device.
export function reattach(sessionId: string, attachments: UserAttachment[], images: SentImage[]): number {
  const picked: File[] = [];
  attachments.forEach((a, i) => {
    const image = images[i];
    if (!image) return;
    URL.revokeObjectURL(image.url);
    if (image.thumb) URL.revokeObjectURL(image.thumb);
    picked.push(image.file ?? new File([image.blob], image.name, { type: image.blob.type || a.mediaType }));
  });
  addFiles(sessionId, picked);
  return attachments.length - picked.length;
}

function kindOf(file: File): Kind | undefined {
  const ext = file.name.includes(".") ? (file.name.split(".").pop() ?? "").toLowerCase() : "";
  if (file.type === "application/pdf" || ext === "pdf") return "pdf";
  if ((file.type.startsWith("image/") && file.type !== "image/svg+xml") || IMAGE_EXT.has(ext)) return "image";
  if (file.type.startsWith("text/") || /json|xml|yaml/.test(file.type) || TEXT_EXT.includes(ext) || !ext) return "text";
  return undefined;
}

// An image's size as the browser shows it, read without drawing it; null when the browser cannot read it.
function readSize(src: Blob | string): Promise<Size | null> {
  const url = typeof src === "string" ? src : URL.createObjectURL(src);
  return new Promise((resolve) => {
    const img = new Image();
    const done = (size: Size | null) => {
      img.onload = img.onerror = null;
      img.removeAttribute("src");
      if (typeof src !== "string") URL.revokeObjectURL(url);
      resolve(size);
    };
    img.onload = () => done(img.naturalWidth && img.naturalHeight ? { w: img.naturalWidth, h: img.naturalHeight } : null);
    img.onerror = () => done(null);
    img.src = url;
  });
}

// A decoded image drawn at a size: as JPEG on white like other formats Claude does not read, or as PNG with its
// transparency.
async function draw(img: HTMLImageElement, size: Size, quality: number, png = false): Promise<Blob | undefined> {
  const canvas = document.createElement("canvas");
  try {
    canvas.width = size.w;
    canvas.height = size.h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.imageSmoothingQuality = "high";
    if (!png) {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, size.w, size.h);
    }
    ctx.drawImage(img, 0, 0, size.w, size.h);
    return (await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, png ? "image/png" : "image/jpeg", quality))) ?? undefined;
  } catch {
    return undefined;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// The original decoded once: made at a size when one is given, and its small copy, which keeps the transparency of an
// original that goes as it is.
async function render(file: File, size: Size | undefined, quality: number): Promise<{ blob?: Blob; thumb?: Blob }> {
  const url = URL.createObjectURL(file);
  const img = new Image();
  try {
    img.src = url;
    await img.decode();
    const blob = size ? await draw(img, size, quality) : undefined;
    const k = Math.min(1, THUMB_SIDE / Math.min(img.naturalWidth, img.naturalHeight));
    const small = { w: Math.max(1, Math.round(img.naturalWidth * k)), h: Math.max(1, Math.round(img.naturalHeight * k)) };
    const thumb = await draw(img, small, 0.8, !size && file.type !== "image/jpeg");
    return { blob, thumb };
  } catch {
    return {};
  } finally {
    img.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

function shapeOf(s: Source, level: number): Shape {
  return !s.dims || keptAsIs(s.file.type, s.file.size, s.dims, level) ? "asis" : level;
}

// What an attachment comes to at a level: what it was made as, or a guess scaled by what the images made so far came to.
function sizer(a: Attachment, ratio: number): Sizer {
  const s = sources.get(a.key);
  if (!s?.dims) return () => ({ bytes: a.size ?? s?.file.size ?? 0 });
  const dims = s.dims;
  return (level) => {
    const shape = shapeOf(s, level);
    const known = shape === "asis" ? s.file.size : s.sizes.get(shape);
    return known === undefined ? { bytes: guessBytes(dims, level) * ratio, guess: true } : { bytes: known };
  };
}

// How the images made so far in a message compare with their guesses, when any was made.
function calibration(list: Attachment[]): number | undefined {
  let made = 0;
  let guessed = 0;
  for (const a of list) {
    const s = sources.get(a.key);
    if (!s?.dims) continue;
    for (const [shape, bytes] of s.sizes) {
      if (shape === "asis") continue;
      made += bytes;
      guessed += guessBytes(s.dims, shape);
    }
  }
  return guessed ? Math.min(5, Math.max(0.2, made / guessed)) : undefined;
}

// The bytes of all the files at a level when each is known there.
function knownTotal(list: Attachment[], level: number): number | undefined {
  let total = 0;
  for (const a of list) {
    const s = sizer(a, 1)(level);
    if (s.guess) return undefined;
    total += s.bytes;
  }
  return total;
}

// The first file, in order, past which the known bytes overflow at a level; -1 when none does yet.
function overflow(list: Attachment[], level: number): number {
  let total = 0;
  for (const [i, a] of list.entries()) {
    const s = sizer(a, 1)(level);
    if (s.guess) return -1;
    if ((total += s.bytes) > MAX_MESSAGE_BYTES) return i;
  }
  return -1;
}

function batchOf(scope: string): Batch {
  let b = batches.get(scope);
  if (!b) batches.set(scope, (b = { picked: 0, formats: [], large: [], over: 0, dropped: 0, from: levels.get(scope) ?? 0 }));
  return b;
}

// The images of a message go down to a level together; those made for another are made again.
function lower(scope: string, level: number): void {
  levels.set(scope, level);
  for (const a of lists.get(scope) ?? []) {
    const s = sources.get(a.key);
    if (!s?.made || s.made.shape === shapeOf(s, level)) continue;
    aborts.get(a.key)?.abort();
    aborts.delete(a.key);
    patch(a.key, { uploaded: undefined, progress: 0 });
  }
}

function uploadError(e: unknown, name: string, kind: Kind): string {
  const status = e instanceof ApiError ? e.status : 0;
  if (status === 413) return t("파일이 너무 큽니다 ({name}, 최대 {limit})", { name, limit: LIMIT_LABEL[kind] });
  if (status === 415) return t("보낼 수 없는 파일 형식입니다 ({name})", { name });
  return t("파일을 업로드하지 못했습니다 ({name})", { name });
}

function upload(scope: string, a: Attachment, blob: Blob): void {
  const abort = new AbortController();
  aborts.set(a.key, abort);
  const fail = (e: unknown) => {
    removeAttachment(scope, a.key);
    if (e instanceof ApiError && e.status === 401) loggedOut("expired");
    else toast(uploadError(e, a.name, a.kind));
  };
  if (blob.size > LIMITS[a.kind]) return fail(new ApiError(413, {}));
  api.upload(blob, a.name, (progress) => !abort.signal.aborted && patch(a.key, { progress }), abort.signal).then(
    (uploaded) => {
      if (abort.signal.aborted || !patch(a.key, { uploaded, name: uploaded.name, kind: uploaded.kind, size: uploaded.size, progress: 1 })) forget(uploaded);
    },
    (e: unknown) => !abort.signal.aborted && fail(e),
  );
}

// Makes an image for a level from its original and shows its small copy; its upload starts once the level holds. One
// the browser cannot read goes as it is and shows no picture.
async function make(a: Attachment, level: number): Promise<void> {
  const s = sources.get(a.key)!;
  const shape = shapeOf(s, level);
  const size = s.dims && shape !== "asis" ? fitSize(s.dims, LEVELS[level].side) : undefined;
  const r = s.dims ? await render(s.file, size, LEVELS[level].quality) : {};
  if (sources.get(a.key) !== s) return;
  const made = r.blob && size ? { shape, blob: r.blob, px: size } : { shape, blob: s.file as Blob, px: s.dims ?? undefined };
  s.made = made;
  s.sizes.set(shape, made.blob.size);
  for (const list of lists.values()) for (const x of list) if (x.key === a.key && x.thumb) URL.revokeObjectURL(x.thumb);
  const name = made.blob === s.file ? s.file.name : `${s.file.name.replace(/\.[^.]*$/, "") || "image"}.jpg`;
  const shown = r.thumb ?? (s.dims ? made.blob : undefined);
  patch(a.key, { name, thumb: shown && URL.createObjectURL(shown), image: made.blob, size: made.blob.size, px: made.px, uploaded: undefined, progress: 0 });
}

// One step of settling a message's files: read the new images' sizes, choose the level, leave out what does not fit even
// at the lowest, start the uploads of what is ready and make the next image. Answers whether there is more to do.
async function step(scope: string): Promise<boolean> {
  const list = lists.get(scope);
  if (!list) return false;
  const unread = list.map((a) => sources.get(a.key)).find((s) => s && s.dims === undefined);
  if (unread) {
    unread.dims = await readSize(unread.file);
    return true;
  }
  const level = levels.get(scope) ?? 0;
  const ratio = calibration(list);
  const next = plan(
    list.map((a) => sizer(a, ratio ?? 1)),
    level,
  ).level;
  if (next > level && (ratio !== undefined || (knownTotal(list, level) ?? 0) > MAX_MESSAGE_BYTES)) {
    lower(scope, ratio !== undefined ? next : level + 1);
    return true;
  }
  const cut = level === LOWEST ? overflow(list, level) : -1;
  if (cut >= 0) {
    batchOf(scope).dropped += list.length - cut;
    list.slice(cut).forEach(drop);
    set(scope, list.slice(0, cut));
    return true;
  }
  for (const a of list) {
    if (a.uploaded || aborts.has(a.key)) continue;
    const s = sources.get(a.key);
    const doc = files.get(a.key);
    if (s?.made && s.made.shape === shapeOf(s, level)) upload(scope, a, s.made.blob);
    else if (doc) upload(scope, a, doc);
  }
  const todo = list.find((a) => {
    const s = sources.get(a.key);
    return s && s.made?.shape !== shapeOf(s, level);
  });
  if (!todo) return false;
  await make(todo, level);
  return true;
}

// Tells once what came of the picks: the level the images went down to, and what was left out and why.
function settle(scope: string): void {
  const b = batches.get(scope);
  batches.delete(scope);
  const list = lists.get(scope) ?? [];
  if (!b) return;
  const level = levels.get(scope) ?? 0;
  const made = list.some((a) => typeof sources.get(a.key)?.made?.shape === "number");
  const lowered = level > b.from && made ? t("사진이 많아 긴 변 {side}px로 줄였습니다", { side: LEVELS[level].side }) : "";
  const left = b.formats.length + b.large.length + b.over + b.dropped;
  if (!b.over && !b.dropped && b.formats.length + b.large.length <= 1) {
    const one = b.formats.length
      ? t("보낼 수 없는 파일 형식입니다 ({name})", { name: b.formats[0] })
      : b.large.length
        ? uploadError(new ApiError(413, {}), b.large[0].name, b.large[0].kind)
        : "";
    const said = [lowered, one].filter(Boolean).join(". ");
    if (said) toast(said);
    return;
  }
  const reasons: [number, string][] = [
    [b.over, t("{n}개 초과", { n: MAX_ATTACHMENTS })],
    [b.dropped, t("{max} 초과", { max: `${MAX_MESSAGE_BYTES / MB}MB` })],
    [b.large.length, t("크기 초과")],
    [b.formats.length, t("첨부할 수 없는 형식")],
  ];
  const why = reasons
    .filter(([n]) => n > 0)
    .map(([n, reason], _, all) => (all.length > 1 ? t("{reason} {n}개", { reason, n }) : reason))
    .join(", ");
  const room = sizeText(Math.max(0, MAX_MESSAGE_BYTES - list.reduce((n, a) => n + (a.uploaded?.size ?? a.size ?? 0), 0)));
  const said = t("{picked}개 중 {added}개를 추가했습니다. {left}개는 제외했습니다 ({why}) · 남은 용량 {room}", { picked: b.picked, added: b.picked - left, left, why, room });
  toast(lowered ? `${lowered}. ${said}` : said);
}

// Settles a message's files, one step at a time, until nothing is left to do; a pick while it runs joins in.
async function pump(scope: string): Promise<void> {
  if (running.has(scope)) return;
  running.add(scope);
  try {
    while (await step(scope));
  } finally {
    running.delete(scope);
  }
  settle(scope);
}

// Adds the picked files in order, as many as one message takes, and settles them: images are made at the largest size
// Claude gets, all of a message's images going down a level together when they do not fit, and each uploads once made.
export function addFiles(sessionId: string, picked: File[]): void {
  const b = batchOf(sessionId);
  b.picked += picked.length;
  const list = lists.get(sessionId) ?? [];
  const added: Attachment[] = [];
  for (const file of picked) {
    const kind = kindOf(file);
    if (!kind) {
      b.formats.push(file.name);
      continue;
    }
    if (list.length + added.length >= MAX_ATTACHMENTS) {
      b.over++;
      continue;
    }
    if (kind !== "image" && file.size > LIMITS[kind]) {
      b.large.push({ name: file.name, kind });
      continue;
    }
    const a: Attachment = { key: ++seq, name: file.name, kind, progress: 0, ...(kind === "image" ? {} : { size: file.size }) };
    if (kind === "image") sources.set(a.key, { file, sizes: new Map() });
    else files.set(a.key, file);
    added.push(a);
  }
  if (added.length) set(sessionId, [...list, ...added]);
  void pump(sessionId);
}
