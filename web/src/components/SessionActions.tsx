import { useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { SessionSummary } from "../../../broker/src/protocol.ts";
import { TITLE_MAX, cleanTitle } from "../../../broker/src/titles.ts";
import { worktreeOf } from "../../../broker/src/worktree-names.ts";
import { k, t, tc } from "../i18n/index.ts";
import { baseName, errorText, hostLabel, sessionTitle } from "../labels.ts";
import { copyPinned, copyPinsFull } from "../offline.ts";
import { PIN_MAX } from "../offlineCopy.ts";
import { pinCopy } from "../offlinePin.ts";
import { getPrefs } from "../prefs.ts";
import { call, callFolder, getState, patchSession, refreshSessions, toast } from "../state.ts";
import { markText } from "../temp.ts";
import { setLine } from "./frame/changes.ts";
import { groupFolder } from "../worktree.ts";
import { TempEndSheet, TempRulesSheet, TempTakeOutSheet } from "./sheets/Temp.tsx";
import { ArchiveWorktree } from "./sheets/Worktree.tsx";
import { FileViewer } from "./viewer/lazy.ts";
import { Button, Choice, Icon, Sheet, Spinner } from "./ui.tsx";
import { NO_AUTOFILL } from "../fields.ts";

type Target = Pick<SessionSummary, "id" | "title" | "state" | "host" | "archived" | "vscodeArchived" | "unread" | "muted" | "hidden" | "folderHidden" | "folderMuted" | "temp"> & {
  cwd?: string;
};
type Step = "menu" | "rename" | "archive" | "rules" | "end" | "out";

const RENAME_HOW: Partial<Record<SessionSummary["state"], string>> = {
  owned: k("Claude Code가 이름을 저장합니다."),
  attached: k("VS Code 탭과 목록 이름도 즉시 변경됩니다."),
  inactive: k("세션을 실행하지 않고 이름만 변경합니다."),
};

// Where a session's or a folder's change shows: on the screens that list them (home, notifications and input) in its
// row, whose undo leaves the row as it was; elsewhere in a toast with that undo.
function told(id: string, what: string, away: string, undo: () => Promise<unknown>): void {
  const listed = () => {
    const r = getState().route;
    return r.name === "home" || (r.name === "settings" && r.page === "alerts");
  };
  const run = () => {
    if (!listed()) return void undo().catch((e: Error) => toast(errorText(e.message)));
    setLine(id, { state: "busy", what });
    undo().then(
      () => setLine(id),
      (e: Error) => setLine(id, { state: "failed", what, error: errorText(e.message), retry: run }),
    );
  };
  if (listed()) setLine(id, { state: "done", what, undo: run });
  else toast(away, { label: tc("undo", "되돌리기"), run });
}

// Turns a session's or a folder's mark on or off: send asks the broker, then the change is told before the list
// follows, so a row the change takes out of its view stays there with its undo, which does the opposite.
function toggle(id: string, on: boolean, send: (on: boolean) => Promise<unknown>, follow: (on: boolean) => unknown, what: string, away: string): void {
  send(on).then(
    () => {
      told(id, what, away, () => send(!on).then(() => follow(!on)));
      void follow(on);
    },
    (e: Error) => toast(errorText(e.message)),
  );
}

// Archives a session in ccrc or brings it back; the list follows at once. vscode: VS Code archived it, and keeps it so.
export function setArchived(sessionId: string, on: boolean, vscode = false): void {
  toggle(
    `session:${sessionId}`,
    on,
    (v) => call(sessionId, "archive", { archived: v }),
    (v) => patchSession(sessionId, { archived: v || undefined }),
    on ? t("보관됨") : vscode ? t("보관 해제됨 · VS Code에서는 그대로 보관됩니다") : t("보관 해제됨"),
    on ? t("보관했습니다") : vscode ? t("보관을 해제했습니다 · VS Code에서는 그대로 보관됩니다") : t("보관을 해제했습니다"),
  );
}

// Marks a session unread until it is opened again, or read; the list's dot follows at once, and only a failure toasts.
// Resolves to whether it took.
export function setUnread(sessionId: string, on: boolean): Promise<boolean> {
  return call(sessionId, "mark_unread", { unread: on }).then(
    () => {
      patchSession(sessionId, { unread: on || undefined });
      return true;
    },
    (e: Error) => {
      toast(errorText(e.message));
      return false;
    },
  );
}

// Marks these sessions read; one that could not be keeps its dot.
export async function markAllRead(sessionIds: string[]): Promise<void> {
  const done = await Promise.allSettled(
    sessionIds.map((id) => call(id, "mark_unread", { unread: false }).then(() => patchSession(id, { unread: undefined }))),
  );
  const failed = done.find((r) => r.status === "rejected");
  if (failed) toast(errorText((failed.reason as Error).message));
}

// Turns a session's notifications off, all but those of what waits for an answer, or on again.
export function setMuted(sessionId: string, on: boolean): void {
  toggle(
    `session:${sessionId}`,
    on,
    (v) => call(sessionId, "mute", { muted: v }),
    (v) => patchSession(sessionId, { muted: v || undefined }),
    on ? t("알림 꺼짐") : t("알림 켜짐"),
    on ? t("이 세션의 알림을 껐습니다") : t("이 세션의 알림을 켰습니다"),
  );
}

// The same for every session of a folder, those to come too.
export function setFolderMuted(folder: string, on: boolean): void {
  toggle(
    `folder:${folder}`,
    on,
    (v) => callFolder(folder, "mute", { muted: v }),
    refreshSessions,
    on ? t("알림 꺼짐") : t("알림 켜짐"),
    on ? t("이 폴더의 알림을 껐습니다") : t("이 폴더의 알림을 켰습니다"),
  );
}

// A session of a folder whose notifications are off has no say of its own: the folder turns them on again.
export function MuteChoice({ session, onClose }: { session: Pick<SessionSummary, "id" | "muted" | "folderMuted"> & { cwd?: string }; onClose: () => void }) {
  if (session.folderMuted && session.cwd) {
    const folder = groupFolder(session.cwd);
    return (
      <Choice
        label={t("폴더 알림 켜기")}
        hint={t("{name} 폴더의 알림이 꺼져 있습니다", { name: baseName(folder) })}
        onClick={() => {
          setFolderMuted(folder, false);
          onClose();
        }}
      />
    );
  }
  return (
    <Choice
      label={session.muted ? t("알림 켜기") : t("알림 끄기")}
      hint={session.muted ? t("턴이 종료되거나 Claude가 알릴 때 다시 알립니다") : t("답을 기다리는 요청은 계속 알립니다")}
      onClick={() => {
        setMuted(session.id, !session.muted);
        onClose();
      }}
    />
  );
}

// Leaves a session out of the home list, the folder tab and search, or brings it back; the list follows at once.
export function setHidden(sessionId: string, on: boolean): void {
  toggle(
    `session:${sessionId}`,
    on,
    (v) => call(sessionId, "hide", { hidden: v }),
    (v) => patchSession(sessionId, { hidden: v || undefined }),
    on ? t("숨김 · 목록 맨 아래 숨김에 모입니다") : t("숨김 해제됨"),
    on ? t("숨겼습니다 · 목록 맨 아래 숨김에 모입니다") : t("숨김을 해제했습니다"),
  );
}

// The same for every session of a folder, those to come too.
export function setFolderHidden(folder: string, on: boolean): void {
  toggle(
    `folder:${folder}`,
    on,
    (v) => callFolder(folder, "hide", { hidden: v }),
    refreshSessions,
    on ? t("숨김 · 목록 맨 아래 숨김에 모입니다") : t("숨김 해제됨"),
    on ? t("폴더를 숨겼습니다 · 목록 맨 아래 숨김에 모입니다") : t("폴더 숨김을 해제했습니다"),
  );
}

// A session of a hidden folder comes back with its folder.
function HideChoice({ session, onClose }: { session: Target; onClose: () => void }) {
  if (session.folderHidden && session.cwd) {
    const folder = groupFolder(session.cwd);
    return (
      <Choice
        label={t("폴더 표시")}
        hint={t("{name} 폴더가 숨겨져 있습니다", { name: baseName(folder) })}
        onClick={() => {
          setFolderHidden(folder, false);
          onClose();
        }}
      />
    );
  }
  return (
    <Choice
      label={session.hidden ? t("숨김 해제") : t("숨기기")}
      hint={session.hidden ? t("목록과 검색에 다시 표시됩니다") : t("목록과 검색에서 제외하고 맨 아래 숨김에 모읍니다")}
      onClick={() => {
        setHidden(session.id, !session.hidden);
        onClose();
      }}
    />
  );
}

// Pins a session in the phone's copy, so it stays besides the last ones opened, saved now and each time it opens.
export function CopyChoice({ session, onClose }: { session: Pick<SessionSummary, "id" | "title"> & { cwd?: string }; onClose: () => void }) {
  const on = copyPinned(session.id);
  const off = !getPrefs().keepCopies;
  const full = !on && copyPinsFull();
  return (
    <Choice
      label={on ? t("오프라인 저장 끄기") : t("오프라인 저장 켜기")}
      hint={
        off
          ? t("설정 > 계정과 보안에서 대화를 휴대폰에 저장하도록 켜면 사용할 수 있습니다")
          : full
            ? t("{n}개까지 켤 수 있습니다. 설정의 오프라인 저장 목록에서 고정을 해제하세요", { n: PIN_MAX })
            : on
              ? t("최근에 연 대화처럼 자동 저장 개수 안에서만 보존합니다")
              : t("지금과 열 때마다 휴대폰에 저장해, 노트북에 연결할 수 없을 때도 읽습니다")
      }
      disabled={off || full}
      onClick={() => {
        if (pinCopy(session, !on)) toast(on ? t("오프라인 저장을 껐습니다") : t("오프라인 저장을 켰습니다"));
        onClose();
      }}
    />
  );
}

// What a long press on a folder of the home list opens.
export function FolderActions({ folder, hidden, muted, onClose }: { folder: string; hidden: boolean; muted: boolean; onClose: () => void }) {
  return (
    <Sheet title={baseName(folder)} onClose={onClose}>
      <Choice
        label={muted ? t("알림 켜기") : t("알림 끄기")}
        hint={muted ? t("턴이 종료되거나 Claude가 알릴 때 다시 알립니다") : t("앞으로 생길 세션까지 끕니다. 답을 기다리는 요청은 계속 알립니다")}
        onClick={() => {
          setFolderMuted(folder, !muted);
          onClose();
        }}
      />
      <Choice
        label={hidden ? t("숨김 해제") : t("숨기기")}
        hint={hidden ? t("이 폴더의 세션이 목록과 검색에 다시 표시됩니다") : t("앞으로 생길 세션까지 목록과 검색에서 제외합니다")}
        onClick={() => {
          setFolderHidden(folder, !hidden);
          onClose();
        }}
      />
    </Sheet>
  );
}

// Sits in a line of small text without making the line taller.
export function ArchivedBadge({ vscode = false }: { vscode?: boolean }) {
  return <span className="-my-px shrink-0 rounded border border-line px-1 text-[11px] leading-4">{vscode ? t("VS Code 보관") : t("보관됨")}</span>;
}

// Why the session cannot be renamed from here: a program ccrc cannot drive has it open.
export function renameBlocked(s: Pick<SessionSummary, "state" | "host">): string | undefined {
  return s.state === "live" ? t("{host}에서 열려 있어 여기서는 변경할 수 없습니다", { host: hostLabel(s.host) }) : undefined;
}

// What a temporary session's menu offers: no archive, hiding, muting or copy on the phone, as it leaves no trace once
// ended; its rules, taking files out and ending instead.
function TempMenu({ session, onStep, onClose }: { session: Target & { temp: NonNullable<Target["temp"]> }; onStep: (step: Step) => void; onClose: () => void }) {
  const unableId = useId();
  const off = { disabled: true, describedBy: unableId };
  const ending = session.temp.erase === "end" || session.state === "inactive";
  return (
    <Sheet title={sessionTitle(session)} onClose={onClose}>
      <p className="mb-1 flex items-center gap-1.5 px-3 text-xs text-muted" data-temp-menu-mark>
        <Icon.shield className="size-3.5 shrink-0" />
        {markText(session.temp)}
      </p>
      <Choice label={t("이름 변경")} hint={t("세션을 삭제하면 이름도 함께 삭제됩니다")} onClick={() => flushSync(() => onStep("rename"))} />
      <Choice
        label={session.unread ? t("읽음으로 표시") : t("읽지 않음으로 표시")}
        hint={session.unread ? t("목록의 점을 제거합니다") : t("다시 열 때까지 목록에 점이 표시됩니다")}
        onClick={() => {
          void setUnread(session.id, !session.unread);
          onClose();
        }}
      />
      <Choice label={t("규칙 보기")} hint={t("읽을 수 있는 곳, 차단 대상, 사용 공간")} next onClick={() => onStep("rules")} />
      <Choice label={t("파일 꺼내기")} hint={t("임시 폴더의 파일과 격리 수정한 폴더의 변경된 파일")} next onClick={() => onStep("out")} />
      <Choice
        label={ending ? t("종료 후 삭제") : t("종료")}
        hint={ending ? t("대화 기록과 임시 폴더를 삭제합니다") : t("중지하거나 지금 삭제합니다")}
        next
        onClick={() => onStep("end")}
      />
      <div className="mx-3 my-1.5 h-px bg-line" />
      <Choice label={t("보관")} {...off} onClick={() => {}} />
      <Choice label={t("숨기기")} {...off} onClick={() => {}} />
      <Choice label={t("알림 끄기")} {...off} onClick={() => {}} />
      <Choice label={t("오프라인 저장 켜기")} {...off} onClick={() => {}} />
      <p id={unableId} className="mt-1 px-3 text-xs break-keep text-muted" data-temp-unable>
        {t("임시 세션은 보관·숨김·알림 끄기·오프라인 저장을 하지 않습니다. 종료하면 흔적 없이 삭제합니다.")}
      </p>
    </Sheet>
  );
}

// A session's actions: the menu a long press opens and the rename step, which a tap on the chat title opens directly.
// The step that shows the field commits within the tap, as iOS raises the keyboard only for a focus made there.
// Archiving a session in a worktree goes through a step that offers to remove the worktree too. A temporary session's
// rules, files and end open from its menu as steps of their own.
export function SessionActions({ session, step: first, onClose }: { session: Target; step: "menu" | "rename" | "archive"; onClose: () => void }) {
  const [step, setStep] = useState<Step>(first);
  const [file, setFile] = useState<string | null>(null);
  // The field starts from, and Save compares with, the name as Claude Code would keep it; a title the list made from
  // the first prompt can run past the limit.
  const current = cleanTitle(session.title);
  const [value, setValue] = useState(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const next = cleanTitle(value);
  const ready = Boolean(next) && next !== current && !saving;
  const blocked = renameBlocked(session);

  useLayoutEffect(() => {
    const el = input.current;
    if (step !== "rename" || !el) return;
    el.focus();
    el.setSelectionRange(0, el.value.length);
  }, [step]);

  const save = () => {
    if (!ready) return;
    setSaving(true);
    setError(undefined);
    call(session.id, "rename", { title: next }).then(
      (r) => {
        patchSession(session.id, { title: r.title });
        onClose();
      },
      (e: Error) => {
        setError(errorText(e.message));
        setSaving(false);
      },
    );
  };

  if (step === "menu" && session.temp) return <TempMenu session={{ ...session, temp: session.temp }} onStep={setStep} onClose={onClose} />;
  if (step === "rules") return <TempRulesSheet sessionId={session.id} onClose={onClose} onEnd={() => setStep("end")} onTakeOut={() => setStep("out")} />;
  if (step === "end") return <TempEndSheet sessionId={session.id} onClose={onClose} onTakeOut={() => setStep("out")} />;
  if (step === "out") {
    return (
      <>
        <TempTakeOutSheet sessionId={session.id} onClose={onClose} onFile={setFile} onEnd={() => setStep("end")} />
        {file && <FileViewer sessionId={session.id} cwd={session.cwd ?? ""} target={{ href: file }} onClose={() => setFile(null)} />}
      </>
    );
  }
  if (step === "menu") {
    return (
      <Sheet title={sessionTitle(session)} onClose={onClose}>
        <Choice label={t("이름 변경")} hint={blocked ?? t("VS Code 목록과 claude --resume에도 표시됩니다")} disabled={Boolean(blocked)} onClick={() => flushSync(() => setStep("rename"))} />
        <Choice
          label={session.archived ? t("보관 해제") : t("보관")}
          hint={
            session.archived ? (
              session.vscodeArchived ? (
                <>
                  <span className="block">{t("목록에 다시 표시됩니다.")}</span>
                  <span className="block">{t("VS Code에서는 그대로 보관됩니다.")}</span>
                </>
              ) : (
                t("목록에 다시 표시됩니다")
              )
            ) : (
              <>
                <span className="block">{t("ccrc 목록에서만 숨깁니다.")}</span>
                <span className="block">{t("VS Code와 claude --resume에는 그대로 표시됩니다.")}</span>
              </>
            )
          }
          onClick={() => {
            if (!session.archived && session.cwd && worktreeOf(session.cwd)) return setStep("archive");
            setArchived(session.id, !session.archived, session.vscodeArchived);
            onClose();
          }}
        />
        <Choice
          label={session.unread ? t("읽음으로 표시") : t("읽지 않음으로 표시")}
          hint={session.unread ? t("목록의 점을 제거합니다") : t("다시 열 때까지 목록에 점이 표시됩니다")}
          onClick={() => {
            void setUnread(session.id, !session.unread);
            onClose();
          }}
        />
        <MuteChoice session={session} onClose={onClose} />
        <HideChoice session={session} onClose={onClose} />
        <CopyChoice session={session} onClose={onClose} />
      </Sheet>
    );
  }
  if (step === "archive") return <ArchiveWorktree sessionId={session.id} onClose={onClose} />;
  const how = RENAME_HOW[session.state];
  return (
    <Sheet title={t("이름 변경")} onClose={onClose}>
      <input
        {...NO_AUTOFILL}
        ref={input}
        value={value}
        onChange={(e) => setValue([...e.target.value].slice(0, TITLE_MAX).join(""))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) save();
        }}
        aria-label={t("세션 이름")}
        placeholder={t("세션 이름")}
        enterKeyHint="done"
        autoCorrect="off"
        spellCheck={false}
        className="w-full rounded-xl border border-line bg-bg px-3 py-2.5 text-[16px] outline-none focus:border-accent"
        data-rename-input
      />
      <div className={`mt-2 px-1 text-xs ${error ? "text-danger" : "text-muted"}`} data-rename-note>
        {error ?? (how && t(how))}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button onClick={onClose}>{t("취소")}</Button>
        <Button kind="primary" disabled={!ready} onClick={save}>
          {saving ? <Spinner className="mx-auto size-5" /> : t("저장")}
        </Button>
      </div>
    </Sheet>
  );
}
