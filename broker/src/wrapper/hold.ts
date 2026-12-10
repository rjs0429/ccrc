import type { Lang } from "../lang.ts";

// What a VS Code tab and the phone are told when the session a tab opens is held by another process: it moved from an
// idle tab, or opened as a copy. The broker writes in the phone's language, the wrapper alone in its environment's.

export type HolderKind = "vscode" | "terminal" | "background" | "phone" | "other";

// The kind of process that holds a session, from the name the session registry gives it (live.ts), or "ccrc" for one the
// broker runs for the phone.
export function holderKind(host: string | undefined): HolderKind {
  return host === "VS Code" ? "vscode" : host === "Terminal" ? "terminal" : host === "Background" ? "background" : host === "ccrc" ? "phone" : "other";
}

export interface HoldText {
  holder: Record<HolderKind, string>;
  // For the tab that opened a copy: where the original is open, and whether a turn was running there; long: the broker
  // runs long work or a call that did not end in time in the original for the phone.
  copy: (holder: string, answering: boolean) => string;
  long: string;
  // For the tab the session moved to, and the one it moved from; continued: the tab runs on the turn the phone's session cut.
  moved: string;
  stopped: string;
  continued: string;
  // The start of a copy's name, the second copy of a copy being 2.
  copyPrefix: (n: number) => string;
}

const KO: HoldText = {
  holder: { vscode: "VS Code의 다른 탭", terminal: "터미널", background: "백그라운드 세션", phone: "휴대폰", other: "다른 Claude Code 프로세스" },
  copy: (h, answering) =>
    `이 대화는 ${h}에서 ${answering ? "답하는 중이라" : "열려 있어"} 복사본으로 열었습니다. 여기서 보내는 메시지는 원본에 전달되지 않습니다. 원본을 계속하려면 이 탭을 닫고 ${h}에서 계속하세요.`,
  long: "휴대폰에서 긴 작업(에이전트, 백그라운드 작업, 오래 걸리는 명령)이 실행 중이라 복사본으로 열었습니다. 여기서 보내는 메시지는 원본에 전달되지 않습니다. 작업이 완료된 후 이 탭을 닫고 다시 열면 원본을 계속합니다.",
  moved: "VS Code의 다른 탭에서 대기 중이던 이 대화를 여기로 이동했습니다. 그 탭은 중지되었습니다.",
  stopped:
    "이 대화를 VS Code의 다른 탭에서 열어 여기서는 중지했습니다. 이 탭은 닫아도 됩니다. 여기서 다시 보내면 이 탭으로 이동하지만, 그동안 다른 탭에서 주고받은 내용은 여기에 표시되지 않습니다.",
  continued: "휴대폰에서 하던 작업을 여기서 계속합니다.",
  copyPrefix: (n) => (n === 1 ? "(복사본)" : `(복사본 ${n})`),
};

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const EN: HoldText = {
  holder: { vscode: "another VS Code tab", terminal: "a terminal", background: "a background session", phone: "ccrc on the phone", other: "another Claude Code process" },
  copy: (h, answering) =>
    `${answering ? `${capital(h)} is still answering in this conversation` : `This conversation is open in ${h}`}, so it opened here as a copy. Messages sent here don't go to the original. To continue the original, close this tab and go on in ${h}.`,
  long: "Long work (an agent, a background task or a long command) is running in this conversation from the phone, so it opened here as a copy. Messages sent here don't go to the original. Once the work is done, close this tab and open the conversation again to continue the original.",
  moved: "This conversation was idle in another VS Code tab and moved here. That tab has stopped.",
  stopped: "This conversation was opened in another VS Code tab, so it stopped here. You can close this tab. Sending here moves it back, but what was said in the other tab meanwhile isn't shown here.",
  continued: "The work started on the phone goes on here.",
  copyPrefix: (n) => (n === 1 ? "(copy)" : `(copy ${n})`),
};

export const HOLD_TEXT: Record<Lang, HoldText> = { ko: KO, en: EN };

// The language of an environment's locale: Korean for ko, English otherwise.
export function envLang(env: NodeJS.ProcessEnv): Lang {
  return /^ko([_.@-]|$)/i.test(env.LC_ALL || env.LC_MESSAGES || env.LANG || "") ? "ko" : "en";
}
