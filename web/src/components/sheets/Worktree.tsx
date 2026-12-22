import { useEffect, useRef, useState, type ReactNode } from "react";
import type { WorktreeRemoved, WorktreeSeen, WorktreeStatus } from "../../../../broker/src/protocol.ts";
import { t } from "../../i18n/index.ts";
import { errorText, hostLabel, shortPath } from "../../labels.ts";
import { call, patchSession, toast } from "../../state.ts";
import { Button, Sheet, Spinner } from "../ui.tsx";
import { Failed, Waiting } from "./parts.tsx";

// git status, the commit count and the lock are read in turn, and a big worktree takes a while to remove.
const STATUS_WAIT_MS = 60_000;
const REMOVE_WAIT_MS = 120_000;

// Why the worktree cannot be removed now, if it cannot; first what does not pass by itself.
function removeBlocked(st: WorktreeStatus): string | undefined {
  if (st.submodules) return t("서브모듈을 내려받은 worktree라 삭제하지 않습니다. 서브모듈에만 있는 커밋과 변경 사항을 노트북에서 확인한 후 git worktree remove --force로 삭제하세요.");
  if (st.running) return t("{host}에서 실행 중입니다. 실행을 종료한 후 삭제할 수 있습니다.", { host: hostLabel(st.running) });
  if (st.lock && !st.lock.claude) {
    return st.lock.reason
      ? t("직접 건 잠금이 있어 삭제하지 않습니다 ({reason}). git worktree unlock으로 해제한 후 다시 시도하세요.", { reason: st.lock.reason })
      : t("직접 건 잠금이 있어 삭제하지 않습니다. git worktree unlock으로 해제한 후 다시 시도하세요.");
  }
  if (st.lock?.alive) return t("다른 Claude Code가 이 worktree에서 실행 중입니다.");
  if (st.exists && !st.registered) return t("git에 등록된 worktree가 아니라 삭제하지 않습니다.");
  if (!st.exists && !st.registered) return st.branch ? t("worktree는 이미 없습니다. 브랜치는 남아 있습니다 ({branch}).", { branch: st.branch }) : t("worktree는 이미 없습니다.");
  if (st.stranded) return t("분리된 HEAD에만 있는 커밋 {n}개가 있어 삭제하지 않습니다. 브랜치를 만든 후 다시 시도하세요.", { n: st.stranded });
  return undefined;
}

// Whether the cleanup in the session menu can remove it once what blocks it now is over.
const removableLater = (st: WorktreeStatus) => !st.submodules && Boolean(st.running || st.lock || st.stranded);

// What a second confirmation has to say: changed files and what git ignores that go, and commits whose branch stays.
function atStake(st: WorktreeStatus): string[] {
  const names = [...(st.ignoredSample ?? []), ...((st.ignoredFiles ?? 0) > (st.ignoredSample?.length ?? 0) ? ["…"] : [])].join(", ");
  return [
    ...(st.changed ? [t("변경된 파일 {n}개를 폐기합니다. 되돌릴 수 없습니다.", { n: st.changed })] : []),
    ...(st.ignoredFiles ? [t("git이 무시하는 파일·폴더 {n}개도 함께 삭제됩니다 ({names}). 되돌릴 수 없습니다.", { n: st.ignoredFiles, names })] : []),
    ...(st.commits ? [t("커밋 {n}개는 브랜치 {branch}에 유지합니다.", { n: st.commits, branch: st.branch ?? "" })] : []),
  ];
}

// The status the sheet showed, which the worktree must still have for a removal to go ahead.
const seenOf = (st?: WorktreeStatus): { seen?: WorktreeSeen } =>
  st ? { seen: { changed: st.changed, commits: st.commits, ignoredFiles: st.ignoredFiles ?? 0 } } : {};

function ownBranchText(r: WorktreeRemoved): string {
  if (!r.branch) return "";
  if (r.branchKept) return r.commits ? t("브랜치는 유지했습니다 ({branch}, 커밋 {n}개)", { branch: r.branch, n: r.commits }) : t("브랜치는 유지했습니다 ({branch})", { branch: r.branch });
  return r.checkedOut ? t("{branch} 브랜치도 삭제했습니다", { branch: r.branch }) : t("브랜치도 삭제했습니다");
}

export function removedText(r: WorktreeRemoved): string {
  return [ownBranchText(r), r.checkedOut ? t("{branch} 브랜치는 그대로 두었습니다", { branch: r.checkedOut }) : ""].filter(Boolean).join(". ");
}

function useStatus(sessionId: string): { status?: WorktreeStatus; error?: string; reload: () => void } {
  const [status, setStatus] = useState<WorktreeStatus>();
  const [error, setError] = useState<string>();
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    setError(undefined);
    call(sessionId, "worktree_status", {}, STATUS_WAIT_MS).then(
      (st) => live && setStatus(st),
      (e: Error) => live && setError(errorText(e.message)),
    );
    return () => {
      live = false;
    };
  }, [sessionId, round]);
  return { status, error, reload: () => setRound((r) => r + 1) };
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2 text-sm">
      <span className="shrink-0 text-muted">{label}</span>
      <span className="min-w-0 text-right break-words">{children}</span>
    </div>
  );
}

function lockText(lock: WorktreeStatus["lock"]): string {
  if (!lock) return t("없음");
  if (!lock.claude) return t("직접 건 잠금");
  return lock.alive ? t("Claude Code가 사용 중") : t("Claude Code · 종료된 프로세스");
}

function Summary({ st }: { st: WorktreeStatus }) {
  return (
    <>
      <div className="px-1" data-worktree-place>
        <div className="text-[15px] font-medium break-all">worktree {st.name}</div>
        <div className="mt-0.5 text-xs break-all text-muted">{shortPath(st.path)}</div>
        {st.branch && <div className="text-xs break-all text-muted">{t("브랜치 {branch}", { branch: st.branch })}</div>}
        {st.checkedOut && (
          <div className="mt-0.5 text-xs break-words text-muted" data-worktree-checked-out>
            {t("지금 {branch} 브랜치에 있습니다. 그 브랜치는 삭제하지 않습니다.", { branch: st.checkedOut })}
          </div>
        )}
      </div>
      {(st.exists || st.registered) && (
        <div className="mt-3 divide-y divide-line rounded-xl bg-bg px-3" data-worktree-status>
          <Row label={t("변경된 파일")}>{st.changed ? t("{n}개", { n: st.changed }) : t("없음")}</Row>
          <Row label={t("이 브랜치에만 있는 커밋")}>{st.commits ? t("{n}개", { n: st.commits }) : t("없음")}</Row>
          {st.ignoredFiles ? <Row label={t("git이 무시하는 파일·폴더")}>{t("{n}개", { n: st.ignoredFiles })}</Row> : null}
          <Row label={t("잠금")}>{lockText(st.lock)}</Row>
        </div>
      )}
    </>
  );
}

function IgnoreNote({ st }: { st: WorktreeStatus }) {
  if (st.ignored || !(st.exists || st.registered)) return null;
  return (
    <p className="mt-3 px-1 text-xs text-muted" data-worktree-ignore>
      {t(".claude/worktrees/가 .gitignore에 없어 원래 폴더의 git status에 표시됩니다.")}
    </p>
  );
}

// The second confirmation, when changed files or what git ignores would go, or commits stay on a branch.
function Confirm({ lines, label, busy, onCancel, onConfirm }: { lines: string[]; label: string; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="mt-4 rounded-xl border border-danger/40 px-3 py-3" data-worktree-confirm>
      <div className="text-[15px] font-medium">{t("정말 삭제하시겠습니까?")}</div>
      {lines.map((l) => (
        <p key={l} className="mt-1 text-sm text-muted">
          {l}
        </p>
      ))}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button onClick={onCancel} disabled={busy}>
          {t("취소")}
        </Button>
        <Button kind="danger" onClick={onConfirm} disabled={busy}>
          {busy ? <Spinner className="mx-auto size-5" /> : label}
        </Button>
      </div>
    </div>
  );
}

// The session menu's "worktree 정리": what the worktree holds, and removing it by hand.
export function WorktreeSheet({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const { status, error, reload } = useStatus(sessionId);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const [done, setDone] = useState<WorktreeRemoved>();

  const remove = (discard: boolean) => {
    setBusy(true);
    setFailed(undefined);
    call(sessionId, "worktree_remove", { discard, ...seenOf(status) }, REMOVE_WAIT_MS).then(
      (r) => {
        setDone(r);
        setBusy(false);
      },
      (e: Error) => {
        setFailed(errorText(e.message));
        setBusy(false);
        setConfirming(false);
        reload();
      },
    );
  };

  const blocked = status && removeBlocked(status);
  const stake = status ? atStake(status) : [];
  return (
    <Sheet title={t("worktree 정리")} onClose={onClose}>
      {!status && !error && <Waiting text={t("worktree를 살펴보는 중…")} />}
      {error && !status && <Failed text={error} onRetry={reload} />}
      {status && !done && (
        <>
          <Summary st={status} />
          {blocked && (
            <p className="mt-3 px-1 text-sm text-warn" data-worktree-blocked>
              {blocked}
            </p>
          )}
          {failed && (
            <p role="alert" className="selectable mt-3 px-1 text-sm text-danger" data-worktree-failed>
              {failed}
            </p>
          )}
          {confirming ? (
            <Confirm lines={stake} label={t("삭제")} busy={busy} onCancel={() => setConfirming(false)} onConfirm={() => remove(true)} />
          ) : (
            !blocked && (
              <Button kind="danger" className="mt-4 w-full" disabled={busy} onClick={() => (stake.length ? setConfirming(true) : remove(false))}>
                {busy ? <Spinner className="mx-auto size-5" /> : t("worktree 삭제")}
              </Button>
            )
          )}
          <IgnoreNote st={status} />
          {!confirming && <p className="mt-2 px-1 text-xs text-muted">{t("ccrc는 worktree를 자동으로 삭제하지 않습니다.")}</p>}
        </>
      )}
      {done && (
        <div className="px-1" data-worktree-done>
          <div className="text-[15px] font-medium">{t("worktree를 삭제했습니다")}</div>
          {done.discarded > 0 && <p className="mt-1 text-sm text-muted">{t("변경된 파일 {n}개를 폐기했습니다.", { n: done.discarded })}</p>}
          {done.branch &&
            (done.branchKept ? (
              <p className="mt-1 text-sm text-muted">
                {t("브랜치는 유지했습니다.")}
                <span className="block break-all">
                  {done.branch}
                  {done.commits ? ` · ${t("커밋 {n}개", { n: done.commits })}` : ""}
                </span>
              </p>
            ) : (
              <p className="mt-1 text-sm break-words text-muted">{done.checkedOut ? t("{branch} 브랜치도 삭제했습니다.", { branch: done.branch }) : t("브랜치도 삭제했습니다.")}</p>
            ))}
          {done.checkedOut && <p className="mt-1 text-sm break-words text-muted">{t("{branch} 브랜치는 그대로 두었습니다.", { branch: done.checkedOut })}</p>}
          <Button className="mt-4 w-full" onClick={onClose}>
            {t("닫기")}
          </Button>
        </div>
      )}
    </Sheet>
  );
}

// Archiving a session in a worktree asks whether the worktree goes too: removing it is the default when it holds no
// work, keeping it when it does. A worktree that cannot go now is left for the session menu; one already gone leaves
// nothing to ask, and the session is archived at once.
export function ArchiveWorktree({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const { status, error, reload } = useStatus(sessionId);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"archive" | "remove">();
  const [failed, setFailed] = useState<string>();
  const gone = Boolean(status && !status.exists && !status.registered);
  const archivedGone = useRef(false);

  const archive = async (removed?: WorktreeRemoved) => {
    await call(sessionId, "archive", { archived: true });
    patchSession(sessionId, { archived: true });
    toast(removed ? [t("보관하고 worktree를 삭제했습니다"), removedText(removed)].filter(Boolean).join(". ") : t("보관했습니다"));
    onClose();
  };
  const fail = (e: Error) => {
    setFailed(errorText(e.message));
    setBusy(undefined);
    setConfirming(false);
    reload();
  };
  const keep = () => {
    setBusy("archive");
    setFailed(undefined);
    archive().catch(fail);
  };
  const remove = (discard: boolean) => {
    setBusy("remove");
    setFailed(undefined);
    call(sessionId, "worktree_remove", { discard, ...seenOf(status) }, REMOVE_WAIT_MS)
      .then((r) => archive(r))
      .catch(fail);
  };
  useEffect(() => {
    if (!gone || archivedGone.current) return;
    archivedGone.current = true;
    keep();
  }, [gone]);

  const blocked = status ? removeBlocked(status) : error;
  const stake = status ? atStake(status) : [];
  const clean = !stake.length;
  const keepButton = (kind: "primary" | "secondary") => (
    <Button kind={kind} className="w-full" disabled={Boolean(busy)} onClick={keep}>
      {busy === "archive" ? <Spinner className="mx-auto size-5" /> : blocked ? t("보관") : t("worktree 유지")}
    </Button>
  );
  const removeButton = (kind: "primary" | "danger") => (
    <Button kind={kind} className="w-full" disabled={Boolean(busy)} onClick={() => (clean ? remove(false) : setConfirming(true))}>
      {busy === "remove" ? <Spinner className="mx-auto size-5" /> : t("보관 후 worktree 삭제")}
    </Button>
  );
  return (
    <Sheet title={t("보관")} onClose={onClose}>
      <p className="px-1 text-sm text-muted">
        <span className="block">{t("ccrc 목록에서만 숨깁니다.")}</span>
        <span className="block">{t("VS Code와 claude --resume에는 그대로 표시됩니다.")}</span>
      </p>
      {(!status && !error) || (gone && !failed) ? (
        <div className="mt-3">
          <Waiting text={gone ? t("보관하는 중…") : t("worktree를 살펴보는 중…")} />
        </div>
      ) : (
        <>
          {!gone && (
            <>
              <div className="mt-3 px-1 text-[15px] font-medium">{t("이 세션의 worktree도 삭제하시겠습니까?")}</div>
              {status && (
                <div className="mt-2">
                  <Summary st={status} />
                </div>
              )}
              {blocked && (
                <p className="mt-3 px-1 text-sm text-warn" data-worktree-blocked>
                  {blocked}
                  {status && removableLater(status) && <span className="block text-muted">{t("나중에 세션 메뉴의 worktree 정리에서 삭제할 수 있습니다.")}</span>}
                </p>
              )}
            </>
          )}
          {failed && (
            <p role="alert" className="selectable mt-3 px-1 text-sm text-danger" data-worktree-failed>
              {failed}
            </p>
          )}
          {confirming ? (
            <Confirm lines={stake} label={t("삭제 후 보관")} busy={busy === "remove"} onCancel={() => setConfirming(false)} onConfirm={() => remove(true)} />
          ) : (
            <div className="mt-4 space-y-2" data-archive-choices>
              {blocked ? (
                keepButton("primary")
              ) : clean ? (
                <>
                  {removeButton("primary")}
                  {keepButton("secondary")}
                </>
              ) : (
                <>
                  {keepButton("primary")}
                  {removeButton("danger")}
                </>
              )}
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
