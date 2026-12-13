import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { FileView as Viewed, SentRef } from "../../../../broker/src/protocol.ts";
import { ApiError, request } from "../../api.ts";
import { k, t } from "../../i18n/index.ts";
import { shortPath, sizeText } from "../../labels.ts";
import { proposeFileRoot } from "../../screens/settings/FileRoots.tsx";
import { useApp } from "../../state.ts";
import { FileImages, FileLinks } from "../fileLinks.ts";
import { ToolScroll } from "../frame/ToolFrame.tsx";
import { Markdown } from "../Markdown.tsx";
import { RESTORE_MS } from "../ScrollArea.tsx";
import { useStepUp } from "../StepUp.tsx";
import { Icon, Row, Sheet, Skeleton, SkeletonBlock, SkeletonDoc, SkeletonLine, SkeletonRows, SkeletonText, Spinner, screenRows } from "../ui.tsx";
import { FolderList } from "../viewer/FolderList.tsx";
import { HtmlFrame, PageOutline, useViewUrl, type FrameMessage, type ViewDoc } from "../viewer/HtmlFrame.tsx";
import { PREVIEW_MAX_BYTES, SENT_ERROR_TEXT, sentUrl } from "../viewer/sent.ts";
import { htmlLines, languageOf, parseTable, slug } from "../viewer/text.ts";
import { Zoomable } from "../Zoomable.tsx";

export interface FileTarget {
  href: string;
  // The folder of the file the link was in, for links inside a file opened in the viewer.
  base?: string;
  // A file Claude sent, read by its call instead of a path; href is then its name.
  sent?: SentRef;
  // The file Claude sent that this link was followed from: its folder opens too.
  within?: SentRef;
}

const withinParam = (r: SentRef): string => [r.call, r.n, ...(r.agent ? [r.agent] : [])].join(".");

// An absolute path as a link the broker reads back as that path, # and % in names included.
export const pathHref = (p: string): string => p.replace(/%/g, "%25").replace(/#/g, "%23");

// A page may ask to open a link only right after a tap in it, where the browser tells.
const tapped = (): boolean => (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive ?? true;

// What a page says it blocked shows only as host names and counts.
const HOST_NAME = /^(?=.{1,253}(:|$))([a-z0-9-]{1,63}\.)*[a-z0-9-]{1,63}(:\d{1,5})?$|^\[[0-9a-f:.]{2,45}\](:\d{1,5})?$/;
const COUNT_MAX = 999;
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), COUNT_MAX) : 0);

// Why a file did not open, and the file (or folder) the broker found the link leads to; outside: refused for lying
// outside every folder the viewer opens, which adding its folder changes.
type Failed = { error: string; path?: string; folder?: boolean; outside?: boolean };
type Loaded = { view: Viewed } | Failed;

const ERROR_TEXT: Record<string, string> = {
  not_found: k("파일을 찾을 수 없습니다."),
  denied: k("작업 폴더 밖이거나 읽기가 허용되지 않은 파일이라 열 수 없습니다."),
  too_large: k("파일이 너무 커서(10MB 초과) 열 수 없습니다."),
  invalid: k("파일 링크가 아닙니다."),
  unknown_session: k("세션을 찾을 수 없습니다."),
  folder_slow: k("세션 폴더가 응답하지 않습니다."),
  path_slow: k("폴더가 응답하지 않습니다."),
  too_deep: k("경로가 너무 깊어(128단계 초과) 열 수 없습니다."),
  offline: k("노트북에 연결되어 있어야 표시됩니다."),
  step_up_required: k("홈 폴더의 파일은 패스키로 다시 확인해야 열립니다."),
};

const FALLBACK_TEXT: Record<string, string> = {
  parent: k("링크 경로에서 앞쪽 ../ 를 제거하고 찾은 파일입니다."),
  suffix: k("링크 경로에 파일이 없어, 끝부분 경로가 같은 파일을 찾아 열었습니다."),
};

function loadErrorText(error: string, sent: boolean): string {
  if (sent && Object.hasOwn(SENT_ERROR_TEXT, error)) return `${t(SENT_ERROR_TEXT[error])}.`;
  return Object.hasOwn(ERROR_TEXT, error) ? t(ERROR_TEXT[error]) : t("파일을 읽지 못했습니다.");
}

// Errors the same request gives again; any other (no connection, no answer, the laptop's own failure, a passkey not
// confirmed) is offered a retry.
const FINAL = new Set(["not_found", "denied", "too_large", "invalid", "not_text", "read_only", "unknown_session", "gone", "not_sent", "too_many", "exists", "cross_device", "too_deep"]);
export const retryable = (error: string): boolean => !FINAL.has(error);

export function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="-mx-1 mt-1 min-h-11 rounded-lg px-1 text-sm font-medium text-accent" data-retry>
      {t("다시 시도")}
    </button>
  );
}

// folder: the folder of a refused file, which the settings can add. onRetry: read it again, offered for a failure a
// retry may mend.
export function LoadError({ error, sent = false, where, folder, onRetry }: { error: string; sent?: boolean; where: string; folder?: string; onRetry?: () => void }) {
  return (
    <div className="selectable m-4 rounded-xl bg-surface-2 px-3 py-3 text-sm" data-load-error={error}>
      <div className="text-danger">{loadErrorText(error, sent)}</div>
      {error === "denied" && !sent && (
        <div className="mt-1 text-xs text-muted">{t("세션 폴더 밖의 폴더는 설정 > 계정과 보안의 \"파일을 열 수 있는 폴더\"에 추가하면 열립니다. 비밀 파일은 열지 않습니다.")}</div>
      )}
      <div className="mt-1 font-mono text-xs break-all text-muted">{where}</div>
      {error === "denied" && !sent && folder && (
        <button onClick={() => proposeFileRoot(folder)} className="-mx-1 mt-1 min-h-11 rounded-lg px-1 text-sm font-medium text-accent" data-propose-root={folder}>
          {t("이 폴더 추가…")}
        </button>
      )}
      {onRetry && retryable(error) && (
        <div>
          <RetryButton onClick={onRetry} />
        </div>
      )}
    </div>
  );
}

// The folder to offer adding for a refused file: the one the broker found it in, or else the link's own when the
// broker named no file and the link is absolute.
function refusedFolder(failed: Failed, href: string): string | undefined {
  if (failed.path) return failed.outside ? (failed.folder ? failed.path : dirName(failed.path)) : undefined;
  let p = href.replace(/^file:\/\//i, "").split(/[?#]/)[0];
  try {
    p = decodeURIComponent(p);
  } catch {}
  return p.startsWith("/") || p.startsWith("~/") ? dirName(p) : undefined;
}

// Scrolls the box to y, and there again as its content grows, until the user takes the box or it is late; gives the
// stop. Pictures still coming in above y move its text, which y shows again only once they are all in, so reaching y
// does not end it (a browser's scroll anchoring would hold the other text in view).
function scrollBack(el: HTMLElement, y: number): () => void {
  const put = () => {
    el.scrollTop = y;
  };
  put();
  const watch = new ResizeObserver(put);
  const timer = window.setTimeout(() => stop(), RESTORE_MS);
  const stop = () => {
    watch.disconnect();
    clearTimeout(timer);
    for (const type of TAKES) el.removeEventListener(type, stop);
  };
  for (const c of el.children) watch.observe(c);
  for (const type of TAKES) el.addEventListener(type, stop, { passive: true });
  return stop;
}
const TAKES = ["pointerdown", "touchstart", "wheel", "keydown"];

export function dirName(p: string): string {
  const i = p.lastIndexOf("/");
  return i > 0 ? p.slice(0, i) : "/";
}

// A Markdown image source as an absolute path from the file's folder; a web or data URL is not a file.
function imagePath(src: string, dir: string): string | undefined {
  let p = src;
  if (/^file:/i.test(p)) {
    try {
      const u = new URL(p);
      if (u.host && u.host !== "localhost") return undefined;
      p = u.pathname;
    } catch {
      return undefined;
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(p) || p.startsWith("//")) return undefined;
  else p = p.split(/[?#]/)[0];
  try {
    p = decodeURIComponent(p);
  } catch {}
  if (!p || p.includes("\0")) return undefined;
  const out: string[] = [];
  for (const s of [...(p.startsWith("/") ? [] : dir.split("/")), ...p.split("/")]) {
    if (s === "..") out.pop();
    else if (s && s !== ".") out.push(s);
  }
  return `/${out.join("/")}`;
}

interface Ticket {
  url: string;
  until: number;
}

// A cookie-free URL for the file, for pages the app opens outside itself (PDF, downloads): the
// home-screen app does not share its login with the browser it opens them in. Renewed before it expires.
// `file`: the ticket request's body, which names the file by its path or, for a file Claude sent, by its call.
function useTicket(api: string, file: { path: string; within?: SentRef } | { sent: SentRef } | undefined): [Ticket | undefined, () => void] {
  const [ticket, setTicket] = useState<Ticket>();
  const renew = useRef<() => void>(() => {});
  const key = file ? JSON.stringify(file) : "";
  useEffect(() => {
    setTicket(undefined);
    if (!key) return;
    let live = true;
    let timer: number | undefined;
    const mint = () => {
      window.clearTimeout(timer);
      if (!live) return;
      request<{ url: string; expiresInMs: number }>("POST", `${api}/file/ticket`, JSON.parse(key))
        .then((t) => {
          if (!live) return;
          setTicket({ url: t.url, until: Date.now() + t.expiresInMs });
          timer = window.setTimeout(mint, Math.max(5000, t.expiresInMs - 20_000));
        })
        .catch(() => {
          if (!live) return;
          setTicket(undefined);
          timer = window.setTimeout(mint, 15_000);
        });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") mint();
    };
    renew.current = mint;
    mint();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [api, key]);
  return [ticket, () => renew.current()];
}

export function shown(p: string, cwd: string): string {
  return cwd && p.startsWith(`${cwd}/`) ? p.slice(cwd.length + 1) : shortPath(p);
}

type Shape = "text" | "doc" | "page" | "picture" | "folder" | "pdf";

const PICTURE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "heic", "svg"]);
const TOGGLED_EXT = new Set(["md", "markdown", "mdx", "json", "csv", "tsv", "html", "htm"]);
const LINE_SUFFIX = /:\d+(?::\d+)?(?:-\d+)?$/;
const CODE_LINE_PX = 19;
const FOLDER_ROW_PX = 60;

// What a link will show, told from its name as the broker tells kinds (a link to a line opens the source), and whether
// the header will have the view's toggles: the viewer holds that shape until the file comes.
function outlineOf(href: string): { shape: Shape; toggles: boolean } {
  const at = href.search(/[?#]/);
  const name = at < 0 ? href : href.slice(0, at);
  if (name.endsWith("/")) return { shape: "folder", toggles: false };
  const lined = /#L?\d/i.test(href) || LINE_SUFFIX.test(name);
  const base = (name.replace(LINE_SUFFIX, "").split("/").pop() ?? "").toLowerCase();
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot + 1) : "";
  const toggles = TOGGLED_EXT.has(ext);
  if (PICTURE_EXT.has(ext)) return { shape: "picture", toggles };
  if (ext === "pdf") return { shape: "pdf", toggles };
  if (!lined && (ext === "md" || ext === "markdown" || ext === "mdx")) return { shape: "doc", toggles };
  if (!lined && (ext === "html" || ext === "htm")) return { shape: "page", toggles };
  return { shape: "text", toggles };
}

// The path the header will show under the name, as the link reads before the broker resolves it; none for a file
// Claude sent, which is known by its call.
function linkPath(target: FileTarget, cwd: string): string | undefined {
  if (target.sent) return undefined;
  const p = target.href.split("#")[0].replace(LINE_SUFFIX, "");
  if (p === "~" || p.startsWith("~/")) return p;
  if (!p.startsWith("/") && !/^file:/i.test(p) && !(target.base ?? cwd)) return undefined;
  const abs = imagePath(p, target.base ?? cwd);
  return abs && shown(abs, cwd);
}

function PictureOutline() {
  return (
    <Skeleton label={t("파일을 불러오는 중…")} className="pb-safe pointer-events-none absolute inset-0 flex items-center justify-center px-safe-3 pt-3">
      <SkeletonBlock className="size-full rounded-lg" />
    </Skeleton>
  );
}

// The file's place in outline, in the box and padding of what will be drawn there.
function FileOutline({ shape }: { shape: Shape }) {
  if (shape === "picture") return <PictureOutline />;
  if (shape === "page") return <PageOutline className="min-h-0 flex-1" />;
  if (shape === "pdf") {
    return (
      <Skeleton label={t("파일을 불러오는 중…")} className="flex flex-col items-center gap-3 px-4 py-10">
        <SkeletonBlock className="size-10 rounded-lg" />
        <SkeletonLine className="w-32 text-sm" />
        <SkeletonBlock className="h-11 w-[4.5rem] rounded-xl" />
      </Skeleton>
    );
  }
  return (
    <Skeleton label={t("파일을 불러오는 중…")} className="h-full overflow-hidden">
      {shape === "doc" ? (
        <div className="mx-auto max-w-3xl px-4 py-3">
          <SkeletonDoc />
        </div>
      ) : shape === "folder" ? (
        <SkeletonRows
          count={screenRows(FOLDER_ROW_PX)}
          row="flex items-center gap-3 border-b border-line px-safe-4 py-2.5"
          lead={<SkeletonBlock className="size-5 shrink-0 rounded" />}
          trail={<SkeletonBlock className="size-4 shrink-0 rounded" />}
        />
      ) : (
        <div className="py-2 pr-4 pl-[calc(2ch+1.25rem)] font-mono text-[12.5px] leading-[1.55]">
          <SkeletonText lines={screenRows(CODE_LINE_PX)} className="font-mono text-[12.5px] leading-[1.55]" ragged />
        </div>
      )}
    </Skeleton>
  );
}

function MetaOutline({ toggles }: { toggles: boolean }) {
  return (
    <Skeleton label="" className="flex items-center gap-x-3 px-safe-3 pb-2 text-xs short:pb-1.5">
      <SkeletonLine className="w-12 text-xs" />
      {toggles && <SkeletonBlock className="h-[26px] w-[5.5rem] rounded-lg" />}
      <SkeletonLine className="ml-auto w-12 text-xs" />
    </Skeleton>
  );
}

// A picture holds its place in outline until it has loaded (or could not).
function Picture({ url, name, onClose, dim }: { url: string; name: string; onClose: () => void; dim?: readonly RefObject<HTMLElement | null>[] }) {
  const [ready, setReady] = useState(false);
  const done = () => setReady(true);
  return (
    <>
      <Zoomable
        className="absolute inset-0"
        pad="pb-safe px-safe-3 pt-3"
        onClose={onClose}
        dim={dim}
        render={() => (
          <img
            src={url}
            alt={name}
            draggable={false}
            onLoad={done}
            onError={done}
            className="max-h-full max-w-full rounded-lg bg-surface-2 object-contain [-webkit-touch-callout:default]"
          />
        )}
      />
      {!ready && <PictureOutline />}
    </>
  );
}

function CodeLines({ text, lang, line, endLine }: { text: string; lang?: string; line?: number; endLine?: number }) {
  const lines = useMemo(() => htmlLines(text, lang), [text, lang]);
  const last = endLine ?? line;
  const width = String(lines.length).length;
  return (
    <pre className="selectable min-w-max py-2 font-mono text-[12.5px] leading-[1.55]">
      {lines.map((html, i) => {
        const n = i + 1;
        const marked = line !== undefined && last !== undefined && n >= line && n <= last;
        return (
          <div key={n} data-line={n} className={`flex ${marked ? "bg-accent-soft" : ""}`}>
            <span
              className={`sticky left-0 shrink-0 pr-3 pl-2 text-right text-muted select-none ${marked ? "bg-accent-soft" : "bg-bg"}`}
              style={{ width: `calc(${width}ch + 1.25rem)` }}
            >
              {n}
            </span>
            <code className="pr-4 whitespace-pre" dangerouslySetInnerHTML={{ __html: html || " " }} />
          </div>
        );
      })}
    </pre>
  );
}

function Table({ text, sep }: { text: string; sep: string }) {
  const { rows, more } = useMemo(() => parseTable(text, sep), [text, sep]);
  const [head, ...body] = rows;
  return (
    <div className="selectable p-3">
      <table className="border-collapse text-[13px]">
        {head && (
          <thead>
            <tr>
              {head.map((c, i) => (
                <th key={i} className="border border-line bg-surface-2 px-2 py-1 text-left font-semibold whitespace-nowrap">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {body.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className="border border-line px-2 py-1 align-top whitespace-pre-wrap">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {more && <div className="mt-2 text-xs text-muted">{t("처음 1000행만 표로 표시됩니다. 나머지는 원문에서 보세요.")}</div>}
    </div>
  );
}

function prettyJson(text: string): string | undefined {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return undefined;
  }
}

interface BodyProps {
  view: Viewed;
  raw: boolean;
  // A file Claude sent that is too large to preview here.
  big?: boolean;
  url: string;
  // Where "열기" points: a ticket URL when there is one.
  openUrl: string;
  onOpen: (e: React.MouseEvent) => void;
  onLink: (href: string) => void;
  image: (src: string) => string;
  // A picture dragged down at 1x closes the file, and what dim holds fades as it goes.
  onDrop: () => void;
  dim?: readonly RefObject<HTMLElement | null>[];
  // An HTML page's view URL, or why there is none, whether it is the page shown before loading anew, where it was left
  // scrolled, the lines on what it blocked, and what its frame says.
  page: { url?: string; error?: string; again: boolean; at?: number };
  notes?: ReactNode;
  onFrame: (m: FrameMessage) => void;
  cwd: string;
}

function Body({ view, raw, big, url, openUrl, onOpen, onLink, image, onDrop, dim, page, notes, onFrame, cwd }: BodyProps) {
  const text = view.text ?? "";
  if (view.kind === "folder") return <FolderList view={view} onOpen={(p) => onLink(pathHref(p))} />;
  if (view.kind === "html" && !raw) {
    if (page.error) return <LoadError error={page.error} where={shown(view.path, cwd)} />;
    if (page.url) return <HtmlFrame key={page.url} url={page.url} title={view.name} again={page.again} notes={notes} at={page.at} onMessage={onFrame} />;
    if (!page.again) return <PageOutline className="min-h-0 flex-1" />;
    return (
      <div className="flex justify-center py-10 text-muted">
        <Spinner className="size-6" />
      </div>
    );
  }
  if (big) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-muted" data-sent-big>
        <Icon.file className="size-10" />
        <div>{t("파일이 커서(10MB 초과) 미리 보지 않습니다 · {size}", { size: sizeText(view.size) })}</div>
        <div>{t("위의 내려받기로 받으세요.")}</div>
      </div>
    );
  }
  if (view.kind === "image") return <Picture key={url} url={url} name={view.name} onClose={onDrop} dim={dim} />;
  if (view.kind === "pdf") {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
        <Icon.file className="size-10 text-muted" />
        <div className="text-sm text-muted">{t("PDF 문서 · {size}", { size: sizeText(view.size) })}</div>
        <a href={openUrl} onClick={onOpen} target="_blank" rel="noopener" className="rounded-xl bg-accent px-5 py-2.5 font-medium text-white">
          {t("열기")}
        </a>
      </div>
    );
  }
  if (view.kind === "binary") {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-muted">
        <Icon.file className="size-10" />
        <div>{t("미리 볼 수 없는 파일입니다 · {size}", { size: sizeText(view.size) })}</div>
        <div>{t("위의 내려받기로 받으세요.")}</div>
      </div>
    );
  }
  if (view.kind === "markdown" && !raw) {
    return (
      <FileLinks.Provider value={onLink}>
        <FileImages.Provider value={image}>
          <div className="mx-auto max-w-3xl px-4 py-3">
            <Markdown text={text} className="text-[15px]" />
          </div>
        </FileImages.Provider>
      </FileLinks.Provider>
    );
  }
  if ((view.kind === "csv" || view.kind === "tsv") && !raw) return <Table text={text} sep={view.kind === "csv" ? "," : "\t"} />;
  if (view.kind === "json" && !raw) {
    const pretty = prettyJson(text);
    if (pretty !== undefined) return <CodeLines text={pretty} lang="json" />;
  }
  return <CodeLines text={text} lang={view.kind === "markdown" ? "markdown" : languageOf(view.name)} line={view.line} endLine={view.endLine} />;
}

export interface MenuItem {
  label: string;
  run: () => void;
}

export interface FileViewProps {
  // Where the place's file routes are: /api/sessions/<id>, or /api/home.
  api: string;
  // The session a file Claude sent belongs to.
  sessionId?: string;
  cwd: string;
  target: FileTarget;
  // Opened from a link in the file before it: the header's back shows that file again.
  linked: boolean;
  onBack: () => void;
  onClose: () => void;
  // A picture dragged down at 1x.
  onDrop: () => void;
  onLink: (target: FileTarget) => void;
  // A link that led to a folder; without it the folder is listed here.
  onFolder?: (path: string) => void;
  // The file that came, by its path.
  onShown?: (path: string, name: string) => void;
  onError?: (code: string) => void;
  // Choices of the header's ⋯ for the file shown; without it there is no ⋯.
  menu?: (view: Viewed) => MenuItem[];
  // The header's [Edit] for a file the place edits, and the way back to edits of it not saved (unsaved).
  onEdit?: (view: Viewed) => void;
  unsaved?: boolean;
  // Over everything, as a dialog of its own, not inside the files tab.
  dialog?: boolean;
  // Where the file was scrolled when it was left for another, and where it is scrolled as it is left (none: no place to
  // come back to).
  scrollTo?: number;
  onKeepScroll?: (y: number | undefined) => void;
}

// A file, as a link names it: read with the place's rule, drawn by its kind, with a header that names it and what it can
// do. Links inside a Markdown file or a page open through onLink.
export function FileView({
  api,
  sessionId,
  cwd,
  target,
  linked,
  onBack,
  onClose,
  onDrop,
  onLink: follow,
  onFolder,
  onShown,
  onError,
  menu,
  onEdit,
  unsaved,
  dialog,
  scrollTo,
  onKeepScroll,
}: FileViewProps) {
  const [loaded, setLoaded] = useState<Loaded | undefined>();
  const [raw, setRaw] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLElement>(null);
  const stepUp = useStepUp();

  const [external, setExternal] = useState(false);
  const [blocked, setBlocked] = useState<{ n: number; hosts: string[]; out: number }>();
  // The page the frame shows when the page moved there itself, and why the frame got no page.
  const [moved, setMoved] = useState<string>();
  const [frameError, setFrameError] = useState<string>();
  // A file refused for its folder is read again once the folders the viewer opens change.
  const roots = useApp((s) => s.options?.fileRoots);
  const [round, setRound] = useState(0);
  const denied = loaded && "error" in loaded && loaded.error === "denied";
  useEffect(() => {
    if (denied) setRound((r) => r + 1);
  }, [roots]);

  useEffect(() => {
    let live = true;
    setLoaded(undefined);
    setRaw(false);
    setExternal(false);
    setBlocked(undefined);
    const q = new URLSearchParams({ href: target.href, ...(target.base ? { base: target.base } : {}), ...(target.within ? { within: withinParam(target.within) } : {}) });
    const url = target.sent && sessionId ? sentUrl(sessionId, target.sent) : `${api}/file?${q}`;
    stepUp
      .run(() => request<Viewed>("GET", url), t("홈 폴더의 파일 열기"))
      .then((view) => {
        if (!live) return;
        if (!view) return setLoaded({ error: "step_up_required" });
        if (view.kind === "folder" && onFolder) return onFolder(view.path);
        setLoaded({ view });
        // Line numbers belong to the source, so a link to a line opens it.
        setRaw(view.line !== undefined);
        if (view.kind !== "folder") onShown?.(view.path, view.name);
      })
      .catch((e: unknown) => {
        if (!live) return;
        const body = e instanceof ApiError ? e.body : {};
        const error = !(e instanceof ApiError) ? "offline" : typeof body.error === "string" ? body.error : "failed";
        setLoaded({ error, path: typeof body.path === "string" ? body.path : undefined, folder: body.folder === true, outside: body.outside === true });
        if (target.sent) onError?.(error);
      });
    return () => {
      live = false;
    };
  }, [api, sessionId, target, round]);

  const view = loaded && "view" in loaded ? loaded.view : undefined;

  // The first content of a file come back to goes where it was left, a page by its frame, which tells where it is
  // scrolled, but for a picture; any other shows its start, or the line or heading its link names. A place is kept only
  // in the view the file opens in (its source for a link to a line), and read when the content comes, not when the view
  // is made.
  const placed = useRef(false);
  const keep = useRef(onKeepScroll);
  keep.current = onKeepScroll;
  const frameY = useRef<number | undefined>(undefined);
  const left = useRef<() => number | undefined>(undefined);
  left.current = () => (view && raw === (view.line !== undefined) ? (view.kind === "html" && !raw ? frameY.current : scroller.current?.scrollTop) : undefined);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !view) return;
    const y = placed.current ? undefined : scrollTo;
    placed.current = true;
    if (y !== undefined && view.kind !== "image" && !(view.kind === "html" && !raw)) return scrollBack(el, y);
    el.scrollTop = 0;
    if (view.line && (view.kind === "text" || raw)) {
      el.querySelector(`[data-line="${view.line}"]`)?.scrollIntoView({ block: "center" });
    } else if (view.heading && view.kind === "markdown" && !raw) scrollToHeading(view.heading);
  }, [view, raw]);
  useLayoutEffect(() => () => keep.current?.(left.current?.()), []);

  const scrollToHeading = (id: string) => {
    const want = slug(id);
    const found = [...(scroller.current?.querySelectorAll("h1, h2, h3, h4, h5, h6") ?? [])].find((h) => slug(h.textContent ?? "") === want);
    found?.scrollIntoView({ block: "start" });
  };

  // A link from a file Claude sent, or from one opened from it, reads in that file's folder too.
  const within = target.sent ?? target.within;
  const onLink = (href: string) => {
    if (href.startsWith("#")) return scrollToHeading(decodeURIComponent(href.slice(1)));
    if (view) follow({ href, base: view.kind === "folder" ? view.path : dirName(view.path), ...(within ? { within } : {}) });
  };

  // A page's links open over it, the web's in a new window; what it could not load shows under the header, the header
  // names the page in its folder it moved to by itself, and where it says it is scrolled is kept only as a number of
  // pixels.
  const onFrame = (m: FrameMessage) => {
    if (m.ccrc === "scroll") {
      if (typeof m.y === "number" && Number.isFinite(m.y) && m.y >= 0) frameY.current = m.y;
      return;
    }
    if (m.ccrc === "blocked") {
      const hosts = Array.isArray(m.hosts) ? m.hosts.slice(0, 5).filter((h): h is string => typeof h === "string" && HOST_NAME.test(h)).slice(0, 3) : [];
      if (count(m.n) || count(m.out)) setBlocked({ n: count(m.n), hosts, out: count(m.out) });
      return;
    }
    if (m.ccrc === "page") {
      const p = typeof m.path === "string" && m.path.startsWith("/") && m.path.length <= 4096 ? (m.path.endsWith("/") ? `${m.path}index.html` : m.path) : undefined;
      const folder = view ? dirName(view.path).replace(/\/?$/, "/") : "";
      setMoved(p && view && p !== view.path && p.startsWith(folder) && !/\/\.\.?(\/|$)/.test(p) ? p : undefined);
      return;
    }
    if (m.ccrc === "error") {
      const code = typeof m.code === "string" ? m.code : "failed";
      // A view that ran out while the page was away is asked for again, once.
      if (code === "unauthorized" && !renewed.current) {
        renewed.current = true;
        viewed.again();
      } else setFrameError(code);
      return;
    }
    if (!tapped()) return;
    if (typeof m.web === "string" && /^(https?|mailto|tel):/i.test(m.web)) window.open(m.web, "_blank", "noopener");
    else if (typeof m.path === "string" && m.path.startsWith("/") && m.path.length <= 4096 && !m.path.includes("\0")) {
      onLink(pathHref(m.path) + (typeof m.hash === "string" && m.hash.startsWith("#") ? m.hash : ""));
    }
  };

  const rawUrl = (p: string) => `${api}/file/raw?path=${encodeURIComponent(p)}${within ? `&within=${withinParam(within)}` : ""}`;
  const sent = sessionId ? target.sent : undefined;
  const url = view ? (sent && sessionId ? sentUrl(sessionId, sent, true) : rawUrl(view.path)) : "";
  const [ticket, renewTicket] = useTicket(api, view && view.kind !== "folder" ? (sent ? { sent } : { path: view.path, ...(target.within ? { within: target.within } : {}) }) : undefined);
  const tooLarge = view?.kind === "html" && view.size > PREVIEW_MAX_BYTES;
  const doc: ViewDoc | undefined =
    view?.kind === "html" && !tooLarge ? { ...(sent ? { sent } : { path: view.path, ...(target.within ? { within: target.within } : {}) }), ...(external ? { external: true } : {}) } : undefined;
  const viewed = useViewUrl(api, doc);
  const renewed = useRef(false);
  useEffect(() => {
    setMoved(undefined);
    setFrameError(undefined);
  }, [viewed.url]);
  useEffect(() => {
    renewed.current = false;
  }, [target]);
  const page = {
    error: tooLarge ? "too_large" : (viewed.error ?? frameError),
    url: viewed.url && (view?.heading ? `${viewed.url}#${encodeURIComponent(view.heading)}` : viewed.url),
    again: external || renewed.current,
    at: frameY.current ?? (view?.line === undefined ? scrollTo : undefined),
  };
  const big = Boolean(sent) && view !== undefined && (view.kind === "image" || view.kind === "pdf") && view.size > PREVIEW_MAX_BYTES;
  const outside = ticket?.url ?? url;
  // Without a live ticket (not yet issued, or run out while the app slept) a tap gets one; the next tap opens it.
  const onOutside = (e: React.MouseEvent) => {
    if (ticket && Date.now() < ticket.until - 3000) return;
    e.preventDefault();
    renewTicket();
  };
  const image = (src: string) => {
    const p = view && imagePath(src, dirName(view.path));
    return p ? rawUrl(p) : src;
  };
  const toggles = view && view.text !== undefined && (view.kind === "markdown" || view.kind === "json" || view.kind === "csv" || view.kind === "tsv" || view.kind === "html");
  const picture = view?.kind === "image" && !big;
  const framed = view?.kind === "html" && !raw;
  const outline = loaded ? undefined : outlineOf(target.href);
  const guessed = loaded ? undefined : linkPath(target, cwd);
  const showing = framed && moved ? moved : view?.path;
  const title = (framed && moved ? moved.split("/").pop() : view?.name) ?? target.href.split(/[?#]/)[0].split("/").pop() ?? target.href;
  const items = view && menu ? menu(view) : [];
  const notes = blocked && (
    <>
      {blocked.n > 0 && !external && (
        <div className="flex items-start gap-3 border-b border-line bg-surface-2 px-safe-3 py-1.5 text-xs" data-blocked>
          <span className="min-w-0 flex-1 text-muted short:truncate">
            <span className="text-fg">{t("외부 자료 {n}개를 차단했습니다", { n: blocked.n })}</span>
            {blocked.hosts.length > 0 && ` · ${blocked.hosts.join(", ")}`}
            <span className="block short:hidden">{t("불러오면 그 사이트의 스크립트도 이 페이지처럼 페이지 폴더의 파일을 읽습니다.")}</span>
          </span>
          <button onClick={() => setExternal(true)} className="shrink-0 py-0.5 font-medium text-accent">
            {t("불러오기")}
          </button>
        </div>
      )}
      {blocked.out > 0 && (
        <div className="truncate border-b border-line bg-surface-2 px-safe-3 py-1.5 text-xs text-muted" data-outside>
          {t("페이지 폴더 밖의 자료 {n}개는 읽지 않았습니다", { n: blocked.out })}
        </div>
      )}
    </>
  );
  const fixed = picture || outline?.shape === "picture" ? "relative min-h-0 flex-1" : framed || outline?.shape === "page" ? "flex min-h-0 flex-1 flex-col" : undefined;
  const content = (
    <>
      {outline && <FileOutline shape={outline.shape} />}
      {loaded && "error" in loaded && (
        <LoadError
          error={loaded.error}
          sent={Boolean(target.sent)}
          where={loaded.path ? shown(loaded.path, cwd) : target.href}
          folder={refusedFolder(loaded, target.href)}
          onRetry={() => setRound((r) => r + 1)}
        />
      )}
      {view && (
        <Body
          view={view}
          raw={raw}
          big={big}
          url={url}
          openUrl={outside}
          onOpen={onOutside}
          onLink={onLink}
          image={image}
          onDrop={onDrop}
          dim={linked ? undefined : [backdrop, header]}
          page={page}
          notes={notes}
          onFrame={onFrame}
          cwd={cwd}
        />
      )}
    </>
  );

  const parts = (
    <>
      <div ref={backdrop} className="absolute inset-0 -z-10 bg-bg" aria-hidden />
      <header ref={header} className={`border-b border-line bg-surface ${dialog ? "screen-header pt-safe" : ""}`}>
        <div className={`flex items-center gap-1 px-safe-2 ${dialog ? "py-2 short:py-0.5" : "py-1"}`}>
          {linked ? (
            <button onClick={onBack} aria-label={t("이전 파일")} className="rounded-lg p-2">
              <Icon.back />
            </button>
          ) : null}
          <div className="min-w-0 flex-1 px-1">
            <div className="truncate text-[15px] font-semibold">{title}</div>
            {view && showing && (
              <div className="line-clamp-2 font-mono text-[11.5px] break-all text-muted" title={showing}>
                {shown(showing, cwd)}
              </div>
            )}
            {outline &&
              (guessed ? (
                <div className="line-clamp-2 font-mono text-[11.5px] break-all text-muted">{guessed}</div>
              ) : (
                <Skeleton label="">
                  <SkeletonLine className="font-mono text-[11.5px]" width="60%" />
                </Skeleton>
              ))}
          </div>
          {view?.edit && onEdit && (
            <button onClick={() => onEdit(view)} className="rounded-lg px-3 py-2 text-[15px] font-semibold text-accent" data-file-edit>
              {t("편집")}
            </button>
          )}
          {items.length > 0 && (
            <button onClick={() => setMenuOpen(true)} aria-label={t("파일 메뉴")} className="rounded-lg p-2" data-file-menu>
              <Icon.dots />
            </button>
          )}
          <button onClick={onClose} aria-label={t("닫기")} className="rounded-lg p-2">
            <Icon.x />
          </button>
        </div>
        {view && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-safe-3 pb-2 text-xs text-muted short:pb-1.5">
            <span>
              {view.kind !== "folder" ? sizeText(view.size) : view.more ? t("항목 {n}개+", { n: view.entries?.length ?? 0 }) : t("항목 {n}개", { n: view.entries?.length ?? 0 })}
            </span>
            {toggles && (
              <span className="flex overflow-hidden rounded-lg border border-line">
                <button onClick={() => setRaw(false)} className={`px-2.5 py-1 ${!raw ? "bg-accent-soft text-fg" : ""}`}>
                  {view.kind === "markdown" || view.kind === "html" ? t("보기") : view.kind === "json" ? t("정리") : t("표")}
                </button>
                <button onClick={() => setRaw(true)} className={`px-2.5 py-1 ${raw ? "bg-accent-soft text-fg" : ""}`}>
                  {t("원문")}
                </button>
              </span>
            )}
            {view.kind === "html" && viewed.url && (
              <a href={viewed.url} target="_blank" rel="noopener" className="ml-auto font-medium text-accent" data-open-browser>
                {t("브라우저로 열기")} ↗
              </a>
            )}
            {view.kind !== "folder" && (
              <a
                href={ticket ? `${ticket.url}?download=1` : sent && sessionId ? sentUrl(sessionId, sent, true, true) : `${url}&download=1`}
                onClick={onOutside}
                download={view.name}
                className={`font-medium text-accent ${view.kind === "html" && viewed.url ? "" : "ml-auto"}`}
              >
                {t("내려받기")}
              </a>
            )}
          </div>
        )}
        {outline && <MetaOutline toggles={outline.toggles} />}
        {view?.fallback && <div className="border-t border-line bg-surface-2 px-safe-3 py-1.5 text-xs text-warn">{t(FALLBACK_TEXT[view.fallback])}</div>}
        {view?.sent?.changed && (
          <div className="border-t border-line bg-surface-2 px-safe-3 py-1.5 text-xs text-warn" data-sent-changed>
            {t("보낸 후 변경된 파일입니다. 현재 내용이 표시됩니다.")}
          </div>
        )}
        {view?.truncated && !framed && (
          <div className="border-t border-line bg-surface-2 px-safe-3 py-1.5 text-xs text-warn">{t("파일이 커서 앞 1MB만 표시됩니다. 전체는 내려받아 확인하세요.")}</div>
        )}
        {view && unsaved && onEdit && (
          <div className="flex items-center gap-3 border-t border-line bg-surface-2 px-safe-3 py-1.5 text-xs" data-file-unsaved>
            <span className="min-w-0 flex-1 text-warn">{t("저장하지 않은 편집이 있습니다. 아래는 노트북의 파일입니다.")}</span>
            <button onClick={() => onEdit(view)} className="shrink-0 py-0.5 font-medium text-accent">
              {t("계속 편집")}
            </button>
          </div>
        )}
      </header>
      {fixed ? (
        <div ref={scroller} className={fixed}>
          {content}
        </div>
      ) : dialog ? (
        <div ref={scroller} className="pb-safe flex-1 overflow-auto overscroll-contain px-safe-0">
          {content}
        </div>
      ) : (
        <ToolScroll ref={scroller} className="pb-safe overflow-x-auto px-safe-0">
          {content}
        </ToolScroll>
      )}
      {menuOpen && (
        <Sheet onClose={() => setMenuOpen(false)}>
          {items.map((m) => (
            <Row
              key={m.label}
              label={m.label}
              onClick={() => {
                setMenuOpen(false);
                m.run();
              }}
            />
          ))}
        </Sheet>
      )}
      {stepUp.sheet}
    </>
  );

  return dialog ? (
    <div className="fixed inset-0 z-50 flex flex-col" role="dialog" aria-label={t("파일 보기")}>
      {parts}
    </div>
  ) : (
    <section className="relative isolate flex min-h-0 flex-1 flex-col" aria-label={t("파일 보기")} data-files-view>
      {parts}
    </section>
  );
}
