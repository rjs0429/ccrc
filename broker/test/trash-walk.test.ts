import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Trash } from "../src/sessions/trash.ts";
import { tempDir } from "./helpers.ts";

const DAY = 86_400_000;
const root = fs.realpathSync(tempDir("ccrc-trash-walk-"));
const later = () => Date.now() + 8 * DAY;

// An item put in the trash folder `box` as a deletion leaves it: `<id>/meta.json` and `<id>/item`, made by fill().
function item(box: string, id: string, fill: (at: string) => void): string {
  fs.mkdirSync(path.join(box, id), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(box, id, "meta.json"), JSON.stringify({ path: path.join(root, "gone", id), kind: "folder", files: 1, folders: 1, at: Date.now() }));
  const at = path.join(box, id, "item");
  fs.mkdirSync(at);
  fill(at);
  return at;
}

const fsp = fs.promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
const open = fsp.open!;
let beforeOpen: ((p: string) => void) | undefined;
fsp.open = (...a: unknown[]) => {
  if (typeof a[0] === "string") beforeOpen?.(a[0]);
  return open(...a);
};

test("emptying the trash removes links as links, never what they lead to nor its permissions", async () => {
  const box = path.join(root, "trash-1");
  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(outside, "ro"), { recursive: true });
  fs.writeFileSync(path.join(outside, "o.txt"), "outside\n");
  fs.writeFileSync(path.join(outside, "ro", "r.txt"), "kept\n");
  fs.chmodSync(path.join(outside, "ro"), 0o555);
  item(box, "a1-00000001", (at) => {
    fs.symlinkSync(outside, path.join(at, "to-folder"));
    fs.symlinkSync(path.join(outside, "o.txt"), path.join(at, "to-file"));
    fs.symlinkSync(path.join(outside, "ro"), path.join(at, "to-ro"));
    fs.symlinkSync("/nonexistent/x", path.join(at, "nowhere"));
    fs.mkdirSync(path.join(at, "deep", "ro"), { recursive: true });
    fs.writeFileSync(path.join(at, "deep", "ro", "f.txt"), "in the item\n");
    fs.chmodSync(path.join(at, "deep", "ro"), 0o555);
  });
  assert.equal(await new Trash(() => box, later).sweep(), 1);
  assert.deepEqual(fs.readdirSync(box), []);
  assert.deepEqual([fs.readFileSync(path.join(outside, "o.txt"), "utf8"), fs.readFileSync(path.join(outside, "ro", "r.txt"), "utf8")], ["outside\n", "kept\n"]);
  assert.equal(fs.statSync(path.join(outside, "ro")).mode & 0o777, 0o555, "a folder a link leads to keeps its permissions");
  fs.chmodSync(path.join(outside, "ro"), 0o755);
});

test("a folder turned into a link while the trash empties is not followed, and its item keeps its time for the next sweep", async () => {
  const box = path.join(root, "trash-2");
  const other = path.join(root, "other");
  const stash = path.join(root, "stash");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "keep.txt"), "other\n");
  const at = item(box, "b2-00000002", (at) => {
    fs.mkdirSync(path.join(at, "swap"));
    fs.writeFileSync(path.join(at, "swap", "s.txt"), "in the item\n");
    fs.writeFileSync(path.join(at, "plain.txt"), "plain\n");
  });
  beforeOpen = (p) => {
    if (!p.startsWith("/proc/self/fd/") || !p.endsWith("/swap")) return;
    beforeOpen = undefined;
    fs.renameSync(path.join(at, "swap"), stash);
    fs.symlinkSync(other, path.join(at, "swap"));
  };
  const t = new Trash(() => box, later);
  try {
    assert.equal(await t.sweep(), 0, "the item does not go while its folder is swapped");
  } finally {
    beforeOpen = undefined;
  }
  assert.deepEqual(fs.readdirSync(other), ["keep.txt"], "what the link leads to stays");
  assert.ok(fs.existsSync(path.join(box, "b2-00000002", "meta.json")), "the item keeps its time");
  assert.deepEqual(await t.list(), [], "a week old, it is not listed");
  assert.equal(await t.sweep(), 1, "the next sweep takes it");
  assert.deepEqual([fs.readdirSync(other), fs.readdirSync(stash)], [["keep.txt"], ["s.txt"]]);
});

test("a deep item empties without leaving a file handle open", async () => {
  const box = path.join(root, "trash-3");
  item(box, "c3-00000003", (at) => {
    let dir = at;
    for (let i = 0; i < 200; i++) {
      dir = path.join(dir, "d");
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "f.txt"), String(i));
    }
  });
  const handles = () => fs.readdirSync("/proc/self/fd").length;
  const was = handles();
  assert.equal(await new Trash(() => box, later).sweep(), 1);
  assert.deepEqual(fs.readdirSync(box), []);
  assert.equal(handles(), was);
});
