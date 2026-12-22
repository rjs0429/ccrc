import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SessionSummary } from "../../../broker/src/protocol.ts";
import type { Mark, SearchResponse, SearchResult, SearchSnippet } from "../../../broker/src/search-protocol.ts";
import { ApiError, api } from "../api.ts";
import { clearLines, useLines, type Line } from "../components/frame/changes.ts";
import { ChangeLine, UndoPill, changedMark } from "../components/frame/Frame.tsx";
import { FileLinks } from "../components/fileLinks.ts";
import { ask, placeKey } from "../components/files/store.ts";
import { ToolEntry, ToolFrame, paneRoom, useTools } from "../components/frame/ToolFrame.tsx";
import { openTool, type ToolPlace } from "../components/frame/toolTabs.ts";
import { ScrollArea } from "../components/ScrollArea.tsx";
import { ArchivedBadge, FolderActions, SessionActions, markAllRead, setArchived, setFolderHidden, setHidden } from "../components/SessionActions.tsx";
import { Icon, Skeleton, SkeletonBlock, SkeletonCircle, SkeletonRows, Spinner, screenRows } from "../components/ui.tsx";
import { UpdateBanner } from "../components/UpdateBanner.tsx";
import { TitleText } from "../components/TitleText.tsx";
import { useLongPress } from "../components/useLongPress.ts";
import { t, tc } from "../i18n/index.ts";
import { baseName, brokerSessionsBlocked, hostLabel, needsAnswer, outsideWait, relTime, sessionTitle, shortPath } from "../labels.ts";
import { kept, nav, useKept, useLayerState } from "../nav.ts";
import { loggedOut, openAt, refreshAll, refreshSessions, useApp } from "../state.ts";
import { markText } from "../temp.ts";
import { toTop } from "../topTap.ts";
import { groupFolder, placeLabel, shownBranch } from "../worktree.ts";
import { NO_AUTOFILL } from "../fields.ts";

// "all" leaves archived sessions out; what runs, waits for input or is unread shows archived or not. Hidden sessions
// show only in "hidden" and, so no request goes unanswered, in "waiting"; the foot of the list opens "hidden" from the
// other views.
type Filter = "all" | "running" | "waiting" | "unread" | "archived" | "hidden";
type Tab = "sessions" | "folders";
const FILTERS: Filter[] = ["all", "running", "waiting", "unread", "archived", "hidden"];
const PAGE = 80;
const REFRESH_MS = 10_000;
const SEARCH_DELAY_MS = 250;
const PENDING_RETRY_MS = 1500;
const QUERY_MAX = 200;
// A list in portrait; cards in columns once the screen is wide, as in landscape.
const CARDS = "sm:grid sm:grid-cols-2 sm:gap-2 sm:px-3 xl:grid-cols-3";
const CARD = "border-b border-line sm:rounded-xl sm:border sm:bg-surface";
// Temporary sessions sit apart at the top, in a dashed box in portrait and as dashed cards once the screen is wide.
const TEMP_CARDS = "mx-3 mb-3 overflow-hidden rounded-xl border border-dashed border-accent/50 sm:mx-0 sm:grid sm:grid-cols-2 sm:gap-2 sm:overflow-visible sm:rounded-none sm:border-0 sm:px-3 xl:grid-cols-3";
const TEMP_CARD = "border-b border-line last:border-b-0 sm:rounded-xl sm:border sm:border-dashed sm:border-accent/50 sm:bg-surface";
const HEAD = "flex flex-wrap items-center gap-x-2 gap-y-2 px-safe-3 pt-2.5 pb-2 short:flex-nowrap short:py-1.5";
const CHIPS = "flex gap-1.5 overflow-x-auto px-4 py-2.5 short:py-2";
const SESSION_ROW = "flex w-full items-start gap-3 px-4 py-3";
const FOLDER_ROW = "flex w-full items-center gap-3 px-4 py-3";
const ROW_PX = 64;
const HOME_TOOLS: ToolPlace = { kind: "home" };

// A file a path in home's tools names (a terminal's) opens in home's files tab.
function openHomeFile(href: string, base?: string, from?: string): void {
  const key = placeKey(HOME_TOOLS);
  ask(key, { kind: "file", target: base ? { href, base } : { href } }, from);
  if (!openTool("files")) ask(key, undefined);
}

// The last search stays when the user opens a result and comes back.
let lastSearch: { q: string; found?: SearchResponse } = { q: "" };

const isTab = (v: unknown): v is Tab => v === "sessions" || v === "folders";
const isFilter = (v: unknown): v is Filter => FILTERS.includes(v as Filter);
const isFolder = (v: unknown): v is string | null => v === null || typeof v === "string";
const isLimit = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= PAGE;

function Marked({ text, marks }: { text: string; marks: Mark[] }) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const [s, e] of marks) {
    if (s < at || e > text.length) continue;
    if (s > at) parts.push(text.slice(at, s));
    parts.push(
      <mark key={s} className="rounded-[3px] bg-accent/20 font-semibold text-fg">
        {text.slice(s, e)}
      </mark>,
    );
    at = e;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

function openSnippet(sessionId: string, sn: SearchSnippet): void {
  openAt(sessionId, sn.itemId, sn.earlier);
}

function Meta({ text, archived, vscode }: { text: string; archived?: boolean; vscode?: boolean }) {
  if (!archived) return <span className="mt-0.5 block truncate text-xs text-muted">{text}</span>;
  return (
    <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted">
      <ArchivedBadge vscode={vscode} />
      <span className="truncate">{text}</span>
    </span>
  );
}

function SearchRow({ r }: { r: SearchResult }) {
  const meta = [placeLabel(r.cwd), relTime(r.lastModified), r.hits ? t("메시지 {n}건", { n: r.hits }) : ""].filter(Boolean).join(" · ");
  return (
    <div className="mx-auto max-w-3xl border-b border-line">
      <button onClick={() => openAt(r.id, r.snippets.find((sn) => !sn.earlier)?.itemId)} className="block w-full px-4 pt-3 pb-1 text-left active:bg-surface-2">
        <span className="block truncate text-[15px] font-medium">{r.title.trim() ? <Marked text={r.title} marks={r.titleMarks} /> : sessionTitle(r)}</span>
        <Meta text={meta} archived={r.archived} vscode={r.vscodeArchived} />
      </button>
      <div className="pb-2">
        {r.snippets.map((sn) => (
          <button key={sn.itemId} onClick={() => openSnippet(r.id, sn)} className="block w-full px-4 py-1 text-left active:bg-surface-2">
            <span className="line-clamp-2 text-[13px] leading-snug text-muted">
              <span className="mr-1 font-medium text-fg">{sn.role === "user" ? t("나") : "Claude"}</span>
              {sn.earlier && <span className="mr-1 text-[11px]">{t("(요약 전)")}</span>}
              {sn.cutStart && "…"}
              <Marked text={sn.text} marks={sn.marks} />
              {sn.cutEnd && "…"}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

// Results stay on screen while a new query is typed; a failed request clears those of another query.
function useSearch(q: string): { found?: SearchResponse; busy: boolean; failed: boolean; retry: () => void } {
  const [found, setFound] = useState<{ q: string; r: SearchResponse } | undefined>(q === lastSearch.q && lastSearch.found ? { q, r: lastSearch.found } : undefined);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);
  useEffect(() => {
    const query = q.trim();
    const n = ++seq.current;
    setFailed(false);
    if (!query) {
      setFound(undefined);
      setBusy(false);
      lastSearch = { q };
      return;
    }
    let timer: number | undefined;
    const run = async (tries: number) => {
      setBusy(true);
      try {
        const r = await api.search(query);
        if (n !== seq.current) return;
        setFound({ q, r });
        lastSearch = { q, found: r };
        if (r.pending && tries > 0) timer = window.setTimeout(() => void run(tries - 1), PENDING_RETRY_MS);
      } catch (e) {
        if (n !== seq.current) return;
        if (e instanceof ApiError && e.status === 401) return loggedOut("expired");
        setFailed(true);
        setFound((f) => (f?.q === q ? f : undefined));
      } finally {
        if (n === seq.current) setBusy(false);
      }
    };
    timer = window.setTimeout(() => void run(20), lastSearch.q === q && lastSearch.found ? 0 : SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [q, attempt]);
  return { found: found?.r, busy, failed, retry: () => setAttempt((a) => a + 1) };
}

function status(s: SessionSummary): { text: string; dot: string } {
  const host = hostLabel(s.host);
  if (s.state === "owned" || s.state === "attached") {
    if (s.pendingCount) return { text: s.state === "attached" ? t("입력 필요 · {host}", { host }) : t("입력 필요"), dot: "bg-warn" };
    if (s.busy) return { text: s.state === "attached" ? t("{host}에서 작업 중", { host }) : t("작업 중"), dot: "bg-accent animate-pulse" };
    return { text: s.state === "attached" ? t("{host} 연결됨", { host }) : t("원격 실행 중"), dot: "bg-ok" };
  }
  if (s.state === "live") {
    const only = s.inbox ? "" : ` · ${t("보기 전용")}`;
    if (outsideWait(s)) return { text: `${t("입력 필요 · {host}", { host })}${only}`, dot: "bg-warn" };
    return s.busy ? { text: `${t("{host}에서 작업 중", { host })}${only}`, dot: "bg-info animate-pulse" } : { text: `${t("{host}에서 열림", { host })}${only}`, dot: "bg-info" };
  }
  return { text: s.folderMissing ? t("폴더 없음") : "", dot: "border border-line" };
}

// A long press or a right click opens the session's actions; in the archived view the row also offers to restore it,
// in the hidden view to show it again unless its folder is hidden. A change made to it on this screen (line) takes the
// place of its second line, and its undo that of those offers.
function SessionRow({ s, view, line, onActions }: { s: SessionSummary; view: Filter; line?: Line; onActions: (s: SessionSummary) => void }) {
  const press = useLongPress(() => onActions(s));
  const st = status(s);
  const meta = (s.temp ? [st.text, markText(s.temp), relTime(s.lastModified)] : [st.text, placeLabel(s.cwd), shownBranch(s.cwd, s.branch) ?? "", relTime(s.lastModified)])
    .filter(Boolean)
    .join(" · ");
  const restore = view === "archived" && s.archived;
  const unhide = view === "hidden" && s.hidden && !s.folderHidden;
  const row = (
    <button
      {...press}
      onClick={() => nav.open({ name: "chat", sessionId: s.id })}
      className={`${SESSION_ROW} text-left select-none [-webkit-touch-callout:none] active:bg-surface-2 ${line || restore || unhide ? "min-w-0 flex-1 sm:rounded-xl" : s.temp ? TEMP_CARD : CARD}`}
      {...(s.temp ? { "data-temp-row": s.temp.chip } : {})}
    >
      <span className={`mt-1.5 size-2.5 shrink-0 rounded-full ${st.dot}`} />
      <span className="min-w-0 flex-1">
        {/* The sr-only text after the title is absolutely placed; this line contains and clips it, so it cannot widen the page. */}
        <span className={`relative block truncate text-[15px] ${needsAnswer(s) || s.unread ? "font-semibold" : "font-medium"}`}>
          <TitleText text={sessionTitle(s)} />
          {s.unread && <span className="sr-only"> · {t("읽지 않음")}</span>}
          {(s.muted || s.folderMuted) && <span className="sr-only"> · {t("알림 꺼짐")}</span>}
          {view !== "hidden" && hiddenOf(s) && <span className="sr-only"> · {t("숨김")}</span>}
        </span>
        {line ? <ChangeLine line={{ ...line, undo: undefined }} /> : <Meta text={meta} archived={s.archived && view !== "archived"} vscode={s.vscodeArchived} />}
      </span>
      {(s.muted || s.folderMuted) && (
        <span className="mt-1 shrink-0 text-muted" data-muted>
          <Icon.bellOff className="size-3.5" />
        </span>
      )}
      {view !== "hidden" && hiddenOf(s) && (
        <span className="mt-1 shrink-0 text-muted" data-hidden-mark>
          <Icon.eyeOff className="size-3.5" />
        </span>
      )}
      {s.unread && <span className="mt-1.5 size-2.5 shrink-0 rounded-full bg-accent" data-unread-dot />}
    </button>
  );
  if (line) return <Changed row={row} line={line} />;
  if (restore) return <Undo row={row} label={t("보관 해제")} onClick={() => setArchived(s.id, false, s.vscodeArchived)} />;
  if (unhide) return <Undo row={row} label={t("숨김 해제")} onClick={() => setHidden(s.id, false)} />;
  return row;
}

// A row with the button that takes back what put it in its view.
function Undo({ row, label, onClick }: { row: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <div className={`flex items-center ${CARD}`}>
      {row}
      <button onClick={onClick} className="mr-2 min-h-11 shrink-0 rounded-lg px-3 text-sm font-medium text-accent active:bg-surface-2">
        {label}
      </button>
    </div>
  );
}

// A row changed on this screen, held in place with the undo of its change until the view or the screen changes.
function Changed({ row, line }: { row: React.ReactNode; line: Line }) {
  return (
    <div className={`flex items-center ${CARD}`} data-changed-row data-changed={changedMark(line)}>
      {row}
      {line.undo && (line.state === "done" || line.state === "busy") && (
        <span className="mr-3 shrink-0">
          <UndoPill onClick={line.undo} busy={line.state === "busy"} />
        </span>
      )}
    </div>
  );
}

interface FolderGroup {
  cwd: string;
  count: number;
  archived: number;
  running: number;
  last: number;
  hidden: boolean;
  muted: boolean;
}

// Hidden by itself or with its folder.
const hiddenOf = (s: SessionSummary): boolean => Boolean(s.hidden || s.folderHidden);

// A session in a worktree goes with its repository.
function groupFolders(list: SessionSummary[]): FolderGroup[] {
  const map = new Map<string, FolderGroup>();
  for (const s of list) {
    const cwd = groupFolder(s.cwd);
    const g = map.get(cwd) ?? { cwd, count: 0, archived: 0, running: 0, last: 0, hidden: false, muted: false };
    if (s.archived) g.archived++;
    else g.count++;
    if (s.state !== "inactive") g.running++;
    g.last = Math.max(g.last, s.lastModified);
    g.hidden ||= Boolean(s.folderHidden);
    g.muted ||= Boolean(s.folderMuted);
    map.set(cwd, g);
  }
  return [...map.values()].sort((a, b) => b.last - a.last);
}

// A tap shows the folder's sessions; a long press or a right click opens its actions. In the hidden view the row also
// offers to show it again.
function FolderRow({ g, line, onOpen, onActions }: { g: FolderGroup; line?: Line; onOpen: () => void; onActions: () => void }) {
  const press = useLongPress(onActions);
  const row = (
    <button
      {...press}
      onClick={onOpen}
      className={`${FOLDER_ROW} text-left select-none [-webkit-touch-callout:none] active:bg-surface-2 ${line || g.hidden ? "min-w-0 flex-1 sm:rounded-xl" : CARD}`}
      data-folder-row={baseName(g.cwd)}
    >
      <Icon.folder className="size-5 shrink-0 text-muted" />
      <span className="min-w-0 flex-1">
        <span className="relative block truncate text-[15px] font-medium">
          {baseName(g.cwd)}
          {g.muted && <span className="sr-only"> · {t("알림 꺼짐")}</span>}
        </span>
        {line ? <ChangeLine line={{ ...line, undo: undefined }} /> : <span className="block truncate text-xs text-muted">{shortPath(g.cwd)}</span>}
      </span>
      {g.muted && (
        <span className="shrink-0 text-muted" data-folder-muted>
          <Icon.bellOff className="size-3.5" />
        </span>
      )}
      <span className="shrink-0 text-right text-xs text-muted">
        <span className="block">{g.count > 0 ? t("세션 {n}", { n: g.count }) : t("보관 {n}", { n: g.archived })}</span>
        {g.running > 0 && <span className="block text-info">{t("실행 중 {n}", { n: g.running })}</span>}
      </span>
    </button>
  );
  if (line) return <Changed row={row} line={line} />;
  return g.hidden ? <Undo row={row} label={t("숨김 해제")} onClick={() => setFolderHidden(g.cwd, false)} /> : row;
}

// The foot of the list, where what is hidden is kept; a dot tells of an unread session among them. The view it opens
// starts at its top, its chip and hidden folders in sight.
function HiddenFoot({ n, unread, onOpen }: { n: number; unread: boolean; onOpen: () => void }) {
  return (
    <button
      onClick={(e) => {
        e.currentTarget.closest("main")?.scrollTo({ top: 0 });
        onOpen();
      }}
      className="flex min-h-11 w-full items-center justify-center gap-1.5 py-4 text-sm text-muted"
      data-hidden-foot
    >
      <Icon.eyeOff className="size-4" />
      {t("숨김 {n}", { n })}
      {unread && <span className="size-2 rounded-full bg-accent" data-hidden-unread />}
    </button>
  );
}

function inView(s: SessionSummary, filter: Filter): boolean {
  if (filter === "running") return s.state !== "inactive";
  if (filter === "waiting") return needsAnswer(s);
  if (filter === "unread") return Boolean(s.unread);
  return filter === "archived" ? Boolean(s.archived) : !s.archived;
}

// The hidden view lists a hidden folder as one row until it is chosen.
function listed(s: SessionSummary, filter: Filter, folder: string | null): boolean {
  if (filter === "hidden") return hiddenOf(s) && (folder !== null || !s.folderHidden);
  return inView(s, filter) && (filter === "waiting" || !hiddenOf(s));
}

// The list in outline, the chosen tab's rows filling the screen and no more: a list coming back scrolled waits for the
// real rows to reach its place.
function ListBones({ tab }: { tab: Tab }) {
  const count = screenRows(ROW_PX);
  return (
    <div className="h-full overflow-hidden">
      {tab === "sessions" ? (
        <>
          <div className={CHIPS}>
            {["w-6", "w-12", "w-14", "w-14"].map((w, n) => (
              <span key={n} className="skeleton shrink-0 rounded-full px-3 py-[5px] text-[13px]">
                <span className={`block h-lh ${w}`} />
              </span>
            ))}
          </div>
          <div className={CARDS}>
            <SkeletonRows count={count} row={`${SESSION_ROW} ${CARD}`} lead={<SkeletonCircle className="mt-1.5 size-2.5" />} metaClass="mt-0.5" />
          </div>
        </>
      ) : (
        <div className={`py-1 sm:pt-3 ${CARDS}`}>
          <SkeletonRows count={count} row={`${FOLDER_ROW} ${CARD}`} lead={<SkeletonBlock className="size-5 shrink-0 rounded-md" />} trail={<SkeletonBlock className="h-3 w-12 shrink-0 rounded" />} />
        </div>
      )}
    </div>
  );
}

// The home screen in outline while the app does not know the login yet, as Home draws it.
export function HomeLoading() {
  const tab = kept("home.tab");
  return (
    <Skeleton className="flex h-dvh flex-col">
      <header className="screen-header pt-safe border-b border-line bg-bg">
        <div className={HEAD}>
          <div className="order-1 flex-1 pl-1 short:flex-none">
            <SkeletonBlock className="h-7 w-16 rounded-lg" />
          </div>
          <SkeletonBlock className="order-2 h-9 w-[5.75rem] shrink-0 rounded-xl short:order-5 short:ml-auto" />
          <SkeletonBlock className="order-3 mr-1 size-9 shrink-0 rounded-lg short:order-6" />
          <span className="skeleton order-4 basis-full rounded-xl py-[9px] text-[16px] short:order-3 short:max-w-xl short:min-w-0 short:flex-1 short:basis-0 short:py-[7px]">
            <span className="block h-lh" />
          </span>
          <div className="order-5 flex basis-full gap-1 short:order-2 short:basis-auto">
            {[0, 1].map((n) => (
              <span key={n} className="skeleton rounded-lg px-3 py-1.5 text-sm">
                <span className="block h-lh w-6" />
              </span>
            ))}
          </div>
        </div>
      </header>
      <main className="pb-safe px-safe-0 min-h-0 flex-1">
        <ListBones tab={isTab(tab) ? tab : "sessions"} />
      </main>
    </Skeleton>
  );
}

export function Home() {
  const sessions = useApp((s) => s.sessions);
  const conn = useApp((s) => s.conn);
  const brokerOff = brokerSessionsBlocked(useApp((s) => s.options?.brokerSessions));
  // The list comes back from a screen opened on it as it was left: tab, filter, folder and how much of it was shown.
  const [tab, setTab] = useKept<Tab>("home.tab", "sessions", isTab);
  const [filter, setFilter] = useKept<Filter>("home.filter", "all", isFilter);
  const [folder, setFolder] = useKept<string | null>("home.folder", null, isFolder);
  const [limit, setLimit] = useKept("home.limit", PAGE, isLimit);
  const [q, setQ] = useState(lastSearch.q);
  const [actions, setActions] = useLayerState<string>("home");
  const [folderMenu, setFolderMenu] = useLayerState<string>("homeFolder");
  const tools = useTools(HOME_TOOLS);
  const searching = Boolean(q.trim());
  const { found, busy, failed, retry } = useSearch(q);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refreshSessions();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  // A session or folder changed on this screen keeps its row, with the change, in the view it was changed in.
  const lines = useLines("session:");
  const folderLines = useLines("folder:");
  useEffect(
    () => () => {
      clearLines("session:");
      clearLines("folder:");
    },
    [filter, folder, tab],
  );
  // Temporary sessions belong to no folder: they show in their own group above the list, by the same chips.
  const regular = useMemo(() => (sessions ?? []).filter((s) => !s.temp), [sessions]);
  const temps = useMemo(() => (folder ? [] : (sessions ?? []).filter((s) => s.temp && listed(s, filter, null))), [sessions, folder, filter]);
  const shown = useMemo(
    () => regular.filter((s) => (!folder || groupFolder(s.cwd) === folder) && (listed(s, filter, folder) || lines.has(s.id))),
    [regular, folder, filter, lines],
  );
  const folders = useMemo(() => groupFolders(regular.filter((s) => !hiddenOf(s) || folderLines.has(groupFolder(s.cwd)))), [regular, folderLines]);
  const hiddenFolders = useMemo(() => groupFolders(regular.filter((s) => s.folderHidden || folderLines.has(groupFolder(s.cwd)))), [regular, folderLines]);

  // A chip counts the rows its view lists here.
  const here = folder ? regular.filter((s) => groupFolder(s.cwd) === folder) : (sessions ?? []);
  const waiting = here.filter(needsAnswer).length;
  const unread = here.filter((s) => s.unread && !hiddenOf(s)).length;
  const archived = here.filter((s) => s.archived && !hiddenOf(s)).length;
  const hiddenAll = (sessions ?? []).filter(hiddenOf);
  const hiddenHere = folder ? hiddenAll.filter((s) => groupFolder(s.cwd) === folder) : hiddenAll;
  const target = actions ? sessions?.find((s) => s.id === actions) : undefined;
  const inMenuFolder = folderMenu ? (sessions ?? []).filter((s) => groupFolder(s.cwd) === folderMenu) : [];

  // The archived view closes with its last session, and the hidden view with the last one hidden where it looks, once
  // no row changed in it holds its undo.
  const held = lines.size + folderLines.size;
  useEffect(() => {
    if (sessions && filter === "archived" && !archived && !held) setFilter("all");
  }, [sessions, filter, archived, held]);
  useEffect(() => {
    if (sessions && filter === "hidden" && !hiddenHere.length && !held) setFilter("all");
  }, [sessions, filter, hiddenHere.length, held]);

  // The chosen view's chip is scrolled into sight before the row is drawn, and again when the row changes size (a turned
  // screen): the archived and hidden ones stand at the row's end, past a narrow screen.
  const chipRow = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = chipRow.current;
    if (!row) return;
    const show = () => {
      const chip = row.querySelector("[aria-pressed='true']");
      if (!chip) return;
      const pad = parseFloat(getComputedStyle(row).paddingLeft) || 0;
      const r = row.getBoundingClientRect();
      const c = chip.getBoundingClientRect();
      if (c.right > r.right - pad) row.scrollLeft += c.right - r.right + pad;
      else if (c.left < r.left + pad) row.scrollLeft -= r.left + pad - c.left;
    };
    show();
    const resized = new ResizeObserver(show);
    resized.observe(row);
    return () => resized.disconnect();
  }, [filter, tab, searching, !sessions]);

  const openFolder = (g: FolderGroup) => {
    setFolder(g.cwd);
    if (!g.count && (filter === "all" || filter === "hidden")) setFilter("archived");
    else if ((!g.archived && filter === "archived") || filter === "hidden") setFilter("all");
    setTab("sessions");
  };

  return (
    <div className="flex h-dvh flex-col" style={paneRoom(tools)}>
      <header className="screen-header pt-safe border-b border-line bg-bg">
        <div className={HEAD}>
          <h1 className="order-1 flex-1 pl-1 text-xl font-semibold short:flex-none short:text-lg">
            <button onClick={toTop} title={t("맨 위로")} className="-my-1.5 py-1.5 pr-2 text-left">
              ccrc
              <span className={`ml-2 inline-block size-2 rounded-full align-middle ${conn === "ready" ? "bg-ok" : "bg-warn"}`} title={conn} />
            </button>
          </h1>
          <ToolEntry tools={tools} className="order-2 short:order-4" button="p-2" />
          <button
            onClick={() => nav.open({ name: "new" })}
            title={brokerOff}
            data-broker-off={brokerOff ? "" : undefined}
            className={`order-2 flex shrink-0 items-center gap-1 rounded-xl px-3 py-2 text-sm font-medium short:order-5 short:ml-auto ${brokerOff ? "bg-surface-2 text-muted" : "bg-accent text-white"}`}
          >
            <Icon.plus className="size-4" />
            {t("새 세션")}
          </button>
          <button onClick={() => nav.open({ name: "settings" })} aria-label={t("설정")} className="order-3 mr-1 shrink-0 rounded-lg p-2 text-muted short:order-6">
            <Icon.gear />
          </button>
          <div className="order-4 flex basis-full items-center gap-2 rounded-xl border border-line bg-surface px-3 short:order-3 short:max-w-xl short:min-w-0 short:flex-1 short:basis-0">
            <Icon.search className="size-4 shrink-0 text-muted" />
            <input
              {...NO_AUTOFILL}
              value={q}
              onChange={(e) => setQ(e.target.value.slice(0, QUERY_MAX))}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") setQ("");
              }}
              placeholder={t("세션 제목·대화 내용 검색")}
              aria-label={t("세션 검색")}
              enterKeyHint="search"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent py-2 text-[16px] outline-none short:py-1.5"
            />
            {busy && <Spinner className="size-4 shrink-0 text-muted" />}
            {q && (
              <button onClick={() => setQ("")} aria-label={t("검색 지우기")} className="-mr-1.5 shrink-0 rounded-full p-1.5 text-muted">
                <Icon.x className="size-4" />
              </button>
            )}
          </div>
          <div className={`order-5 flex basis-full gap-1 short:order-2 short:basis-auto ${searching ? "hidden" : ""}`}>
            {(["sessions", "folders"] as const).map((name) => (
              <button
                key={name}
                onClick={() => setTab(name)}
                className={`relative rounded-lg px-3 py-1.5 text-sm after:absolute after:inset-x-0 after:-inset-y-1.5 ${tab === name ? "bg-surface-2 font-semibold" : "text-muted"}`}
              >
                {name === "sessions" ? tc("list tab", "세션") : t("폴더")}
              </button>
            ))}
          </div>
        </div>
      </header>
      <UpdateBanner />

      <ScrollArea
        className="pb-safe px-safe-0"
        onRefresh={() => {
          if (searching) retry();
          return refreshAll();
        }}
      >
        {!sessions && !searching && (
          <Skeleton className="h-full">
            <ListBones tab={tab} />
          </Skeleton>
        )}

        {searching && (
          <>
            {found && found.pending > 0 && <div className="px-4 pt-2.5 text-xs text-muted">{t("대화 기록을 읽는 중… 남은 세션 {n}개", { n: found.pending })}</div>}
            {failed && (
              <div className="flex items-center justify-center gap-3 px-4 py-6 text-sm text-muted" data-search-failed>
                {t("검색하지 못했습니다")}
                <button onClick={retry} className="min-h-11 rounded-lg bg-surface px-4 font-medium text-accent">
                  {t("다시 시도")}
                </button>
              </div>
            )}
            {found?.results.map((r) => <SearchRow key={r.id} r={r} />)}
            {found && !found.results.length && !found.pending && <div className="px-4 py-10 text-center text-sm text-muted">{t("일치하는 세션이 없습니다")}</div>}
            {found && found.total > found.results.length && (
              <div className="px-4 py-4 text-center text-xs text-muted">
                {t("일치한 세션 {total}개 중 {shown}개를 표시합니다. 검색어를 추가해 좁히세요.", { total: found.total, shown: found.results.length })}
              </div>
            )}
          </>
        )}

        {sessions && !searching && tab === "sessions" && (
          <>
            <div ref={chipRow} className={CHIPS}>
              {(
                [
                  ["all", t("전체")],
                  ["running", t("실행 중")],
                  ["waiting", waiting ? t("입력 필요 {n}", { n: waiting }) : t("입력 필요")],
                  ["unread", unread ? t("읽지 않음 {n}", { n: unread }) : t("읽지 않음")],
                  ...(archived || filter === "archived" ? [["archived", archived ? t("보관됨 {n}", { n: archived }) : t("보관됨")]] : []),
                  ...(filter === "hidden" ? [["hidden", hiddenHere.length ? t("숨김 {n}", { n: hiddenHere.length }) : t("숨김")]] : []),
                ] as [Filter, string][]
              ).map(([f, label]) => (
                <button
                  key={f}
                  onClick={() => setFilter(f)}
                  aria-pressed={filter === f}
                  className={`shrink-0 rounded-full border px-3 py-1 text-[13px] ${filter === f ? "border-accent bg-accent-soft" : "border-line text-muted"}`}
                >
                  {label}
                </button>
              ))}
              {folder && (
                <button onClick={() => setFolder(null)} className="flex shrink-0 items-center gap-1 rounded-full border border-accent bg-accent-soft px-3 py-1 text-[13px]">
                  {baseName(folder)}
                  <Icon.x className="size-3.5" />
                </button>
              )}
            </div>
            {filter === "unread" && temps.length + shown.length > 0 && (
              <div className="-mt-2 flex justify-end px-2">
                <button
                  onClick={() => void markAllRead([...temps, ...shown].map((s) => s.id))}
                  disabled={conn !== "ready"}
                  data-read-all
                  className="min-h-11 px-2 text-[13px] font-medium text-accent disabled:opacity-40"
                >
                  {t("모두 읽음")}
                </button>
              </div>
            )}
            {temps.length > 0 && (
              <section data-temp-group>
                <h2 className="flex items-center gap-1.5 px-4 pb-1.5 text-xs font-semibold text-muted sm:px-4">
                  <Icon.shield className="size-3.5 shrink-0" />
                  {t("임시 세션")}
                </h2>
                <div className={TEMP_CARDS}>
                  {temps.map((s) => (
                    <SessionRow key={s.id} s={s} view={filter} line={lines.get(s.id)} onActions={(x) => setActions(x.id)} />
                  ))}
                </div>
              </section>
            )}
            <div className={CARDS}>
              {filter === "hidden" &&
                !folder &&
                hiddenFolders.map((g) => <FolderRow key={g.cwd} g={g} line={folderLines.get(g.cwd)} onOpen={() => setFolder(g.cwd)} onActions={() => setFolderMenu(g.cwd)} />)}
              {shown.slice(0, limit).map((s) => (
                <SessionRow key={s.id} s={s} view={filter} line={lines.get(s.id)} onActions={(x) => setActions(x.id)} />
              ))}
            </div>
            {shown.length === 0 && !temps.length && !(filter === "hidden" && !folder && hiddenFolders.length) && (
              <div className="px-4 py-10 text-center text-sm text-muted">
                {filter === "archived"
                  ? t("보관한 세션이 없습니다")
                  : filter === "unread"
                    ? t("읽지 않은 세션이 없습니다")
                    : filter === "hidden"
                      ? t("숨긴 세션이 없습니다")
                      : t("세션이 없습니다")}
              </div>
            )}
            {shown.length > limit && (
              <button onClick={() => setLimit(limit + PAGE)} className="w-full py-4 text-sm text-muted">
                {t("더 보기 ({n})", { n: shown.length - limit })}
              </button>
            )}
            {filter !== "hidden" && filter !== "waiting" && hiddenHere.length > 0 && (
              <HiddenFoot n={hiddenHere.length} unread={hiddenHere.some((s) => s.unread)} onOpen={() => setFilter("hidden")} />
            )}
          </>
        )}

        {sessions && !searching && tab === "folders" && (
          <>
            <div className={`py-1 sm:pt-3 ${CARDS}`}>
              {folders.map((g) => (
                <FolderRow key={g.cwd} g={g} line={folderLines.get(g.cwd)} onOpen={() => openFolder(g)} onActions={() => setFolderMenu(g.cwd)} />
              ))}
            </div>
            {hiddenAll.length > 0 && (
              <HiddenFoot
                n={hiddenAll.length}
                unread={hiddenAll.some((s) => s.unread)}
                onOpen={() => {
                  setFolder(null);
                  setFilter("hidden");
                  setTab("sessions");
                }}
              />
            )}
          </>
        )}
      </ScrollArea>
      {target && <SessionActions session={target} step="menu" onClose={() => setActions(null)} />}
      {inMenuFolder.length > 0 && (
        <FolderActions folder={folderMenu!} hidden={inMenuFolder.some((s) => s.folderHidden)} muted={inMenuFolder.some((s) => s.folderMuted)} onClose={() => setFolderMenu(null)} />
      )}
      <FileLinks.Provider value={openHomeFile}>
        <ToolFrame tools={tools} />
      </FileLinks.Provider>
    </div>
  );
}
