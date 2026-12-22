import { useEffect, useId, useRef, useState } from "react";
import { PERMISSION_MODES, type GitFolderInfo, type LiveState, type PermissionModeName, type StartSettings } from "../../../../broker/src/protocol.ts";
import { t } from "../../i18n/index.ts";
import { tNode } from "../../i18n/react.ts";
import { errorText, shortPath } from "../../labels.ts";
import { nav } from "../../nav.ts";
import { rememberSent } from "../../sentPreviews.ts";
import { call, inChat, toast, tooLongText, useApp } from "../../state.ts";
import { openNewSession } from "../../screens/NewSession.tsx";
import { saveDraft } from "../Composer.tsx";
import { AttachmentChips } from "../composer/AttachmentChips.tsx";
import { ATTACH_ACCEPT, NEW_SESSION_SCOPE, addFiles, clearAttachments, moveAttachments, reattachMessage, takeAttachments, useAttachments } from "../composer/attachments.ts";
import { afterKeyboard } from "../composer/picker.ts";
import { reattachNote, type UserMessage } from "../messageActions.ts";
import { Button, Icon, Sheet, Spinner } from "../ui.tsx";
import { WorktreeOption, worktreeBlocked, worktreeChoice, type FolderGit, type WorktreeDraft } from "../WorktreeOption.tsx";
import { Failed } from "./parts.tsx";
import { NO_AUTOFILL } from "../../fields.ts";

// Claude Code starts the copy and names it before the fork is there.
const FORK_WAIT_MS = 100_000;
// How long the files of a sheet that closed wait for the new session its toast offers to open.
const OFFER_MS = 60_000;

// A new session's id, which the phone chooses so that asking again gives the same fork.
export function newId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// What a session the copy stands in for starts with: the session's own choices, never Fast mode.
export function startOf(st?: LiveState): StartSettings {
  if (!st) return {};
  if (st.state === "inactive") {
    const { fast: _fast, ...rest } = st.start ?? {};
    return rest;
  }
  return {
    ...(st.model ? { model: st.model } : {}),
    ...(PERMISSION_MODES.includes(st.permissionMode as PermissionModeName) ? { mode: st.permissionMode as PermissionModeName } : {}),
    ...(st.effort ? { effort: st.effort as StartSettings["effort"] } : {}),
    ...(st.ultracode ? { ultracode: true } : {}),
    ...(st.thinking === false ? { thinking: false } : {}),
  };
}

// Copies the conversation into a new session ccrc runs, up to a message or as it stands, and either starts it with a
// message while the phone stays here or opens it with the message waiting in its composer. A fork from a message brings
// its text and its images and documents; the fork can run in a worktree of its own made from the folder's HEAD. onDone:
// the fork is made and the sheet goes; onClose: it goes without one, and so do the files attached here.
export function ForkSheet({
  sessionId,
  before,
  text: given,
  name,
  onDone,
  onClose,
}: {
  sessionId: string;
  before?: UserMessage;
  text?: string;
  name?: string;
  onDone: () => void;
  onClose: () => void;
}) {
  const chat = useApp((s) => (s.chat?.sessionId === sessionId ? s.chat : undefined));
  const summary = useApp((s) => s.sessions?.find((x) => x.id === sessionId));
  const st = chat?.state;
  const kind = st?.state ?? summary?.state ?? "inactive";
  const busy = Boolean(st ? st.busy : summary?.busy);
  const cwd = st?.cwd ?? summary?.cwd ?? "";
  const folderMissing = kind === "inactive" && Boolean(st ? st.folderMissing : summary?.folderMissing);
  const fast = st?.fastMode === "on" || st?.fastMode === "cooldown" || st?.fastWanted === true || (kind === "inactive" && st?.start?.fast === true);
  const [id] = useState(newId);
  const scope = `fork:${id}`;
  const hints = useId();
  const [text, setText] = useState(given ?? before?.text ?? "");
  const [going, setGoing] = useState<"open" | "start" | null>(null);
  const [error, setError] = useState<string>();
  const [unattached, setUnattached] = useState<string>();
  const [git, setGit] = useState<FolderGit>("loading");
  const [worktree, setWorktree] = useState<WorktreeDraft>({ on: false, base: "head" });
  const attachments = useAttachments(scope);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const uploading = attachments.some((a) => !a.uploaded);
  const filled = text.trim() !== "" || attachments.length > 0;
  const worktreeOn = worktree.on && !worktreeBlocked(git);
  const picked = worktreeOn ? worktreeChoice(git as GitFolderInfo, worktree, true) : undefined;
  const worktreeHold = worktree.on && git === "loading" ? t("worktree를 사용할 수 있는지 확인하는 중입니다") : picked && "problem" in picked ? picked.problem : undefined;
  const blocked = folderMissing || uploading || Boolean(going) || Boolean(worktreeHold);

  // The sheet starts from the message's files, and what it holds goes with it unless a fork takes it or is asked for.
  const open = useRef(true);
  const asking = useRef(false);
  useEffect(() => {
    let live = true;
    if (before?.attachments?.length) void reattachMessage(scope, sessionId, before.id, before.attachments, true).then((failed) => live && setUnattached(reattachNote(failed)));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      if (!asking.current) clearAttachments(scope);
    };
  }, []);

  useEffect(() => {
    if (folderMissing) return;
    let live = true;
    call(sessionId, "fork_git", {}).then(
      (info) => live && setGit(info),
      (e: Error) => live && setGit({ failed: e.message }),
    );
    return () => {
      live = false;
    };
  }, [sessionId, folderMissing]);

  const attach = () => {
    const input = fileRef.current;
    if (!input || going) return;
    const keyboard = document.documentElement.hasAttribute("data-keyboard");
    inputRef.current?.blur();
    if (keyboard) afterKeyboard(() => input.click());
    else input.click();
  };

  const go = (start: boolean) => {
    if (blocked || (start && !filled)) return;
    const long = start ? tooLongText(text.trim()) : undefined;
    if (long) return setError(long);
    asking.current = true;
    setGoing(start ? "start" : "open");
    setError(undefined);
    const message = text.trim();
    const ids = start ? attachments.map((a) => a.uploaded!.id) : [];
    const choice = picked && "choice" in picked ? picked.choice : undefined;
    const args = {
      id,
      ...(before ? { before: before.id } : {}),
      ...(start && message ? { text: message } : {}),
      ...(ids.length ? { attachments: ids } : {}),
      ...(name ? { name } : {}),
      ...(choice ? { worktree: { name: choice.name } } : {}),
    };
    call(sessionId, "fork", args, FORK_WAIT_MS).then(
      (r) => {
        const here = inChat(sessionId);
        if ("draft" in r) {
          const openDraft = () => {
            clearAttachments(NEW_SESSION_SCOPE);
            moveAttachments(scope, NEW_SESSION_SCOPE);
            openNewSession(r.draft.cwd, text, startOf(st), choice ? { on: true, base: "head", name: choice.name } : undefined);
          };
          if (here) openDraft();
          else setTimeout(() => clearAttachments(scope), OFFER_MS);
          toast(t("첫 메시지라 같은 폴더의 새 세션으로 엽니다"), here ? undefined : { label: t("열기"), run: openDraft });
        } else if (start) {
          rememberSent(r.sessionId, message, takeAttachments(scope));
          toast(t("갈래를 시작했습니다"), { label: t("열기"), run: () => (inChat(sessionId) ? nav.replace : nav.open)({ name: "chat", sessionId: r.sessionId }) });
        } else {
          // A start asked for earlier in this sheet may have given the fork its first message; the text then stays sent.
          if (r.sent) rememberSent(r.sessionId, message, takeAttachments(scope));
          else {
            saveDraft(r.sessionId, text);
            moveAttachments(scope, r.sessionId);
          }
          const fork = { name: "chat", sessionId: r.sessionId } as const;
          if (here) nav.replace(fork);
          else toast(t("새 세션으로 열었습니다"), { label: t("열기"), run: () => nav.open(fork) });
        }
        onDone();
      },
      (e: Error) => {
        asking.current = false;
        if (!open.current) {
          clearAttachments(scope);
          return toast(errorText(e.message));
        }
        setError(errorText(e.message));
        setGoing(null);
      },
    );
  };

  return (
    <Sheet title={t("갈래 만들기")} onClose={onClose}>
      <p className="px-1 text-sm text-muted" data-fork-about>
        <span className="block">
          {before ? t("이 메시지 앞까지의 대화를 새 세션으로 복사합니다.") : t("지금까지의 대화를 새 세션으로 복사합니다.")}
          {!before && busy && ` ${t("현재 실행 중인 턴은 제외하고 복사합니다.")}`}
        </span>
        <span className="block">{t("원래 세션은 그대로입니다.")}</span>
      </p>
      <p className="mt-1 px-1 text-xs text-muted">
        {t("갈래는 원격 세션으로 실행되며 권한 모드, 모델, Effort를 이어받습니다.")}
        {fast && ` ${t("Fast 모드는 끄고 시작합니다.")}`}
      </p>
      {name && (
        <p className="mt-1 px-1 text-xs break-all text-muted" data-fork-name>
          {tNode("갈래 이름: {name}", { name: <span className="font-medium text-fg">{name}</span> })}
        </p>
      )}
      {folderMissing ? (
        <div className="mt-3">
          <Failed text={t("작업 폴더가 없어 갈래를 만들 수 없습니다: {folder}", { folder: shortPath(cwd) })} />
        </div>
      ) : (
        <div className="mt-3 rounded-2xl border border-line bg-bg px-3 pt-2.5 pb-1 focus-within:border-accent">
          <AttachmentChips scope={scope} items={attachments} locked={Boolean(going)} />
          <textarea
            {...NO_AUTOFILL}
            ref={inputRef}
            value={text}
            rows={3}
            readOnly={Boolean(going)}
            onChange={(e) => setText(e.target.value)}
            aria-label={t("갈래에서 할 일")}
            placeholder={t("갈래에서 할 일 (비우면 기다립니다)")}
            className="block max-h-[30vh] w-full resize-none bg-transparent text-[16px] leading-relaxed outline-none placeholder:text-muted"
            data-fork-text
          />
          <span className="relative -ml-1.5 inline-flex">
            <button
              aria-label={t("파일 첨부")}
              onClick={attach}
              disabled={Boolean(going)}
              className="flex size-11 items-center justify-center rounded-lg text-muted hover:bg-surface-2 disabled:opacity-50"
            >
              <Icon.paperclip className="size-[18px]" />
            </button>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={ATTACH_ACCEPT}
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                const picked = [...(e.target.files ?? [])];
                e.target.value = "";
                if (picked.length) addFiles(scope, picked);
              }}
              className="pointer-events-none absolute inset-0 size-full opacity-0"
            />
          </span>
        </div>
      )}
      {unattached && (
        <p className="mt-1.5 px-1 text-xs text-warn" data-fork-unattached>
          {unattached}
        </p>
      )}
      {!folderMissing && (
        <WorktreeOption
          info={git}
          draft={worktree}
          onChange={setWorktree}
          disabled={Boolean(going)}
          fork
          className="mt-3 rounded-2xl border border-line px-3 pb-0.5"
        />
      )}
      {error && (
        <div className="mt-3">
          <Failed text={error} />
        </div>
      )}
      <div className="mt-3 grid grid-cols-2 gap-x-2 gap-y-1 text-center text-xs text-muted">
        <Button disabled={blocked} onClick={() => go(false)} describedBy={`${hints}-open`}>
          {going === "open" ? <Spinner className="mx-auto size-5" /> : t("갈래 열기")}
        </Button>
        <Button kind="primary" disabled={blocked || !filled} onClick={() => go(true)} describedBy={`${hints}-start`}>
          {going === "start" ? <Spinner className="mx-auto size-5" /> : t("백그라운드로 시작")}
        </Button>
        <span id={`${hints}-open`}>{t("보내지 않고 갈래로 이동합니다")}</span>
        <span id={`${hints}-start`}>{t("보내고 이 화면에 남습니다")}</span>
      </div>
    </Sheet>
  );
}
