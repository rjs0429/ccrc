import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-mark-")));
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = path.join(home, ".config");
process.env.XDG_STATE_HOME = path.join(home, ".local", "state");
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
for (const k of ["CCRC_CONFIG_DIR", "CCRC_STATE_DIR", "CCRC_DATA_DIR"]) delete process.env[k];
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { listPage } = await import("../src/explorer.ts");
const { accessOf } = await import("../src/file-scope.ts");
const { guardOf, markListing } = await import("../src/sessions/file-items.ts");

test("marking a page of the explorer compares each entry's paths a few times, however many places are refused", async () => {
  const proj = path.join(home, "proj");
  const page = path.join(proj, "page");
  for (let i = 0; i < 100; i++) {
    fs.mkdirSync(path.join(page, `d${i}`), { recursive: true });
    fs.writeFileSync(path.join(page, `f${i}.txt`), "x");
  }
  // Each link in Claude Code's folder makes a refused place of where it leads.
  fs.mkdirSync(path.join(home, ".claude"));
  for (let i = 0; i < 40; i++) {
    fs.mkdirSync(path.join(home, "kept", `k${i}`), { recursive: true });
    fs.symlinkSync(path.join(home, "kept", `k${i}`), path.join(home, ".claude", `l${i}`));
  }
  const a = accessOf({ own: [proj], near: [], files: [], bases: [proj] }, [], undefined);
  const listing = await listPage(page, a, 0);
  const relative = path.relative;
  let calls = 0;
  path.relative = (from: string, to: string) => (calls++, relative(from, to));
  try {
    await markListing(await guardOf(a, [proj]), listing);
  } finally {
    path.relative = relative;
  }
  assert.equal(listing.make, true);
  assert.deepEqual(
    listing.entries.filter((e) => e.fixed).map((e) => e.name),
    [],
  );
  assert.ok(calls <= 20 * listing.entries.length, `${calls} path comparisons for ${listing.entries.length} entries`);
});
