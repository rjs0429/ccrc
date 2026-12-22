import { createContext } from "react";
import type { TempAvailability, TempChip, TempMark, TempRead, TempRequest, TempWhy } from "../../broker/src/protocol.ts";
import { k, t } from "./i18n/index.ts";

export const CHIPS: TempChip[] = ["isolated", "memory", "tryout", "custom"];

export const CHIP_NAME: Record<TempChip, string> = {
  isolated: k("완전 격리"),
  memory: k("기억 읽기 전용"),
  tryout: k("격리 수정"),
  custom: k("직접 선택"),
};

export const CHIP_LINE: Record<TempChip, string> = {
  isolated: k("나를 모르는 Claude, 아무것도 보존하지 않습니다"),
  memory: k("내 지침과 선택한 폴더를 읽기만 합니다. 변경해도 원본은 그대로입니다"),
  tryout: k("폴더를 수정해도 원본은 그대로 둡니다. 종료할 때 변경된 파일을 선택해 적용합니다"),
  custom: k("읽을 곳, 기억, 인터넷, 삭제 시점을 직접 선택합니다"),
};

const ERASED: Record<TempMark["erase"], string> = { end: k("종료 시 삭제"), reboot: k("재부팅 시 삭제") };

// Why temporary sessions, or trying out folders, do not work on the laptop, by the broker's code; its English line
// stays beside it for what the code does not say.
const WHY: Record<TempWhy, string> = {
  missing: k("필요한 프로그램(bwrap·socat·unshare)이 노트북에 없습니다"),
  old_unshare: k("노트북의 unshare(util-linux)가 2.38보다 오래되었습니다"),
  apparmor: k("AppArmor가 사용자 네임스페이스를 차단하고 있습니다"),
  no_userns: k("노트북에서 사용자 네임스페이스를 사용할 수 없습니다"),
  no_overlay: k("사용자 네임스페이스 안에서 overlay를 사용할 수 없습니다"),
  not_linux: k("Linux 노트북에서만 가능합니다"),
  failed: k("노트북에서 확인하지 못했습니다"),
};

export const chipName = (chip: TempChip): string => t(CHIP_NAME[chip]);
export const eraseName = (erase: TempMark["erase"]): string => t(ERASED[erase]);

// The chip and when the session is erased, as the list and the chat header show them, with a note when it outgrew its
// space.
export function markText(mark: TempMark): string {
  return [chipName(mark.chip), eraseName(mark.erase), mark.full ? t("공간 부족") : ""].filter(Boolean).join(" · ");
}

// Why the laptop cannot do it, or undefined when it can; `english`: the broker's line, for a code it does not word.
export function whyNot(av: TempAvailability | undefined, what: "sandbox" | "tryout"): { text: string; english?: string } | undefined {
  if (!av || av[what]) return undefined;
  const code = av.code?.[what];
  const english = av.why?.[what];
  return { text: code && Object.hasOwn(WHY, code) ? t(WHY[code]) : t(WHY.failed), ...(english ? { english } : {}) };
}

// What a temporary session is asked for, as the new-session screen holds it. folders: those given, in the order picked;
// tried: the ones of them a custom session tries out. handoff and memoryDirs: the blocks that are on unless turned off.
export interface TempDraft {
  on: boolean;
  chip: TempChip;
  folders: string[];
  tried: string[];
  read: TempRead;
  memory: "none" | "copy";
  mcp: boolean;
  net: boolean;
  erase: TempMark["erase"];
  place: "memory" | "disk";
  handoff: boolean;
  memoryDirs: boolean;
  block: string[];
}

export const FOLDERS_MAX = 8;
export const BLOCK_MAX = 32;

export const NO_TEMP: TempDraft = {
  on: false,
  chip: "isolated",
  folders: [],
  tried: [],
  read: "temp",
  memory: "none",
  mcp: false,
  net: true,
  erase: "end",
  place: "memory",
  handoff: true,
  memoryDirs: true,
  block: [],
};

// What a chip's rules are, as the custom choices start from them.
export function chipRules(d: TempDraft): Pick<TempDraft, "read" | "memory" | "erase" | "tried"> {
  if (d.chip === "memory") return { read: d.folders.length ? "allow" : "temp", memory: "copy", erase: "reboot", tried: [] };
  if (d.chip === "tryout") return { read: "allow", memory: "copy", erase: "reboot", tried: d.folders.slice(0, 1) };
  return { read: "temp", memory: "none", erase: "end", tried: [] };
}

export function tempRequest(d: TempDraft): TempRequest {
  if (d.chip === "isolated") return { chip: "isolated" };
  if (d.chip === "memory") return { chip: "memory", ...(d.folders.length ? { folders: d.folders.map((path) => ({ path, mode: "read" as const })) } : {}) };
  if (d.chip === "tryout") return { chip: "tryout", folders: d.folders.slice(0, 1).map((path) => ({ path, mode: "tryout" as const })) };
  const folders = d.read === "allow" ? d.folders.map((path) => ({ path, mode: d.tried.includes(path) ? ("tryout" as const) : ("read" as const) })) : [];
  return {
    chip: "custom",
    read: d.read,
    ...(folders.length ? { folders } : {}),
    ...(d.block.length ? { block: d.block } : {}),
    keep: { handoff: d.handoff, memory: d.memoryDirs },
    memory: d.memory,
    mcp: d.mcp,
    net: d.net,
    erase: d.erase,
    place: d.place,
  };
}

// The folders the draft gives the session, and which of them it tries out.
export function draftFolders(d: TempDraft): { path: string; tryout: boolean }[] {
  if (d.chip === "isolated" || (d.chip === "custom" && d.read === "temp")) return [];
  if (d.chip === "tryout") return d.folders.slice(0, 1).map((path) => ({ path, tryout: true }));
  return d.folders.map((path) => ({ path, tryout: d.chip === "custom" && d.tried.includes(path) }));
}

export const draftErase = (d: TempDraft): TempMark["erase"] => (d.chip === "custom" ? d.erase : chipRules(d).erase);

// As many files as the broker takes in one request that applies, copies or makes a patch of them (its TEMP_COPY_MAX).
const PART_MAX = 500;

export const inParts = <T>(list: T[]): T[][] => Array.from({ length: Math.ceil(list.length / PART_MAX) }, (_, i) => list.slice(i * PART_MAX, (i + 1) * PART_MAX));

// Why the start waits for more, or undefined when the draft can go.
export function draftProblem(d: TempDraft, av: TempAvailability | undefined): string | undefined {
  if (!d.on) return undefined;
  const sandbox = whyNot(av, "sandbox");
  if (sandbox) return t("임시 세션을 시작할 수 없습니다: {why}", { why: sandbox.text });
  if (d.chip === "tryout" && !d.folders.length) return t("격리 수정할 폴더를 선택하세요");
  const tried = draftFolders(d).some((f) => f.tryout);
  const tryout = tried ? whyNot(av, "tryout") : undefined;
  if (tryout) return t("폴더를 격리 수정할 수 없습니다: {why}", { why: tryout.text });
  return undefined;
}

// A block entry the broker takes: an absolute path, or a file name of letters, digits and . _ - * (with a letter or
// digit), within 256 characters.
export function blockProblem(v: string): string | undefined {
  if (!v || v.length > 256) return t("256자 이내의 절대 경로나 파일 이름을 입력하세요");
  if (v.startsWith("/")) return v === "/" || v.split("/").includes("..") ? t("/ 전체나 ..가 포함된 경로는 차단할 수 없습니다") : undefined;
  return /^[A-Za-z0-9._*-]+$/.test(v) && /[A-Za-z0-9]/.test(v) ? undefined : t("파일 이름은 영문·숫자와 . _ - *만 사용합니다. 경로는 /로 시작하세요");
}

// What blocked a tool call in a temporary session, as Claude Code words it: a file tool reaching outside the working
// folders, a deny rule or the sandbox keeping a file from it, the network kept closed or refused on the phone, a folder
// given to read only.
export type Blocked = "outside" | "rule" | "net" | "refused" | "readonly";

export function blockedBy(text: string): Blocked | undefined {
  if (/blockReadsOutsideWorkingDirectories|blockWritesOutsideWorkingDirectories/.test(text)) return "outside";
  if (/denied by your permission settings|keeps off limits to the file tools/.test(text)) return "rule";
  if (/deny network-outbound \S+ \(user denied\)/.test(text)) return "refused";
  if (/deny network-outbound/.test(text)) return "net";
  if (/Read-only file system/.test(text)) return "readonly";
  if (/: Permission denied\b|PermissionError: \[Errno 13\]/.test(text)) return "rule";
  return undefined;
}

const BLOCKED: Record<Blocked, string> = {
  outside: k("차단 · 임시 세션 규칙 · 작업 폴더 밖"),
  rule: k("차단 · 임시 세션 규칙 · 차단한 파일"),
  net: k("차단 · 임시 세션 규칙 · 인터넷 차단"),
  refused: k("차단 · 인터넷 접속 거부"),
  readonly: k("차단 · 임시 세션 규칙 · 읽기 전용 폴더"),
};

export const blockedText = (b: Blocked): string => t(BLOCKED[b]);

// A host on the user's own network or given by number, which a sandboxed command may reach once allowed: numbers (any
// name whose last label URLs read as one, digits or 0x hex), IPv6 literals, single names and the names local networks
// and tailnets use, with or without the final dot.
export function innerHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/:\d+$/, "").replace(/\.+$/, "");
  if (h.includes(":") || /^(\d+|0x[\da-f]*)$/.test(h.slice(h.lastIndexOf(".") + 1))) return true;
  if (!h.includes(".")) return true;
  return /\.(local|lan|home|internal|intranet|corp|localdomain|home\.arpa|ts\.net)$/.test(h);
}

// A name a session made, as the phone shows it: each character that hides or reorders what is shown (controls, format
// characters such as bidirectional overrides, line separators, invisible fillers) written out as ⟨U+XXXX⟩.
export function shownName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);
}

// Opens the rule sheet of the temporary session on screen; a tool card there marks a call its rules blocked.
export const TempRulesLink = createContext<(() => void) | null>(null);
