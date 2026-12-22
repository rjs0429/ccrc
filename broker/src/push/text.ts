import type { Lang } from "../lang.ts";
import type { PendingKind } from "../protocol.ts";
import type { ErrorReason, TurnOutcome } from "../sessions/outcome.ts";

// What notifications say, in the language each device chose.
export interface PushText {
  request: Record<PendingKind, string>;
  // A dialog is named by what it asks, which is never anything Claude Code or the user wrote.
  dialogs: Record<string, string>;
  localOnly: string;
  ended: Record<Exclude<TurnOutcome, "interrupted" | "local">, string>;
  // A finished turn whose agents or workflow still run.
  replied: string;
  reason: Record<Exclude<ErrorReason, "api">, string>;
  // When a usage limit resets, in the broker's time zone, with the date when it is not today.
  resets: (at: number, now: number) => string;
  files: (n: number) => string;
  sent: string;
  more: (n: number) => string;
  claude: string;
  test: string;
  update: (tag: string) => string;
  // A copy VS Code opened while another process held the session took its first message, and where the original is.
  copied: string;
  original: (holder: string) => string;
  // A session open in another program waits for an answer there: where to give it, by the program, and the wait whose
  // kind Claude Code's words do not tell.
  answerIn: { terminal: string; background: string; vscode: string; other: string };
  waiting: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

const KO: PushText = {
  request: { permission: "권한 요청", question: "질문이 있습니다", plan: "계획 승인 요청", dialog: "확인 요청", elicitation: "입력 요청" },
  dialogs: {
    refusal_fallback_prompt: "다른 모델로 계속할지 확인",
    auto_mode_server_fallback: "Auto 모드 분류기 과금 확인",
    fable_overage_consent_prompt: "사용 크레딧 동의",
    peer_message_hold: "다른 세션에서 온 메시지를 보류했습니다",
  },
  localOnly: "VS Code에서 답변",
  ended: { done: "작업을 완료했습니다", error: "오류로 종료되었습니다", limit: "사용 한도에 도달했습니다", crashed: "Claude Code가 비정상 종료되었습니다" },
  replied: "답변했습니다 · 백그라운드 작업 진행 중",
  reason: { context: "Context 한도", login: "로그인 필요", model: "모델 없음", unchecked: "Auto 모드가 확인하지 못한 작업" },
  resets: (at, now) => {
    const d = new Date(at);
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return `${d.toDateString() === new Date(now).toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`} 초기화`;
  },
  files: (n) => `파일 ${n}개`,
  sent: "파일을 보냈습니다",
  more: (n) => ` 외 ${n}개`,
  claude: "Claude의 알림",
  test: "테스트 알림입니다",
  update: (tag) => `새 버전 ${tag}: 노트북에서 ccrc update 로 적용합니다`,
  copied: "복사본에서 대화를 시작했습니다",
  original: (holder) => `원본은 ${holder}에 그대로 있습니다`,
  answerIn: { terminal: "터미널에서 답변", background: "claude agents에서 답변", vscode: "VS Code에서 답변", other: "열린 곳에서 답변" },
  waiting: "답을 기다립니다",
};

const EN: PushText = {
  request: {
    permission: "Waiting for your permission",
    question: "Claude has a question",
    plan: "Plan ready for your review",
    dialog: "Waiting for your confirmation",
    elicitation: "Waiting for your input",
  },
  dialogs: {
    refusal_fallback_prompt: "Confirm continuing with another model",
    auto_mode_server_fallback: "Confirm Auto mode classifier charges",
    fable_overage_consent_prompt: "Usage credits consent",
    peer_message_hold: "Held a message from another session",
  },
  localOnly: "Answer in VS Code",
  ended: { done: "Finished", error: "Stopped with an error", limit: "Usage limit reached", crashed: "Claude Code exited unexpectedly" },
  replied: "Replied · still working in the background",
  reason: { context: "context limit", login: "login needed", model: "model unavailable", unchecked: "actions auto mode couldn't check" },
  resets: (at, now) => {
    const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
    const when = new Intl.DateTimeFormat("en-US", { ...(sameDay ? {} : { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit" }).format(at);
    return `resets ${when}`;
  },
  files: (n) => `${n} ${n === 1 ? "file" : "files"}`,
  sent: "Claude sent a file",
  more: (n) => ` and ${n} more`,
  claude: "Notification from Claude",
  test: "This is a test notification",
  update: (tag) => `New version ${tag}: run ccrc update on the laptop`,
  copied: "A copy of a conversation started",
  original: (holder) => `the original is still open in ${holder}`,
  answerIn: { terminal: "Answer in the terminal", background: "Answer in claude agents", vscode: "Answer in VS Code", other: "Answer where it's open" },
  waiting: "Waiting for your answer",
};

export const PUSH_TEXT: Record<Lang, PushText> = { ko: KO, en: EN };

// What a temporary session's notifications say instead: nothing of its name, folder, tools or words.
export const TEMP_PUSH_TEXT: Record<Lang, { title: string; answered: string; asks: string; other: string }> = {
  ko: { title: "임시 세션", answered: "답이 왔습니다", asks: "권한을 묻습니다", other: "알림이 있습니다" },
  en: { title: "Temporary session", answered: "Claude answered", asks: "Claude is asking", other: "New notification" },
};
