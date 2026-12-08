import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { GitCommit } from "../../../../broker/src/protocol.ts";
import { t } from "../../i18n/index.ts";
import { relTime } from "../../labels.ts";
import { dismissTop, layered, useLayer, useLayerState } from "../../nav.ts";
import { useApp } from "../../state.ts";
import { EmptyState } from "../frame/Frame.tsx";
import { ToolActions, ToolBar, ToolScroll } from "../frame/ToolFrame.tsx";
import type { ToolBodyProps } from "../frame/toolTabs.ts";
import { ChangesSheet } from "../sheets/Changes.tsx";
import { Failed } from "../sheets/parts.tsx";
import { Button, Icon, Skeleton, SkeletonRows, Spinner } from "../ui.tsx";
import { Chips, CommitView, FileView, Pane, fileName } from "./CommitPane.tsx";
import { lanes, type Row } from "./lanes.ts";
import { cachedCommit, cachedFile, checkGraph, graphOf, keepScroll, loadGraph, loadMore, setRemote, useGraph } from "./store.ts";
import { plain, short } from "./text.ts";

const ROW = 52;
const LANE = 14;
const EDGE = 9;
const STROKES = ["stroke-accent", "stroke-info", "stroke-ok", "stroke-warn", "stroke-danger"];
const FILLS = ["fill-accent", "fill-info", "fill-ok", "fill-warn", "fill-danger"];
const at = (col: number) => EDGE + col * LANE;

// The graph beside the rows, one path per colour; the session's HEAD is a ring. A tap picks the row it falls in.
function Lines({ commits, rows, width, head, onPick }: { commits: GitCommit[]; rows: Row[]; width: number; head?: string; onPick: (sha: string) => void }) {
  const paths = useMemo(() => {
    const d = STROKES.map(() => "");
    rows.forEach((r, i) => {
      const top = i * ROW;
      for (const l of r.lines) {
        const y1 = l.part === "bottom" ? top + ROW / 2 : top;
        const y2 = l.part === "top" ? top + ROW / 2 : top + ROW;
        const [x1, x2, ym] = [at(l.from), at(l.to), (y1 + y2) / 2];
        d[l.color % STROKES.length] += x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${ym} ${x2} ${ym} ${x2} ${y2}`;
      }
    });
    return d;
  }, [rows]);
  return (
    <svg
      width={width}
      height={rows.length * ROW}
      className="block"
      aria-hidden
      onClick={(e) => {
        const c = commits[Math.floor((e.clientY - e.currentTarget.getBoundingClientRect().top) / ROW)];
        if (c) onPick(c.sha);
      }}
    >
      {paths.map((d, i) => d && <path key={i} d={d} className={STROKES[i]} fill="none" strokeWidth={2} strokeLinecap="round" />)}
      {rows.map((r, i) => {
        const sha = commits[i]!.sha;
        const color = r.color % STROKES.length;
        return sha === head ? (
          <circle key={sha} cx={at(r.col)} cy={i * ROW + ROW / 2} r={5} className={`fill-bg ${STROKES[color]}`} strokeWidth={2.5} data-git-head />
        ) : (
          <circle key={sha} cx={at(r.col)} cy={i * ROW + ROW / 2} r={4} className={FILLS[color]} />
        );
      })}
    </svg>
  );
}

const CommitRow = memo(function CommitRow({ c, head, onPick }: { c: GitCommit; head: boolean; onPick: (sha: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onPick(c.sha)}
      className="flex h-[52px] w-full min-w-0 flex-col justify-center gap-0.5 rounded-lg pl-2 text-left hover:bg-surface-2"
      data-git-commit={c.sha}
    >
      <span className="flex w-full min-w-0 items-center gap-1">
        <Chips refs={c.refs} max={2} />
        <span className={`min-w-0 truncate text-[14px] leading-5 ${head ? "font-semibold" : ""}`}>{plain(c.subject) || t("(메시지 없음)")}</span>
      </span>
      <span className="w-full truncate text-xs leading-4 text-muted">
        <span className="font-mono">{short(c.sha)}</span> · {plain(c.author)} · {relTime(c.at)}
      </span>
    </button>
  );
});

function BackLink({ label, mono, onClick }: { label: string; mono?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative -ml-1 flex shrink-0 items-center gap-0.5 rounded-lg py-1 pr-1.5 text-sm text-accent after:absolute after:inset-x-0 after:-inset-y-2 ${mono ? "font-mono" : ""}`}
      data-git-back
    >
      <Icon.back className="size-4" />
      {label}
    </button>
  );
}

// A step of the history for as long as it is on the page, closed by the back, the edge swipe and Escape.
function Entry({ close }: { close: () => void }) {
  useLayer(close);
  return null;
}

const refocus = (el: Element | null | undefined) => setTimeout(() => el instanceof HTMLElement && el.isConnected && el.focus({ preventScroll: true }));

// The Git tab: the commit graph of the repository the session's folder belongs to, read only. A commit opens over the
// graph and a file of it over the commit, each a step of the history on a phone and in the panel's place beside the
// screen, closed by Escape there.
export default function GitTab({ place, shown, beside }: ToolBodyProps) {
  const id = place.kind === "chat" ? place.sessionId : "";
  const g = useGraph(id);
  const log = g.log;
  const commits = log?.commits;
  const rows = useMemo(() => (commits ? lanes(commits) : []), [commits]);
  const width = useMemo(() => at(Math.max(1, ...rows.map((r) => r.width)) - 1) + EDGE, [rows]);
  const [layerSha, setLayerSha, renameLayerSha] = useLayerState<string>("git");
  const [layerFile, setLayerFile] = useLayerState<string>("gitfile");
  const [panelSha, setPanelSha] = useState<string | null>(null);
  const [panelFile, setPanelFile] = useState<string | null>(null);
  const [changes, setChanges] = useState(false);
  const sha = beside ? panelSha : layerSha;
  const fileKey = beside ? panelFile : layerFile;
  const n = sha && fileKey?.startsWith(`${sha}.`) ? Number(fileKey.slice(sha.length + 1)) : NaN;
  const file = Number.isInteger(n) ? n : null;
  const list = useRef<HTMLDivElement>(null);
  const commitBox = useRef<HTMLDivElement>(null);
  const fileBox = useRef<HTMLDivElement>(null);

  const openCommit = useCallback((s: string) => (beside ? setPanelSha(s) : setLayerSha(s)), [beside, setLayerSha]);
  const toParent = (p: string) => (beside ? setPanelSha(p) : renameLayerSha(p));
  const openFile = (i: number) => (beside ? setPanelFile(`${sha}.${i}`) : setLayerFile(`${sha}.${i}`));
  const back = () => {
    if (!beside) return dismissTop();
    if (file !== null) {
      setPanelFile(null);
      refocus(commitBox.current?.querySelectorAll("[data-git-file]")[file]);
    } else if (sha) {
      setPanelSha(null);
      refocus(list.current?.querySelector(`[data-git-commit="${sha}"]`));
    }
  };
  // In the panel a pane takes the focus as it opens, so Escape pressed in it closes the pane, not the panel.
  useEffect(() => {
    if (beside) (file !== null ? fileBox : commitBox).current?.focus({ preventScroll: true });
  }, [beside, sha, file]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !beside || !sha || layered()) return;
    e.preventDefault();
    e.stopPropagation();
    back();
  };

  const busyTurn = useApp((s) => s.chat?.sessionId === id && Boolean(s.chat.state?.busy));
  const wasBusy = useRef(busyTurn);
  useEffect(() => {
    if (id && shown) void checkGraph(id);
  }, [id, shown]);
  useEffect(() => {
    const ended = wasBusy.current && !busyTurn;
    wasBusy.current = busyTurn;
    if (ended && shown && id) void checkGraph(id);
  }, [busyTurn, shown, id]);

  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || !log || !list.current) return;
    restored.current = true;
    list.current.scrollTop = graphOf(id).scroll;
  }, [log, id]);
  useLayoutEffect(() => {
    const el = list.current;
    return () => {
      if (el) keepScroll(id, el.scrollTop);
    };
  }, [id]);

  if (!id) return null;
  const listed = sha ? cachedCommit(id, sha) : undefined;
  const opened = sha && file !== null ? (cachedFile(id, sha, file) ?? listed?.files[file]) : undefined;
  const where = !log || log.state !== "ok" ? "" : log.branch ? plain(log.branch) : log.head ? t("HEAD 분리됨 · {sha}", { sha: short(log.head) }) : t("아직 커밋이 없습니다");

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      {sha && file !== null && (
        <Pane depth={2} box={fileBox} name="file">
          <FileView key={`${sha}.${file}`} id={id} sha={sha} n={file} />
        </Pane>
      )}
      {sha && (
        <Pane depth={1} under={file !== null} box={commitBox} name="commit">
          <CommitView key={sha} id={id} sha={sha} onParent={toParent} onFile={openFile} />
        </Pane>
      )}
      {!beside && layerSha && (
        <Entry
          close={() => {
            setLayerSha(null);
            setLayerFile(null);
          }}
        />
      )}
      {!beside && layerSha && file !== null && <Entry close={() => setLayerFile(null)} />}
      {sha ? (
        <ToolBar>
          <BackLink label={file !== null ? short(sha) : t("그래프")} mono={file !== null} onClick={back} />
          <span className="min-w-0 truncate font-mono text-sm text-muted" data-git-title>
            {file !== null ? (opened ? fileName(opened) : "") : short(sha)}
          </span>
        </ToolBar>
      ) : (
        <>
          <ToolBar>
            <Icon.branch className="size-4 shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate text-sm" data-git-where>
              {where}
              {log?.worktree ? ` · ${t("worktree {name}", { name: plain(log.worktree) })}` : ""}
            </span>
            {log?.state === "ok" && (log.remotes || g.remote) ? (
              <button
                type="button"
                aria-pressed={g.remote}
                disabled={Boolean(g.busy)}
                onClick={() => void setRemote(id, !g.remote)}
                className={`relative shrink-0 rounded-full border px-2.5 py-1 text-xs after:absolute after:inset-x-0 after:-inset-y-2 disabled:opacity-60 ${g.remote ? "border-accent bg-accent-soft text-accent" : "border-line text-muted"}`}
                data-git-remote
              >
                {t("원격 브랜치도")}
              </button>
            ) : null}
          </ToolBar>
          <ToolActions>
            <button
              type="button"
              onClick={() => void loadGraph(id)}
              disabled={g.busy === "load"}
              aria-label={t("새로고침")}
              className="-m-1 shrink-0 rounded-lg p-3 text-muted disabled:opacity-60"
              data-git-refresh
            >
              {g.busy === "load" ? <Spinner className="size-5" /> : <Icon.refresh />}
            </button>
          </ToolActions>
        </>
      )}
      <div className="flex min-h-0 flex-1 flex-col" inert={Boolean(sha)}>
        <ToolScroll ref={list}>
          {!log ? (
            g.error ? (
              <EmptyState
                icon={<Icon.refresh className="size-6" />}
                title={t("Git 기록을 읽지 못했습니다")}
                detail={g.error}
                action={<Button onClick={() => void loadGraph(id)}>{t("다시 시도")}</Button>}
              />
            ) : (
              <Skeleton label={t("Git 기록을 읽는 중입니다")}>
                <SkeletonRows count={8} row="flex h-[52px] items-center gap-3 px-safe-5" lead={<span className="skeleton block size-2.5 shrink-0 rounded-full" />} title="text-[14px]" />
              </Skeleton>
            )
          ) : log.state === "none" ? (
            <EmptyState icon={<Icon.branch className="size-6" />} title={t("git 저장소가 아닙니다.")} detail={t("세션 폴더가 git 저장소 안에 있으면 커밋 그래프를 보여 줍니다.")} />
          ) : (
            <>
              {g.error && (
                <div className="px-safe-5 pt-2">
                  <Failed text={g.error} onRetry={() => void loadGraph(id)} />
                </div>
              )}
              {log.uncommitted ? (
                <button
                  type="button"
                  onClick={() => setChanges(true)}
                  className="flex h-[52px] w-full items-center gap-2 px-safe-5 text-left hover:bg-surface-2"
                  data-git-uncommitted={log.uncommitted}
                >
                  <span className="size-[18px] shrink-0 rounded-full border-2 border-dashed border-muted" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-[14px]">{t("커밋하지 않은 변경")}</span>
                  <span className="shrink-0 rounded-full bg-surface-2 px-2 text-xs leading-5 font-semibold">{log.uncommitted}</span>
                  <Icon.chevronRight className="size-4 shrink-0 text-muted" />
                </button>
              ) : null}
              {log.commits.length ? (
                <div className="flex pl-[calc(1.25rem+var(--sal))]">
                  <div className="max-w-[40%] shrink-0 overflow-x-auto overflow-y-hidden overscroll-x-contain" style={{ width }} data-git-graph>
                    <Lines commits={log.commits} rows={rows} width={width} head={log.head} onPick={openCommit} />
                  </div>
                  <div className="min-w-0 flex-1 pr-[calc(0.75rem+var(--sar))]">
                    {log.commits.map((c) => (
                      <CommitRow key={c.sha} c={c} head={c.sha === log.head} onPick={openCommit} />
                    ))}
                  </div>
                </div>
              ) : (
                <EmptyState icon={<Icon.branch className="size-6" />} title={t("아직 커밋이 없습니다")} />
              )}
              {log.more || g.moreError ? (
                <div className="flex justify-center px-safe-5 py-3">
                  {g.moreError ? (
                    <Failed text={g.moreError} onRetry={() => void loadMore(id)} />
                  ) : (
                    <Button onClick={() => void loadMore(id)} disabled={Boolean(g.busy)}>
                      {g.busy === "more" ? <Spinner className="size-5" /> : t("더 보기")}
                    </Button>
                  )}
                </div>
              ) : null}
            </>
          )}
          <div className="pb-safe" />
        </ToolScroll>
      </div>
      {changes && <ChangesSheet sessionId={id} start="git" onClose={() => setChanges(false)} />}
    </div>
  );
}
