import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import type { Audit } from "../src/audit.ts";
import { FileWatch } from "../src/file-watch.ts";
import { placeAccess, type Place, type ScopeDeps } from "../src/file-scope.ts";
import type { FileSearch, FileView, FolderListing } from "../src/protocol.ts";
import { registerFiles } from "../src/routes/files.ts";
import type { RouteDeps } from "../src/routes/types.ts";
import { listFolder } from "../src/sessions/file-read.ts";
import { forgetLinkedSecrets, isSecretPath } from "../src/sessions/secret-paths.ts";
import { tempDir } from "./helpers.ts";

const home = fs.realpathSync(tempDir("ccrc-home-"));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_CONFIG_DIR = path.join(home, ".config", "ccrc");
process.env.CCRC_STATE_DIR = path.join(home, ".local", "state", "ccrc");

function tree(files: Record<string, string>, root: string): string {
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  return root;
}

const link = (to: string, at: string) => {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.symlinkSync(to, at);
};

// A dotfiles folder whose files the home folder's secrets link to, kept in git.
const dot = tree(
  {
    "ssh/config": "Host needle\n",
    "ssh/known": "needle\n",
    netrc: "machine needle\n",
    "gh/hosts.yml": "token: needle\n",
    "claude/settings.json": '{"env":{"K":"needle"}}\n',
    "aws/creds": "needle\n",
    "notes.md": "needle\n",
  },
  path.join(home, "dotfiles"),
);
const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=a@example.com", "-c", "user.name=a", "-c", "commit.gpgSign=false", "-C", dot, ...args], { stdio: "ignore" });
git("init", "-q");
git("add", ".");
git("commit", "-qm", "init");
link(path.join(dot, "ssh"), path.join(home, ".ssh"));
link(path.join(dot, "netrc"), path.join(home, ".netrc"));
link("../../dotfiles/gh/hosts.yml", path.join(home, ".config", "gh", "hosts.yml"));
link(path.join(dot, "claude", "settings.json"), path.join(home, ".claude", "settings.json"));
link(path.join(dot, "aws", "creds"), path.join(home, ".aws", "credentials"));
link(home, path.join(home, ".gnupg"));
link(path.dirname(home), path.join(home, ".docker"));
forgetLinkedSecrets();

const SECRET = ["ssh", "ssh/config", "ssh/known", "netrc", "gh/hosts.yml", "claude/settings.json", "aws/creds"];

function manager(start: string) {
  return {
    fileAccess: async () => ({ start, fileRoots: [] }),
    fileRoots: () => [],
    roots: () => [],
    liveSession: () => undefined,
    transcriptFile: async () => undefined,
    list: async () => [],
  };
}

async function server(start: string) {
  const app = Fastify({ logger: false });
  app.decorateRequest("device", "");
  app.addHook("onRequest", async (req) => {
    req.device = "local";
  });
  const audit = { log: () => {} } as unknown as Audit;
  const deps = { audit, hub: { fileChanged: () => {} }, requireAuth: async () => {}, manager: manager(start), leases: { current: () => ({ tokenHash: "lease-1" }) }, passkeys: { stepUpMinutes: 7, due: () => false } };
  await registerFiles(app, { ...deps, claudeSettings: { file: "/nonexistent/settings.json" } } as unknown as RouteDeps);
  const get = (url: string) => app.inject({ method: "GET", url: `/api/sessions/s1${url}` });
  const q = (p: string) => encodeURIComponent(p);
  return {
    list: async (p: string) => {
      const r = await get(`/files/list?path=${q(p)}`);
      return r.statusCode === 200 ? (r.json() as FolderListing).entries.map((e) => e.name) : r.statusCode;
    },
    search: async (p: string, s: string, mode: "name" | "text") => ((await get(`/files/search?path=${q(p)}&q=${q(s)}&mode=${mode}`)).json() as FileSearch).hits.map((h) => path.relative(p, h.path)),
    view: (p: string) => get(`/file?href=${q(p)}`),
    raw: (p: string) => get(`/file/raw?path=${q(p)}`),
    edit: (p: string) => get(`/file/edit?path=${q(p)}`),
    history: (p: string) => get(`/file/history?path=${q(p)}`),
    head: (p: string) => get(`/file/history/version?path=${q(p)}&id=head`),
  };
}

test("a secret of the home folder kept elsewhere through a link is a secret where it lies", () => {
  for (const rel of SECRET) assert.ok(isSecretPath(path.join(dot, rel)), rel);
  assert.ok(isSecretPath(path.join(dot, "SSH", "Config")), "compared as a file system may fold the name");
  for (const p of [dot, path.join(dot, "notes.md"), path.join(dot, "gh"), path.join(dot, "aws"), home, path.join(home, "notes.md")]) assert.ok(!isSecretPath(p), p);

  link(path.join(dot, "notes.md"), path.join(home, ".pgpass"));
  forgetLinkedSecrets();
  assert.ok(isSecretPath(path.join(dot, "notes.md")));
  fs.unlinkSync(path.join(home, ".pgpass"));
  forgetLinkedSecrets();
  assert.ok(!isSecretPath(path.join(dot, "notes.md")));
});

test("a secret is named as a file system that folds case may name it: ſ, ß, a joiner, a dot at the end", () => {
  const p = path.join(home, "p");
  for (const q of [path.join(p, ".ſsh", "config"), path.join(p, ".ßh", "config"), path.join(p, ".e\u{200b}nv"), path.join(p, "id_rsa."), path.join(home, ".claude", "ſettings.json"), path.join(dot, "ſsh", "config"), path.join(dot, "ssh.", "config")]) {
    assert.ok(isSecretPath(q), q);
  }
  for (const q of [path.join(p, "notes."), path.join(p, "ssh", "config"), path.join(dot, "ſshx")]) assert.ok(!isSecretPath(q), q);
});

test("in the folder such links lead to, they are not listed, found, shown, opened, watched nor read at HEAD", async () => {
  const s = await server(dot);
  assert.deepEqual(await s.list(dot), ["aws", "claude", "gh", "notes.md"]);
  for (const rel of ["gh", "claude", "aws"]) assert.deepEqual(await s.list(path.join(dot, rel)), [], rel);
  assert.equal(await s.list(path.join(dot, "ssh")), 403);
  const folder = (await s.view(dot)).json() as FileView;
  assert.deepEqual(folder.entries?.map((e) => e.name), ["aws", "claude", "gh", "notes.md"]);
  for (const name of ["config", "known", "netrc", "hosts", "settings", "creds"]) assert.deepEqual(await s.search(dot, name, "name"), [], name);
  assert.deepEqual(await s.search(dot, "needle", "text"), ["notes.md"]);

  for (const rel of SECRET.slice(1)) {
    const p = path.join(dot, rel);
    for (const [how, r] of [["view", await s.view(p)], ["raw", await s.raw(p)], ["edit", await s.edit(p)], ["history", await s.history(p)], ["head", await s.head(p)]] as const) {
      assert.equal(r.statusCode, 403, `${how} ${rel}`);
    }
  }
  const notes = path.join(dot, "notes.md");
  for (const r of [await s.view(notes), await s.edit(notes), await s.history(notes), await s.head(notes)]) assert.equal(r.statusCode, 200);

  const deps: ScopeDeps = { manager: manager(dot), claudeSettings: () => "/nonexistent" };
  const watch = new FileWatch({ access: (place: Place, device: string) => placeAccess(deps, place, device).catch(() => undefined), claudeWrote: async () => false, post: () => {} });
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const sid = "00000000-0000-4000-8000-000000000001";
  await watch.set([{ sessionId: sid, path: path.join(dot, "netrc"), sha256: sha("machine needle\n") }, { sessionId: sid, path: notes, sha256: sha("needle\n") }], "local");
  assert.equal(watch.size, 1, "only the file that is no secret is watched");
  watch.clear();
});

test("a link in a session folder to a secret of the home folder, or to where one lies, is left out with what is under it", async () => {
  const proj = tree({ "a.md": "" }, fs.realpathSync(tempDir()));
  link(path.join(home, ".ssh"), path.join(proj, "keys"));
  link(path.join(home, ".netrc"), path.join(proj, "n"));
  link(path.join(dot, "ssh"), path.join(proj, "k2"));
  link(path.join(dot, "claude", "settings.json"), path.join(proj, "s.json"));
  const s = await server(proj);
  assert.deepEqual(await s.list(proj), ["a.md"]);
  assert.deepEqual((await listFolder(proj, [proj])).entries.map((e) => e.name), ["a.md"]);
  for (const rel of ["keys/config", "n", "k2/config", "s.json"]) assert.equal((await s.view(path.join(proj, rel))).statusCode, 403, rel);
});
