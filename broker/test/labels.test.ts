import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelOption } from "../src/protocol.ts";
import { effortLevels, errorText, fastReasonText, findModel, hostLabel, inboxNotes, loggedOutText, modelLabel, modelOffers, noteText, toolLabel } from "../../web/src/labels.ts";

test("the errors a stopped session's chips can meet read in Korean", () => {
  for (const message of ["session is starting", "session started meanwhile", "unknown model"]) assert.match(errorText(message), /[가-힣]/, message);
  assert.equal(errorText("something new"), "something new");
});

test("a tool goes by its own name, except the chart tool", () => {
  assert.deepEqual(["Bash", "mcp__easel__chart", "mcp__other__chart", ""].map(toolLabel), ["Bash", "차트", "mcp__other__chart", "도구"]);
});

test("Fast mode's notes and reasons read in Korean; a broker session's opt-in is no reason", () => {
  assert.equal(noteText("fast", "credits"), "Fast 모드: 사용 크레딧이 소진되어 표준 속도로 보냅니다");
  assert.equal(noteText("fast", "extra_usage_disabled"), "Fast 모드를 켜지 못했습니다. 사용 크레딧이 꺼져 있습니다 (claude.ai 설정 > 사용량)");
  assert.equal(noteText("fast", "sdk_opt_in_required"), "Fast 모드를 켜지 못했습니다. 지금은 사용할 수 없습니다");
  assert.equal(fastReasonText("sdk_opt_in_required"), undefined);
  assert.equal(fastReasonText(undefined), undefined);
  assert.equal(fastReasonText("brand_new"), "지금은 사용할 수 없습니다 (brand_new)");
  for (const reason of ["free", "preference", "model_not_allowed", "network_error", "not_first_party", "disabled_by_env", "unknown", "pending"]) {
    assert.match(fastReasonText(reason) ?? "", /[가-힣]/, reason);
  }
});

test("a model's entry says whether it runs in Fast mode, can turn Thinking off, and holds Effort at High with Thinking off", () => {
  const models: ModelOption[] = [
    { value: "default", resolved: "claude-opus-5-5", label: "Default", fast: true, thinkingOff: false },
    { value: "claude-opus-5", resolved: "claude-opus-5", label: "Opus 5", fast: true, thinkingOff: true },
  ];
  assert.deepEqual(modelOffers(models, "default"), { fast: true, thinkingOff: false, capped: false });
  assert.deepEqual(modelOffers(models, "claude-opus-5[1m]"), { fast: true, thinkingOff: true, capped: true });
  assert.deepEqual(modelOffers(models, "claude-other-1"), { fast: false, thinkingOff: undefined, capped: false });
  assert.deepEqual(modelOffers(models), { fast: false, thinkingOff: undefined, capped: false });
});

const ALL = ["low", "medium", "high", "xhigh", "max"] as const;
const MODELS: ModelOption[] = [
  { value: "default", resolved: "claude-opus-5-5", label: "Default (recommended)", efforts: [...ALL] },
  { value: "opus", resolved: "claude-opus-5-5", label: "Opus 5.5", efforts: [...ALL] },
  { value: "sonnet", resolved: "claude-sonnet-5-5", label: "Sonnet 5.5", efforts: ["low", "medium", "high"] },
  { value: "claude-haiku-4-5-20251001", resolved: "claude-haiku-4-5-20251001", label: "Haiku 4.5" },
];

test("a 1M context model the list does not name takes its base model's name and Effort levels", () => {
  assert.equal(findModel(MODELS, "claude-opus-5-5[1m]"), undefined);
  assert.equal(modelLabel(MODELS, "claude-opus-5-5[1m]"), "Opus 5.5 (1M)");
  assert.deepEqual(effortLevels(MODELS, "claude-opus-5-5[1m]"), [...ALL]);
  assert.deepEqual(effortLevels(MODELS, "claude-sonnet-5-5[1m]"), ["low", "medium", "high"]);
  assert.equal(modelLabel(MODELS, "claude-fable-5-1[1m]"), "Fable 5.1 (1M)");
  assert.deepEqual(effortLevels(MODELS, "claude-fable-5-1[1m]"), [...ALL]);
});

test("a 1M context entry of its own wins over the base model", () => {
  const own: ModelOption = { value: "opus[1m]", resolved: "claude-opus-5-5[1m]", label: "Opus 5.5 (1M context)", efforts: ["high", "max"] };
  assert.equal(findModel([...MODELS, own], "claude-opus-5-5[1m]"), own);
  assert.equal(modelLabel([...MODELS, own], "claude-opus-5-5[1m]"), "Opus 5.5 (1M context)");
  assert.deepEqual(effortLevels([...MODELS, own], "claude-opus-5-5[1m]"), ["high", "max"]);
});

test("Effort is left out only for a known model without levels and no level set", () => {
  assert.equal(effortLevels(MODELS, "claude-haiku-4-5-20251001"), undefined);
  assert.deepEqual(effortLevels(MODELS, "claude-haiku-4-5-20251001", "high"), [...ALL]);
  assert.deepEqual(effortLevels(MODELS, undefined), [...ALL]);
  assert.deepEqual(effortLevels([], "claude-opus-5-5[1m]"), [...ALL]);
  assert.equal(modelLabel(MODELS, "claude-opus-5-5"), "Opus 5.5");
});

test("a model the list does not name is called by its family and version", () => {
  assert.equal(modelLabel([], "claude-fable-5-2"), "Fable 5.2");
  assert.equal(modelLabel([], "claude-fable-5-2[1m]"), "Fable 5.2 (1M)");
  assert.equal(modelLabel([], "claude-opus-5"), "Opus 5");
  assert.equal(modelLabel([], "claude-sonnet-5-5"), "Sonnet 5.5");
  assert.equal(modelLabel([], "claude-haiku-5-5"), "Haiku 5.5");
  assert.equal(modelLabel([], "claude-haiku-4-5-20251001"), "Haiku 4.5");
  assert.equal(modelLabel([], "claude-sonnet-4-20250514"), "Sonnet 4");
  assert.equal(modelLabel([], "claude-opus-4-8@20260101"), "Opus 4.8");
  assert.equal(modelLabel([], "claude-opus-4-8-v1:0"), "Opus 4.8");
  assert.equal(modelLabel([], "claude-opus-5-20260101[1m]"), "Opus 5 (1M)");
  assert.equal(modelLabel([], "opus"), "opus");
  assert.equal(modelLabel([], "my-gateway-model"), "my-gateway-model");
});

test("a start refused for a missing folder and Claude Code's spawn failures read in Korean", () => {
  assert.equal(errorText("working folder is missing: /home/someone/tmp/x"), "작업 폴더가 없어 세션을 시작할 수 없습니다: ~/tmp/x");
  const launch =
    "Claude Code native binary at /home/u/.local/bin/claude exists but failed to launch. This usually means the binary does not match this system's libc — e.g. spawning a musl-linked binary on a glibc Linux host fails because the musl dynamic loader (/lib/ld-musl-*) is missing. Specify a matching binary with options.pathToClaudeCodeExecutable.";
  assert.match(errorText(launch), /^Claude Code를 실행하지 못했습니다/);
  assert.doesNotMatch(errorText(launch), /musl/);
  assert.equal(
    errorText("Claude Code native binary not found at /opt/claude. Please ensure Claude Code is installed via native installer or specify a valid path with options.pathToClaudeCodeExecutable."),
    "Claude Code 실행 파일을 찾을 수 없습니다: /opt/claude",
  );
  assert.equal(errorText("Claude Code executable not found at /opt/cli.js. Is options.pathToClaudeCodeExecutable set?"), "Claude Code 실행 파일을 찾을 수 없습니다: /opt/cli.js");
  assert.equal(errorText("Failed to spawn Claude Code process: spawn EACCES"), "Claude Code를 실행하지 못했습니다 (spawn EACCES)");
  assert.equal(errorText("Claude Code process exited with code 1. stderr: No conversation found with session ID: abc"), "대화 기록을 찾지 못해 이 세션을 계속 실행할 수 없습니다");
  assert.equal(errorText("Claude Code process exited with code 2"), "Claude Code가 종료되었습니다 (코드 2)");
  assert.equal(errorText("Claude Code process exited with code 3. stderr: boom"), "Claude Code가 종료되었습니다 (코드 3): boom");
  assert.equal(errorText("Claude Code process terminated by signal SIGKILL"), "Claude Code가 강제로 종료되었습니다 (SIGKILL)");
  assert.equal(noteText("error", "Claude Code process exited with code 2"), "오류: Claude Code가 종료되었습니다 (코드 2)");
  assert.equal(noteText("error", "API Error: 529"), "오류: API Error: 529");
  assert.equal(noteText("unsent", "이 사진도 봐줘", 2), "Claude Code가 받지 못한 메시지 (첨부 2개): 이 사진도 봐줘");
  assert.equal(noteText("unsent", undefined, 1), "Claude Code가 받지 못한 메시지 (첨부 1개)");
});

test("taking back a message VS Code's wrapper no longer holds reads as already received", () => {
  for (const message of ["rejected by the wrapper: message not allowed", "message is no longer queued"]) {
    assert.equal(errorText(message), "Claude Code가 이미 받은 메시지라 되돌릴 수 없습니다", message);
  }
});

test("a login ended because its device may no longer come in says so; a reason the app does not know says nothing", () => {
  assert.equal(loggedOutText("not_allowed"), "이 기기의 접속이 더 이상 허용되지 않아 로그아웃되었습니다.");
  assert.equal(loggedOutText("logout"), "로그아웃되었습니다.");
  assert.equal(loggedOutText("some_later_reason"), undefined);
});

test("a request refused for the page's address or its device reads in Korean", () => {
  assert.equal(errorText("unknown_host"), "노트북이 아직 이 주소를 확인하지 못했습니다");
  assert.equal(errorText("not_allowed"), "이 기기는 노트북에 접속할 수 없습니다");
});

test("a rename refused by the broker, Claude Code or an old wrapper reads in Korean", () => {
  assert.equal(errorText("title must be non-empty"), "이름을 입력하세요");
  assert.equal(errorText("cannot rename while open in Terminal"), "터미널에서 열려 있어 여기서는 이름을 변경할 수 없습니다. 그곳에서 변경하거나 닫은 후 다시 시도하세요");
  assert.match(errorText("session_id is not the current session"), /^VS Code에서 이 세션이 다른 대화로 변경되었습니다/);
  assert.match(errorText("rejected by the wrapper: request not allowed"), /VS Code에서 세션을 다시 연 후/);
});

test("a session open in the background says so, and where a message to it waits for approval", () => {
  assert.equal(hostLabel("Background"), "백그라운드");
  assert.deepEqual(inboxNotes("Background", { gate: "approve" }), [
    { text: "다른 세션 메시지로 전달됩니다. Claude가 중요한 작업은 백그라운드 세션에서 다시 묻습니다." },
    { text: "claude agents에서 이 세션을 열어 승인해야 전달됩니다.", warn: true },
  ]);
  assert.deepEqual(inboxNotes("Terminal", { gate: "approve" })[1], { text: "터미널에서 승인해야 전달됩니다.", warn: true });
  assert.equal(errorText("session is open in Background"), "백그라운드에서 열려 있어 원격으로 실행할 수 없습니다");
});
