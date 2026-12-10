import { useEffect, useState, type ReactNode, type RefObject } from "react";
import type { GitFileChange, GitRef } from "../../../../broker/src/protocol.ts";
import { t } from "../../i18n/index.ts";
import { fullTime } from "../../i18n/format.ts";
import { CopyButton } from "../CopyButton.tsx";
import { DiffView } from "../diff/DiffView.tsx";
import { ToolScroll } from "../frame/ToolFrame.tsx";
import { Counts, HIDDEN_WHY, STATUS_LABEL, noLines } from "../sheets/Changes.tsx";
import { Failed } from "../sheets/parts.tsx";
import { Icon, Skeleton, SkeletonLine, SkeletonRows, SkeletonText } from "../ui.tsx";
import { cachedCommit, cachedFile, gitError, readCommit, readFile } from "./store.ts";
import { plain, plainBody, short } from "./text.ts";

const CHIP: Record<GitRef["kind"], string> = {
  head: "bg-surface-2",
  branch: "bg-surface-2",
  worktree: "bg-surface-2 text-info",
  remote: "border border-line text-muted",
  tag: "bg-surface-2 text-warn",
};

// The names on a commit; max: how many show, the rest counted.
export function Chips({ refs, max }: { refs?: GitRef[]; max?: number }) {
  if (!refs?.length) return null;
  const shown = max ? refs.slice(0, max) : refs;
  return (
    <>
      {shown.map((r, i) => (
        <span
          key={`${i}:${r.kind}:${r.name}`}
          className={`flex max-w-36 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[11px] leading-[18px] font-medium ${r.current ? "bg-accent-soft text-accent" : CHIP[r.kind]}`}
          data-git-ref={r.kind}
        >
          {r.kind === "worktree" && <Icon.folder className="size-3 shrink-0" />}
          <span className="truncate">{plain(r.name)}</span>
        </span>
      ))}
      {max && refs.length > max && <span className="shrink-0 text-[11px] text-muted">+{refs.length - max}</span>}
    </>
  );
}

export const fileName = (f: GitFileChange) => plain(f.previousPath && f.newPath ? `${f.previousPath} → ${f.newPath}` : (f.newPath ?? f.path));

// A commit or a file over the graph, in the tab's place; under: another pane lies over it.
export function Pane({ children, depth, under, box, name }: { children: ReactNode; depth: 1 | 2; under?: boolean; box: RefObject<HTMLDivElement | null>; name: string }) {
  return (
    <div ref={box} tabIndex={-1} inert={under} className={`absolute inset-0 flex flex-col bg-bg outline-none ${depth === 2 ? "z-20" : "z-10"}`} data-git-pane={name}>
      {children}
    </div>
  );
}

function useRead<T>(cached: () => T | undefined, read: () => Promise<T>, key: string): [T | undefined, string | undefined, () => void] {
  const [got, setGot] = useState(cached);
  const [error, setError] = useState<string>();
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (got) return;
    let live = true;
    setError(undefined);
    read().then(
      (v) => live && setGot(v),
      (e: Error) => live && setError(e.message === "not_found" ? t("이 저장소에 해당 커밋이 없습니다.") : gitError(e)),
    );
    return () => {
      live = false;
    };
  }, [key, tries]);
  return [got, error, () => setTries((n) => n + 1)];
}

// One commit: its whole message, who made it and when, its parents and names, and the files it changed against its
// first parent (a merge) or against nothing (the first commit).
export function CommitView({ id, repo, sha, onParent, onFile }: { id: string; repo: string; sha: string; onParent: (sha: string) => void; onFile: (n: number, from: HTMLElement) => void }) {
  const [view, error, retry] = useRead(
    () => cachedCommit(id, repo, sha),
    () => readCommit(id, repo, sha),
    `${id}\n${repo}:${sha}`,
  );
  if (error) {
    return (
      <ToolScroll className="px-safe-5 pt-3 pb-safe">
        <Failed text={error} onRetry={retry} />
      </ToolScroll>
    );
  }
  if (!view) {
    return (
      <ToolScroll className="px-safe-5 pt-3 pb-safe">
        <Skeleton label={t("커밋을 읽는 중입니다")}>
          <SkeletonLine className="text-[16px]" width="70%" />
          <SkeletonText lines={2} className="mt-2 text-[13px]" />
          <SkeletonRows count={3} row="flex items-center gap-2 px-2 py-2.5" title="font-mono text-[13px]" meta={null} />
        </Skeleton>
      </ToolScroll>
    );
  }
  const [subject = "", ...rest] = view.message.split("\n");
  const body = rest.join("\n").replace(/^\n+/, "");
  const merge = view.parents.length > 1;
  return (
    <ToolScroll className="px-safe-5 pt-3 pb-safe">
      <h2 className="selectable text-[16px] leading-snug font-semibold break-words" data-git-subject>
        {plain(subject) || t("(메시지 없음)")}
      </h2>
      {body && <p className="selectable mt-2 text-[14px] break-words whitespace-pre-wrap">{plainBody(body)}</p>}
      {view.cut && <p className="mt-1 text-xs text-muted">{t("메시지가 길어 앞부분만 표시합니다.")}</p>}
      {view.refs && (
        <div className="mt-3 flex flex-wrap gap-1">
          <Chips refs={view.refs} />
        </div>
      )}
      <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
        <dt className="text-muted">{t("작성자")}</dt>
        <dd className="selectable break-words">
          {plain(view.author)} · {fullTime(new Date(view.at))}
        </dd>
        {view.committer !== undefined && (
          <>
            <dt className="text-muted">{t("커미터")}</dt>
            <dd className="selectable break-words">
              {plain(view.committer)} · {fullTime(new Date(view.committedAt ?? view.at))}
            </dd>
          </>
        )}
        <dt className="text-muted">{t("커밋")}</dt>
        <dd className="flex items-center gap-1">
          <span className="selectable min-w-0 flex-1 font-mono break-all" data-git-sha>
            {view.sha}
          </span>
          <span className="-my-3 -mr-2.5 shrink-0">
            <CopyButton text={view.sha} label={t("커밋 SHA 복사")} done={t("커밋 SHA를 복사했습니다")} />
          </span>
        </dd>
        <dt className="self-center text-muted">{t("부모 커밋")}</dt>
        <dd className="flex flex-wrap gap-1.5">
          {view.parents.length
            ? view.parents.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => onParent(p)}
                  className="relative rounded-md bg-surface-2 px-2 py-1 font-mono text-[13px] text-accent after:absolute after:-inset-y-1.5 after:inset-x-0"
                  data-git-parent={p}
                >
                  {short(p)}
                </button>
              ))
            : t("없음")}
        </dd>
      </dl>
      <p className="mt-3 text-xs text-muted" data-git-base={merge ? "merge" : view.parents.length ? "parent" : "root"}>
        {merge
          ? t("병합 커밋입니다. 첫 부모 {sha}와 비교한 변경 사항입니다.", { sha: short(view.parents[0]!) })
          : view.parents.length
            ? t("부모 커밋과 비교한 변경 사항입니다.")
            : t("첫 커밋입니다. 빈 저장소와 비교한 변경 사항입니다.")}
        {view.stats && (
          <span className="block">
            {t("파일 {n}개", { n: view.stats.files })} · <span className="text-ok">+{view.stats.added}</span> <span className="text-danger">−{view.stats.removed}</span>
          </span>
        )}
      </p>
      <div className="-mx-2 mt-1">
        {view.files.map((f, n) => {
          const why = f.hidden || f.binary ? noLines(f) : undefined;
          return (
            <button
              key={n}
              type="button"
              onClick={(e) => onFile(n, e.currentTarget)}
              className="flex w-full items-center gap-2 rounded-xl px-2 py-2.5 text-left hover:bg-surface-2"
              data-git-file={f.hidden ? "hidden" : "lines"}
            >
              <span className="min-w-0 flex-1">
                <span className="block font-mono text-[13px] break-all">{fileName(f)}</span>
                {(STATUS_LABEL[f.status] || why) && <span className="block text-xs text-muted">{[t(STATUS_LABEL[f.status]), why ? t(why) : ""].filter(Boolean).join(" · ")}</span>}
              </span>
              <Counts f={f} />
              <Icon.chevronRight className="size-4 shrink-0 text-muted" />
            </button>
          );
        })}
      </div>
      {!view.files.length && !view.more && <p className="py-2 text-sm text-muted">{t("변경된 파일이 없습니다")}</p>}
      {view.secret ? <p className="py-1 text-xs text-muted">{t("키·토큰 파일 {n}개는 목록에서 제외했습니다.", { n: view.secret })}</p> : null}
      {view.more ? (
        <p className="py-1 text-xs text-muted">
          {view.files.length
            ? t("파일이 많아 {n}개는 목록에서 제외했습니다.", { n: view.more })
            : t("변경된 파일이 너무 많아({n}개) 목록은 표시하지 않습니다.", { n: view.more })}
        </p>
      ) : null}
    </ToolScroll>
  );
}

// A file of a commit, its lines against the commit's first parent.
export function FileView({ id, repo, sha, n }: { id: string; repo: string; sha: string; n: number }) {
  const listed = cachedCommit(id, repo, sha)?.files[n];
  const [file, error, retry] = useRead(
    () => cachedFile(id, repo, sha, n),
    () => readFile(id, repo, sha, n),
    `${id}\n${repo}:${sha}:${n}`,
  );
  const f = file ?? listed;
  return (
    <ToolScroll className="px-safe-5 pt-3 pb-safe">
      {f && (
        <div className="mb-3 flex items-start gap-2">
          <div className="selectable min-w-0 flex-1 font-mono text-[13px] break-all" data-git-path>
            {fileName(f)}
          </div>
          <Counts f={f} />
        </div>
      )}
      {error ? (
        <Failed text={error} onRetry={retry} />
      ) : !file ? (
        <Skeleton label={t("diff를 읽는 중입니다")}>
          <SkeletonText lines={8} className="font-mono text-[12px]" ragged />
        </Skeleton>
      ) : file.hunks?.length ? (
        <DiffView hunks={file.hunks} cut={file.cut} full />
      ) : (
        <p className="py-2 text-sm text-muted" data-git-no-lines>
          {t((file.hidden ? HIDDEN_WHY : noLines(file)) ?? "")}
        </p>
      )}
    </ToolScroll>
  );
}
