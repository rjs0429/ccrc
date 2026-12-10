import assert from "node:assert/strict";
import { test } from "node:test";
import type { TempAvailability, TempWhy } from "../src/protocol.ts";
import { fileHunks } from "../../web/src/components/diff/hunks.ts";
import { setLang } from "../../web/src/i18n/index.ts";
import { errorText } from "../../web/src/labels.ts";
import { NO_TEMP, blockProblem, blockedBy, chipRules, draftFolders, draftProblem, innerHost, markText, shownName, tempRequest, whyNot, type TempDraft } from "../../web/src/temp.ts";

const AV: TempAvailability = { sandbox: true, tryout: true, free: { memory: 1e9, disk: 1e9 } };
const draft = (d: Partial<TempDraft>): TempDraft => ({ ...NO_TEMP, on: true, ...d });

test("each reason the broker gives for no temporary sessions reads in the phone's words, keeping its English line", () => {
  setLang("ko");
  const codes: TempWhy[] = ["missing", "old_unshare", "apparmor", "no_userns", "no_overlay", "not_linux", "failed"];
  const texts = codes.map((code) => whyNot({ ...AV, sandbox: false, code: { sandbox: code }, why: { sandbox: `why ${code}` } }, "sandbox"));
  assert.equal(new Set(texts.map((w) => w?.text)).size, codes.length);
  assert.ok(texts.every((w, i) => w?.english === `why ${codes[i]}` && /[가-힣]/.test(w.text)));
  assert.equal(whyNot({ ...AV, tryout: false, code: { tryout: "something_new" as TempWhy } }, "tryout")?.text, whyNot({ ...AV, tryout: false, code: { tryout: "failed" } }, "tryout")?.text);
  assert.equal(whyNot(AV, "sandbox"), undefined);
  assert.equal(whyNot(undefined, "tryout"), undefined);
});

test("a block entry is an absolute path without .. or a file name of letters, digits and . _ - *", () => {
  for (const ok of ["/srv/app/secrets", "*.sqlite", ".env.local", "id_ed25519", "HANDOFF.md"]) assert.equal(blockProblem(ok), undefined, ok);
  for (const bad of ["", "/", "../x", "/a/../b", "a b", "notes/x.md", "***", "x".repeat(257)]) assert.ok(blockProblem(bad), bad);
});

test("a tool error reads as blocked only in the words Claude Code and the sandbox use for a rule", () => {
  assert.equal(blockedBy("File is outside the working directory and blockReadsOutsideWorkingDirectories is set."), "outside");
  assert.equal(blockedBy("File is in a directory that is denied by your permission settings."), "rule");
  assert.equal(blockedBy("<sandbox_violations>deny network-outbound example.com:443</sandbox_violations>"), "net");
  assert.equal(blockedBy("<sandbox_violations>deny network-outbound example.org:443 (user denied)</sandbox_violations>"), "refused");
  assert.equal(blockedBy("touch: cannot touch '/srv/app/x': Read-only file system"), "readonly");
  assert.equal(blockedBy("cat: /home/user/.ssh/id_ed25519: Permission denied"), "rule");
  for (const plain of ["File does not exist.", "cat: nope.txt: No such file or directory", "Exit code 1"]) assert.equal(blockedBy(plain), undefined, plain);
});

test("a host on the user's own network or given by number warns; a public name does not", () => {
  for (const inner of ["192.0.2.10", "192.0.2.10:8080", "[2001:db8::1]", "2001:db8::1", "printer", "nas.local", "host-a.example.ts.net", "router.lan", "box.home.arpa"]) assert.ok(innerHost(inner), inner);
  for (const outer of ["example.com", "api.example.com:443", "registry.npmjs.org", "local.example.com"]) assert.ok(!innerHost(outer), outer);
});

test("a host URLs read as a number, or a local name ending in a dot, warns too", () => {
  for (const inner of ["0xc0.0x0.0x2.0xa", "0XC0.0.2.10", "0xc000020a", "3221225994", "0300.0.02.012", "192.0.2.10.", "printer.", "nas.local.", "host-a.example.ts.net.", "example.0x1", "example.123"]) {
    assert.ok(innerHost(inner), inner);
  }
  for (const outer of ["example.com.", "123.example.com", "0x1.example.com", "a1.example.com:443"]) assert.ok(!innerHost(outer), outer);
});

test("a name a session made shows its hidden characters written out", () => {
  assert.equal(shownName("report‮txt.exe"), "report⟨U+202E⟩txt.exe");
  assert.equal(shownName("pass​words⁦.txt"), "pass⟨U+200B⟩words⟨U+2066⟩.txt");
  assert.equal(shownName("bell\u0007\nline end"), "bell⟨U+0007⟩⟨U+000A⟩line⟨U+2028⟩end");
  assert.equal(shownName("blankㅤname"), "blank⟨U+3164⟩name");
  assert.equal(shownName("src/main.ts"), "src/main.ts");
  assert.equal(shownName("문서/보고서 초안.md"), "문서/보고서 초안.md");
});

test("each chip asks the broker for what it names; custom starts from the chip it was on", () => {
  assert.deepEqual(tempRequest(draft({ chip: "isolated", folders: ["/w/a"] })), { chip: "isolated" });
  assert.deepEqual(tempRequest(draft({ chip: "memory" })), { chip: "memory" });
  assert.deepEqual(tempRequest(draft({ chip: "memory", folders: ["/w/a", "/w/b"] })), { chip: "memory", folders: [{ path: "/w/a", mode: "read" }, { path: "/w/b", mode: "read" }] });
  assert.deepEqual(tempRequest(draft({ chip: "tryout", folders: ["/w/b", "/w/a"] })), { chip: "tryout", folders: [{ path: "/w/b", mode: "tryout" }] });
  const fromTryout = draft({ chip: "tryout", folders: ["/w/b", "/w/a"] });
  const custom = draft({ ...fromTryout, ...chipRules(fromTryout), chip: "custom", block: ["*.sqlite"], handoff: false });
  assert.deepEqual(tempRequest(custom), {
    chip: "custom",
    read: "allow",
    folders: [{ path: "/w/b", mode: "tryout" }, { path: "/w/a", mode: "read" }],
    block: ["*.sqlite"],
    keep: { handoff: false, memory: true },
    memory: "copy",
    mcp: false,
    net: true,
    erase: "reboot",
    place: "memory",
  });
  assert.deepEqual(draftFolders(draft({ chip: "custom", read: "temp", folders: ["/w/a"] })), []);
  assert.equal(tempRequest(draft({ chip: "custom", read: "temp", folders: ["/w/a"] })).folders, undefined);
});

test("a draft waits for a tryout folder, and for a laptop that can sandbox and try folders out", () => {
  setLang("ko");
  assert.equal(draftProblem(draft({ chip: "isolated" }), AV), undefined);
  assert.equal(draftProblem({ ...NO_TEMP, on: false }, { ...AV, sandbox: false }), undefined);
  assert.match(draftProblem(draft({ chip: "tryout" }), AV) ?? "", /격리 수정할 폴더/);
  assert.match(draftProblem(draft({ chip: "isolated" }), { ...AV, sandbox: false, code: { sandbox: "missing" } }) ?? "", /시작할 수 없습니다/);
  const tried = draft({ chip: "custom", read: "allow", folders: ["/w/a"], tried: ["/w/a"] });
  assert.match(draftProblem(tried, { ...AV, tryout: false, code: { tryout: "no_overlay" } }) ?? "", /격리 수정할 수 없습니다/);
  assert.equal(draftProblem({ ...tried, tried: [] }, { ...AV, tryout: false }), undefined);
});

test("the mark reads chip, erase and a full space, in either language", () => {
  setLang("ko");
  assert.equal(markText({ chip: "isolated", erase: "end" }), "완전 격리 · 종료 시 삭제");
  assert.equal(markText({ chip: "memory", erase: "reboot", full: true }), "기억 읽기 전용 · 재부팅 시 삭제 · 공간 부족");
  setLang("en");
  assert.equal(markText({ chip: "tryout", erase: "reboot" }), "Try out · Erased at reboot");
  setLang("ko");
});

test("the broker's refusals of a temporary session read in the phone's words", () => {
  setLang("ko");
  const said = [
    "folder holds a shell startup file, which Claude Code runs outside the sandbox",
    "folder is not allowed for a temporary session",
    "folders overlap",
    "temporary sessions cannot start here: bwrap is not installed",
    "stop the temporary session first",
    "not for a temporary session that is not running",
  ].map(errorText);
  assert.ok(said.every((s) => /[가-힣]/.test(s) && !/[a-z]{4,} [a-z]{4,}/.test(s)), JSON.stringify(said));
  assert.match(said[0], /셸 시작 파일/);
  setLang("en");
  assert.match(errorText("folder holds a shell startup file, which Claude Code runs outside the sandbox"), /^A folder that holds a shell startup file/);
  setLang("ko");
});

test("not_found, which the broker also says of routes and entries, reads as not found rather than as a missing file", () => {
  setLang("ko");
  assert.equal(errorText("not_found"), "찾을 수 없습니다");
  assert.equal(errorText("too_large"), "파일이 너무 큽니다");
});

test("a whole file's diff ends at its last line when both sides end with a newline", () => {
  const [h] = fileHunks("one\n", "two\n");
  assert.deepEqual(h.lines, ["-one", "+two"]);
  assert.deepEqual([h.oldStart, h.oldLines, h.newStart, h.newLines], [1, 1, 1, 1]);
  assert.deepEqual(fileHunks("same\n", "same\n"), []);
  assert.ok(fileHunks("a\n", "a").length > 0, "a newline taken away is a change");
  const long = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n") + "\n";
  const hunks = fileHunks(long, long.replace("l2\n", "L2\n").replace("l17\n", "L17\n"), 2);
  assert.deepEqual(
    hunks.map((x) => [x.oldStart, x.oldLines]),
    [
      [1, 5],
      [16, 5],
    ],
  );
});
