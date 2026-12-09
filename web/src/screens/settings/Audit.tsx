import { useEffect, useState } from "react";
import type { AuditEntry, AuditPage } from "../../../../broker/src/admin-protocol.ts";
import type { TempChip } from "../../../../broker/src/protocol.ts";
import { request } from "../../api.ts";
import { CHIPS, chipName } from "../../temp.ts";
import { Skeleton, SkeletonBlock, SkeletonRows, Spinner } from "../../components/ui.tsx";
import { k, kc, t, tc, type Placed } from "../../i18n/index.ts";
import { EFFORT_LABEL, MODE_LABEL, baseName, shortPath, sizeText } from "../../labels.ts";
import { placeLabel } from "../../worktree.ts";
import { SectionTitle, dateTime, showError } from "./common.tsx";

const PAGE = 30;

// What was done. A label whose Korean a button also shows takes the record's own English through kc("audit", ...).
const EVENT_LABEL: Record<string, string | Placed> = {
  login: kc("audit", "로그인"),
  login_failed: k("로그인 실패"),
  logout: kc("audit", "로그아웃"),
  lease_revoked: k("로그인 해제됨"),
  password_changed: k("비밀번호 바꿈"),
  window_taken: k("다른 창으로 옮김"),
  device_denied: k("허용되지 않은 기기"),
  send: k("메시지 보냄"),
  new_session: k("새 세션"),
  answer: k("요청에 답함"),
  interrupt: kc("audit", "중지"),
  set_mode: k("권한 모드 바꿈"),
  set_model: k("모델 바꿈"),
  set_effort: k("Effort 바꿈"),
  set_ultracode: k("Ultracode 바꿈"),
  set_fast: k("Fast 모드 바꿈"),
  set_thinking: k("Thinking 바꿈"),
  start_settings: k("시작 설정 적용"),
  release: k("원격 실행 끝냄"),
  attach: k("VS Code 세션 연결"),
  handoff: k("VS Code로 넘김"),
  continue: k("VS Code가 닫혀 이어 감"),
  upload: kc("audit", "파일 첨부"),
  upload_removed: k("첨부 파일 지움"),
  reattach: k("첨부 다시 붙임"),
  file_read: k("파일 열람"),
  file_save: k("파일 저장"),
  file_create: k("파일 만듦"),
  file_rename: k("파일 이름 바꿈"),
  file_delete: k("파일 지움"),
  file_restore: k("파일 되살림"),
  agent_transcript: k("에이전트 기록 열람"),
  call: k("세션 작업"),
  folder_index: k("폴더 파일 목록 만듦"),
  folder_denied: k("폴더 요청 거부됨"),
  claude_settings: k("Claude Code 설정 바꿈"),
  push_subscribe: k("알림 켬"),
  push_unsubscribe: k("알림 끔"),
  doctor: k("호환성 점검"),
  archive: kc("audit", "보관 해제"),
  worktree_remove: kc("audit", "worktree 지우기"),
  fork: k("갈래"),
  rewind_conversation: k("대화 되돌리기"),
  git_changes: k("git 변경 열람"),
  git_diff: k("git 커밋 diff 열람"),
  agent_changes: k("에이전트 변경 열람"),
  side_question: k("곁질문"),
  export: kc("audit", "대화 내보내기"),
  config: k("ccrc 설정 바꿈"),
  passkey_registered: kc("audit", "패스키 등록"),
  passkey_verified: kc("audit", "패스키로 확인"),
  passkey_failed: k("패스키 확인 실패"),
  passkey_removed: k("패스키 지움"),
  passkey_restored: k("패스키 되살림"),
  passkey_reset: k("패스키 모두 지움"),
  file_root_added: k("파일 열 폴더 넣음"),
  file_root_removed: k("파일 열 폴더 뺌"),
  file_root_refused: k("파일 열 폴더 거절"),
  terminal_open: k("터미널 엶"),
  terminal_attach: k("터미널 연결"),
  terminal_close: k("터미널 닫힘"),
  terminal_denied: k("터미널 요청 거부됨"),
};

// Why a terminal closed (terminal_close's `by`), why a terminal request was refused and what it was (terminal_denied).
const TERM_BY: Record<string, string> = {
  user: k("직접 닫음"),
  exit: k("셸이 끝남"),
  off: k("터미널 끔"),
  signal: k("터미널 호스트 멈춤"),
  uninstall: k("ccrc 제거"),
  rollback: k("ccrc 되돌리기"),
};
const TERM_REFUSAL: Record<string, string> = {
  off: k("터미널 꺼짐"),
  device: k("허용되지 않은 기기"),
  window: k("쓰는 창이 아님"),
  step_up: k("패스키 재확인 필요"),
};
const TERM_OP: Record<string, string> = {
  connect: k("연결"),
  create: k("새 터미널"),
  close: k("닫기"),
  rename: k("이름 바꾸기"),
  restart: k("셸 다시 시작"),
  quit: k("터미널 모두 끝내기"),
};

// Why a folder was not added (file_root_refused).
const ROOT_REFUSAL: Record<string, string> = {
  relative: k("절대 경로가 아님"),
  root: k("홈 폴더를 담음"),
  home: k("홈 폴더를 담음"),
  holds_home: k("홈 폴더를 담음"),
  claude: k("Claude Code 폴더"),
  ccrc: k("ccrc 폴더"),
  secret: k("비밀 폴더"),
  missing: k("없는 폴더"),
  not_folder: k("폴더가 아님"),
};

const CALL_LABEL: Record<string, string | Placed> = {
  mcp_toggle: k("MCP 켜기·끄기"),
  mcp_reconnect: k("MCP 다시 연결"),
  rewind: k("파일 되돌리기"),
  stop_task: k("작업 중지"),
  resume: kc("audit", "이어서 실행"),
  set_output_style: k("출력 스타일 바꿈"),
  unqueue: k("대기 메시지 되돌림"),
  rename: k("이름 바꿈"),
  background: k("백그라운드로 보냄"),
  mcp_authenticate: k("MCP 인증 시작"),
  mcp_oauth_callback: k("MCP 인증 마침"),
  temp_end: k("임시 세션 끝냄"),
  temp_copy: k("임시 세션 파일 꺼냄"),
  temp_apply: k("임시 세션 변경 적용"),
};

const SAVE_OUTCOME: Record<string, string> = {
  ok: "",
  changed: k("그사이 바뀌어 저장 안 함"),
  read_only: k("고칠 수 없는 파일"),
  denied: k("거부됨"),
  too_large: k("너무 큼"),
  not_text: k("글이 아님"),
  invalid: k("잘못된 요청"),
  failed: k("실패"),
};

const ITEM_OUTCOME: Record<string, string> = {
  ...SAVE_OUTCOME,
  read_only: k("바꿀 수 없는 곳"),
  exists: k("이름이 이미 있음"),
  cross_device: k("휴지통으로 옮길 수 없음"),
  too_many: k("안에 든 것이 너무 많음"),
};

const READ_OUTCOME: Record<string, string> = {
  ok: "",
  truncated: k("앞부분만"),
  denied: k("거부됨"),
  too_large: k("너무 큼"),
  invalid: k("잘못된 링크"),
  failed: k("실패"),
  ticket_invalid: k("잘못된 임시 링크"),
  ticket_expired: k("만료된 임시 링크"),
};

const DIFF_OUTCOME: Record<string, string> = { ok: "", hidden: k("내용 숨김"), large: k("너무 큼"), binary: k("바이너리") };

const WORD: Record<string, string | Placed> = {
  allow: k("허용"),
  allow_always: k("항상 허용"),
  deny: k("거부"),
  keep_planning: k("아니요, 계속 계획하기"),
  invalid: k("비밀번호 틀림"),
  locked: k("잠김"),
  taken_over: k("다른 기기에서 로그인"),
  idle: k("오래 쓰지 않음"),
  logout: kc("audit", "로그아웃"),
  expired: k("만료"),
  accept: k("보냄"),
  decline: k("거절"),
  cancel: k("취소"),
  retry_fallback: k("다른 모델로 계속"),
  edit_prompt: k("메시지 고치기"),
  continue: k("계속"),
  interrupt: k("중지"),
};

// A VS Code tab that opened a session another process held: it moved from a resting tab, or opened as a copy beside
// the process that kept it (heldBy), which shows on the entry's second line.
const MOVED = k("VS Code 다른 탭에서 옮김");
const COPY = k("VS Code에서 복사본으로 엶");
const COPY_OF: Record<string, string> = {
  "VS Code": k("원본은 VS Code의 다른 탭"),
  Terminal: k("원본은 터미널"),
  Background: k("원본은 백그라운드 세션"),
  ccrc: k("원본은 휴대폰에서 긴 작업 중"),
};
const COPY_OF_OTHER = k("원본은 다른 Claude Code 프로세스");

function eventLabel(e: AuditEntry): string {
  if (e.event === "handoff" && e.moved) return t(MOVED);
  if (e.event === "handoff" && e.forked) return t(COPY);
  return named(e.event, EVENT_LABEL);
}

function original(e: AuditEntry): string {
  if (e.event !== "handoff" || !e.forked || e.moved) return "";
  return t(typeof e.heldBy === "string" && Object.hasOwn(COPY_OF, e.heldBy) ? COPY_OF[e.heldBy] : COPY_OF_OTHER);
}

// The value as a label from the first map that has it, else as it is.
function named(v: unknown, ...maps: Record<string, string | Placed>[]): string {
  if (typeof v !== "string") return "";
  for (const m of maps) if (Object.hasOwn(m, v)) return t(m[v]);
  return v;
}

// A change to a session without a process waits for the session to start here.
function changed(value: string, e: AuditEntry): string {
  return e.start ? t("{value} · 시작할 때", { value }) : value;
}

function detail(e: AuditEntry): string {
  switch (e.event) {
    case "set_mode":
      return changed(named(e.mode, MODE_LABEL), e);
    case "set_model":
      return changed(named(e.model), e);
    case "set_effort":
      return changed(named(e.effort, EFFORT_LABEL), e);
    case "set_ultracode":
    case "set_fast":
    case "set_thinking":
      return changed(e.on ? t("켬") : t("끔"), e);
    case "start_settings":
      return [named(e.model), named(e.mode, MODE_LABEL), named(e.effort, EFFORT_LABEL), e.ultracode ? "Ultracode" : "", e.fast ? "Fast" : "", e.thinking === false ? t("Thinking 끔") : ""]
        .filter(Boolean)
        .join(" · ");
    case "answer":
      return e.kind === "elicitation"
        ? [t("입력 요청"), named(e.action, WORD), named(e.server)].filter(Boolean).join(" · ")
        : e.kind === "dialog"
          ? [t("확인 요청"), named(e.choice, WORD)].filter(Boolean).join(" · ")
          : named(e.decision, WORD, MODE_LABEL);
    case "call":
      return [e.op === "archive" ? (e.archived ? t("보관") : tc("audit", "보관 해제")) : named(e.op, CALL_LABEL), named(e.server), named(e.style)].filter(Boolean).join(" · ");
    case "archive":
      return e.by === "send" ? t("메시지를 보내서") : "";
    case "claude_settings":
      return Array.isArray(e.keys) ? e.keys.join(", ") : "";
    case "export":
      return [typeof e.messages === "number" ? t("메시지 {n}개", { n: e.messages }) : "", e.ticket ? t("내려받기") : "", e.outcome === "failed" ? t("실패") : ""].filter(Boolean).join(" · ");
    case "file_read":
      return [
        typeof e.path === "string" ? baseName(e.path) : "",
        e.trash ? t("휴지통") : e.history ? t("기록") : "",
        e.ticket && e.outcome === "ok" ? t("임시 링크") : "",
        e.outcome === "not_found" ? tc("file read", "없음") : named(e.outcome, READ_OUTCOME),
      ]
        .filter(Boolean)
        .join(" · ");
    case "file_create":
    case "file_rename":
    case "file_delete":
    case "file_restore":
      return [
        typeof e.path === "string" ? baseName(e.path) : "",
        typeof e.to === "string" ? `→ ${baseName(e.to)}` : "",
        e.kind === "folder" ? tc("folder entry", "폴더") : "",
        e.version ? t("기록에서") : "",
        e.outcome === "ok" && typeof e.files === "number" ? t("파일 {files}개 · 폴더 {folders}개", { files: e.files, folders: Number(e.folders ?? 0) }) : "",
        e.outcome === "ok" && typeof e.size === "number" ? sizeText(e.size) : "",
        e.outcome === "not_found" ? tc("file read", "없음") : named(e.outcome, ITEM_OUTCOME),
      ]
        .filter(Boolean)
        .join(" · ");
    case "file_save":
      return [
        typeof e.path === "string" ? baseName(e.path) : "",
        e.outcome === "ok" && typeof e.size === "number" ? sizeText(e.size) : "",
        e.outcome === "not_found" ? tc("file read", "없음") : named(e.outcome, SAVE_OUTCOME),
      ]
        .filter(Boolean)
        .join(" · ");
    case "new_session":
      return [
        typeof e.cwd === "string" ? placeLabel(e.cwd) : "",
        typeof e.temp === "string" ? t("임시 세션 · {chip}", { chip: CHIPS.includes(e.temp as TempChip) ? chipName(e.temp as TempChip) : e.temp }) : "",
        e.ultracode ? "Ultracode" : "",
        e.fast ? "Fast" : "",
        e.thinking === false ? t("Thinking 끔") : "",
        typeof e.attachments === "number" ? t("첨부 {n}개", { n: e.attachments }) : "",
      ]
        .filter(Boolean)
        .join(" · ");
    case "worktree_remove":
      return [
        typeof e.path === "string" ? placeLabel(e.path) : "",
        typeof e.discarded === "number" && e.discarded > 0 ? t("바뀐 파일 {n}개 버림", { n: e.discarded }) : "",
        typeof e.branchKept === "string" ? t("브랜치 남김") : "",
      ]
        .filter(Boolean)
        .join(" · ");
    case "folder_index":
      return [typeof e.cwd === "string" ? baseName(e.cwd) : "", typeof e.files === "number" ? t("파일 {n}개", { n: e.files }) : ""].filter(Boolean).join(" · ");
    case "folder_denied":
      return typeof e.cwd === "string" ? baseName(e.cwd) : "";
    case "login_failed":
    case "lease_revoked":
      return named(e.reason, WORD);
    case "device_denied":
      return named(e.ip);
    case "send":
      return e.via === "inbox" ? t("다른 세션 메시지로") : typeof e.attachments === "number" ? t("첨부 {n}개", { n: e.attachments }) : "";
    case "config":
      if (e.key === "vscodeArchive") return e.value ? t("VS Code 보관 보기 켬") : t("VS Code 보관 보기 끔");
      if (e.key === "continueAfterVscode") return e.value ? t("VS Code를 닫아도 턴 계속 켬") : t("VS Code를 닫아도 턴 계속 끔");
      return named(e.key);
    case "handoff":
      return e.continued ? t("하던 턴을 이어서") : "";
    case "fork":
      return [
        e.before ? t("메시지에서") : t("지금까지"),
        e.draft === true ? t("첫 메시지라 새 세션 화면으로") : "",
        typeof e.worktree === "string" ? `worktree ${e.worktree}` : "",
        typeof e.chars === "number" ? t("바로 시작") : "",
        typeof e.attachments === "number" ? t("첨부 {n}개", { n: e.attachments }) : "",
      ]
        .filter(Boolean)
        .join(" · ");
    case "reattach":
      return typeof e.files === "number" ? t("파일 {n}개", { n: e.files }) : "";
    case "rewind_conversation":
      return [e.choice === "both" ? t("대화와 코드") : t("대화만"), e.mode === "in_place" ? t("제자리") : t("새 세션")].join(" · ");
    case "git_changes":
      return [e.via === "claude" ? t("Claude Code가 읽음") : t("ccrc가 읽음"), typeof e.files === "number" ? t("파일 {n}개", { n: e.files }) : ""].filter(Boolean).join(" · ");
    case "git_diff":
      return [typeof e.commit === "string" ? e.commit.slice(0, 7) : "", typeof e.path === "string" ? baseName(e.path) : "", named(e.outcome, DIFF_OUTCOME)].filter(Boolean).join(" · ");
    case "side_question":
      return typeof e.thread === "number" ? t("이어서 묻기 · 앞선 질문 {n}개", { n: e.thread }) : "";
    case "file_root_added":
    case "file_root_removed":
      return typeof e.path === "string" ? shortPath(e.path) : "";
    case "file_root_refused":
      return [typeof e.path === "string" ? shortPath(e.path) : "", named(e.reason, ROOT_REFUSAL)].filter(Boolean).join(" · ");
    case "terminal_open":
      return [typeof e.cwd === "string" ? baseName(e.cwd) : "", e.restart ? t("셸 다시 시작") : ""].filter(Boolean).join(" · ");
    case "terminal_close":
      return [named(e.by, TERM_BY, WORD), e.by === "exit" && typeof e.exit === "number" ? t("종료 코드 {code}", { code: e.exit }) : ""].filter(Boolean).join(" · ");
    case "terminal_denied":
      return [named(e.reason, TERM_REFUSAL), named(e.op, TERM_OP)].filter(Boolean).join(" · ");
    case "passkey_verified":
      return e.step === "step_up" ? t("하기 전에 다시 확인") : "";
    default:
      return "";
  }
}

// A settings change made by an undo or by going back to the first backup says so.
const made = (e: AuditEntry): string => (e.undo === true ? t("되돌림") : e.first === true ? t("처음 백업으로") : "");

function Entry({ e }: { e: AuditEntry }) {
  const more = [detail(e), made(e)].filter(Boolean).join(" · ");
  const who = [e.device === "local" ? t("노트북") : named(e.device), named(e.sessionId).slice(0, 8)].filter(Boolean).join(" · ");
  const origin = original(e);
  return (
    <li className="px-3.5 py-2.5">
      <div className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-[15px]">
          {eventLabel(e)}
          {more && <span className="text-muted"> · {more}</span>}
        </span>
        <span className="shrink-0 text-xs text-muted">{dateTime(e.ts)}</span>
      </div>
      {origin ? (
        <div className="mt-0.5 truncate text-xs text-muted">
          <span className="font-mono">{who}</span>
          {who ? ` · ${origin}` : origin}
        </div>
      ) : (
        who && <div className="mt-0.5 truncate font-mono text-xs text-muted">{who}</div>
      )}
    </li>
  );
}

// A new `round` reads the newest entries again in place.
export function AuditSection({ round = 0 }: { round?: number }) {
  const [entries, setEntries] = useState<AuditEntry[]>();
  const [next, setNext] = useState<number>();
  const [loading, setLoading] = useState(false);

  const load = async (before?: number) => {
    setLoading(true);
    try {
      const page = await request<AuditPage>("GET", `/api/audit?limit=${PAGE}${before === undefined ? "" : `&before=${before}`}`);
      setEntries((old) => [...(before === undefined ? [] : (old ?? [])), ...page.entries]);
      setNext(page.next);
    } catch (e) {
      showError(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [round]);

  return (
    <section className="space-y-2">
      <SectionTitle>{t("활동 기록")}</SectionTitle>
      <div className="overflow-hidden rounded-xl bg-surface">
        {entries && entries.length > 0 && (
          <ul className="divide-y divide-line">
            {entries.map((e, i) => (
              <Entry key={`${e.ts}-${i}`} e={e} />
            ))}
          </ul>
        )}
        {entries?.length === 0 && <div className="p-4 text-center text-sm text-muted">{t("기록이 없습니다")}</div>}
        {loading &&
          (entries ? (
            <div className="flex justify-center p-4 text-muted">
              <Spinner />
            </div>
          ) : (
            <Skeleton>
              <div className="divide-y divide-line">
                <SkeletonRows count={6} row="flex items-start gap-2 px-3.5 py-2.5" trail={<SkeletonBlock className="mt-1.5 h-3 w-20 shrink-0 rounded" />} metaClass="mt-0.5" />
              </div>
            </Skeleton>
          ))}
        {!loading && next !== undefined && (
          <button onClick={() => void load(next)} className="w-full border-t border-line py-3 text-sm text-muted">
            {t("더 보기")}
          </button>
        )}
      </div>
      <p className="px-1 text-xs text-muted">{t("원격에서 한 일을 기록합니다. 메시지 내용과 도구 입력은 남기지 않습니다.")}</p>
    </section>
  );
}
