import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { FilePlaces, FolderListing, ListEntry } from "../../../../broker/src/protocol.ts";
import { ApiError, request } from "../../api.ts";
import { shortDateTime } from "../../i18n/format.ts";
import { k, t, tc } from "../../i18n/index.ts";
import { shortPath, sizeText } from "../../labels.ts";
import { toast } from "../../state.ts";
import { copyText } from "../clipboard.ts";
import { bufferKey, bufferOf, dirty, moveBuffers } from "../editor/store.ts";
import type { Line } from "../frame/changes.ts";
import { ChangeLine, EmptyState, UndoPill, changedMark } from "../frame/Frame.tsx";
import { ToolScroll } from "../frame/ToolFrame.tsx";
import { useStepUp } from "../StepUp.tsx";
import { Icon, Row, Sheet, Skeleton, SkeletonBlock, SkeletonRows, screenRows } from "../ui.tsx";
import { useLongPress } from "../useLongPress.ts";
import { LoadError, dirName, pathHref, retryable, shown } from "./FileView.tsx";
import { VersionsSheet } from "./History.tsx";
import { DeleteFolderSheet, ItemMenu, NameSheet, TrashSheet, failureOf, failureText, manage, type RowChange } from "./Manage.tsx";
import { closeUnder, keepListing, keepScroll, keptListing, movedPath, type Entry, type OpenFile } from "./store.ts";

const ROW_PX = 50;

const at = (folder: string, name: string) => `${folder === "/" ? "" : folder}/${name}`;
export const baseName = (p: string) => p.split("/").filter(Boolean).pop() ?? p;

const errorOf = (e: unknown): string => (!(e instanceof ApiError) ? "offline" : typeof e.body.error === "string" ? e.body.error : "failed");

// What was read before shows under a failure a retry may mend, but not under one that says it no longer holds, nor
// under a passkey not confirmed again, which guards what was read.
const keepsRead = (error: string | undefined): boolean => !error || (retryable(error) && error !== "step_up_required");

// A page's own header line: its name, its path, what it can do, and on a wide window's panel the way back.
export function PageHead({ title, path, back, children }: { title: string; path?: string; back?: () => void; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-1 border-b border-line bg-surface px-safe-2 py-1" data-files-head>
      {back && (
        <button type="button" onClick={back} aria-label={t("뒤로")} className="rounded-lg p-2" data-files-back>
          <Icon.back />
        </button>
      )}
      <div className="min-w-0 flex-1 px-1">
        <div className="truncate text-[15px] font-semibold">{title}</div>
        {path && <div className="truncate font-mono text-[11.5px] text-muted">{path}</div>}
      </div>
      {children}
    </div>
  );
}

export function HeadButton({ label, onClick, children, ...marks }: { label: string; onClick: () => void; children: ReactNode; [mark: `data-${string}`]: string | undefined }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} className="rounded-lg p-2 text-muted" {...marks}>
      {children}
    </button>
  );
}

const GIT_TEXT: Record<NonNullable<ListEntry["git"]>, string> = { M: k("변경됨"), A: k("추가됨"), U: k("git 추적 안 함") };

// A row of a folder, of the same height everywhere the explorer lists: its name, size and time, git's mark, and
// whether .gitignore leaves it out. A change made on it here (line) takes the place of its second line; a row deleted
// (gone) stays, muted, with that line. A long press or a right click opens its actions.
export function EntryRow({
  entry,
  folder,
  onOpen,
  line,
  gone,
  inline,
  onActions,
}: {
  entry: ListEntry;
  folder: string;
  onOpen: (path: string, dir: boolean) => void;
  line?: Line;
  gone?: boolean;
  inline?: boolean;
  onActions?: () => void;
}) {
  const press = useLongPress(() => onActions?.());
  const detail = [
    entry.away ? t("열 수 없는 곳을 가리키는 링크") : entry.dir ? tc("folder entry", "폴더") : sizeText(entry.size),
    entry.mtime ? shortDateTime(new Date(entry.mtime)) : "",
    entry.ignored ? t("git 무시됨") : "",
  ].filter(Boolean);
  return (
    <button
      type="button"
      {...(onActions && !gone ? press : {})}
      onClick={() => (gone ? undefined : entry.away ? toast(entry.slow ? t("폴더가 응답하지 않습니다.") : t("열 수 있는 폴더 밖을 가리키는 링크입니다")) : onOpen(at(folder, entry.name), entry.dir))}
      className={`flex min-h-12 items-center gap-3 px-safe-4 py-1.5 text-left select-none [-webkit-touch-callout:none] ${gone ? "" : "active:bg-surface-2"} ${inline ? "min-w-0 flex-1" : "w-full border-b border-line"} ${entry.ignored || entry.away || gone ? "text-muted" : ""}`}
      data-entry={entry.name}
      data-git={entry.git}
      data-ignored={entry.ignored ? "" : undefined}
      data-away={entry.away ? "" : undefined}
      data-gone={gone ? "" : undefined}
      data-fixed={entry.fixed ? "" : undefined}
    >
      {entry.dir ? <Icon.folder className="size-5 shrink-0 text-muted" /> : <Icon.file className="size-5 shrink-0 text-muted" />}
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-[15px] ${gone ? "line-through decoration-muted/60" : ""}`}>
          {entry.name}
          {entry.link && <span className="text-muted"> ↗</span>}
        </span>
        {line ? <ChangeLine line={{ ...line, undo: undefined }} /> : <span className="block truncate text-xs text-muted">{detail.join(" · ")}</span>}
      </span>
      {entry.git && !gone && (
        <span className={`shrink-0 font-mono text-xs font-semibold ${entry.git === "M" ? "text-warn" : "text-ok"}`} title={t(GIT_TEXT[entry.git])}>
          {entry.git}
        </span>
      )}
      {entry.dir && !entry.away && !gone && <Icon.chevronRight className="size-4 shrink-0 text-muted" />}
    </button>
  );
}

export function RowsOutline() {
  return (
    <Skeleton label={t("목록을 불러오는 중…")}>
      <SkeletonRows
        count={screenRows(ROW_PX)}
        row="flex min-h-12 items-center gap-3 border-b border-line px-safe-4 py-1.5"
        lead={<SkeletonBlock className="size-5 shrink-0 rounded" />}
        trail={<SkeletonBlock className="size-4 shrink-0 rounded" />}
      />
    </Skeleton>
  );
}

// The page's scroll goes back where it was when another page went over it.
export function useKeptScroll(key: string, entry: Entry, ready: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const put = useRef(false);
  useLayoutEffect(() => {
    if (!ready || put.current) return;
    put.current = true;
    if (box.current && entry.scroll) box.current.scrollTop = entry.scroll;
  }, [ready]);
  useLayoutEffect(() => {
    const el = box.current;
    return () => {
      if (el) keepScroll(key, entry.id, el.scrollTop);
    };
  }, []);
  return box;
}

const KIND_TEXT: Record<FilePlaces["folders"][number]["kind"] | FilePlaces["more"][number]["kind"], string> = {
  start: k("시작한 폴더"),
  latest: k("마지막으로 작업한 폴더"),
  added: k("추가 폴더"),
  root: k("새 세션을 여는 폴더"),
  fileRoot: k("파일을 열 수 있는 폴더"),
  home: k("홈 폴더"),
};

const placesKept = new Map<string, FilePlaces>();

function PlaceRow({ path, label, detail, onOpen }: { path: string; label: string; detail?: string; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex min-h-12 w-full items-center gap-3 border-b border-line px-safe-4 py-1.5 text-left active:bg-surface-2" data-place={path}>
      <Icon.folder className="size-5 shrink-0 text-muted" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px]">{baseName(path) || path}</span>
        <span className="block truncate text-xs text-muted">{[label, shortPath(path), detail].filter(Boolean).join(" · ")}</span>
      </span>
      <Icon.chevronRight className="size-4 shrink-0 text-muted" />
    </button>
  );
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="pt-3">
    <h3 className="px-safe-4 pb-1 text-xs font-semibold text-muted">{title}</h3>
    {children}
  </section>
);

// Where the explorer starts: the files opened here (on a phone; a wide window has their tabs), the session's folders
// or, from home, the folders new sessions open in, then the file roots and the home folder.
export function Places(props: {
  placeKey: string;
  api: string;
  entry: Entry;
  open: OpenFile[];
  // The open files with edits not saved.
  unsaved: Set<string>;
  cwd: string;
  home: boolean;
  showOpen: boolean;
  back?: () => void;
  onFolder: (path: string) => void;
  onFile: (path: string) => void;
  onCloseOpen: (path: string) => void;
}) {
  const { placeKey: key, api, entry, open, cwd, home, showOpen } = props;
  const [places, setPlaces] = useState<FilePlaces | undefined>(placesKept.get(key));
  const [error, setError] = useState<string>();
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    setError(undefined);
    request<FilePlaces>("GET", `${api}/files/places`).then(
      (p) => {
        if (!live) return;
        placesKept.set(key, p);
        setPlaces(p);
        setError(undefined);
      },
      (e: unknown) => live && setError(errorOf(e)),
    );
    return () => {
      live = false;
    };
  }, [api, round]);
  const listed = keepsRead(error) ? places : undefined;
  const box = useKeptScroll(key, entry, Boolean(listed));
  const none = listed && !listed.folders.length && !listed.more.length;
  return (
    <>
      <PageHead title={t("파일")} back={props.back} />
      <ToolScroll ref={box} className="pb-safe">
        {showOpen && open.length > 0 && (
          <Group title={t("열어 둔 파일")}>
            <div data-open-files>
              {[...open].reverse().map((f) => (
                <div key={f.path} className="flex min-h-12 items-center border-b border-line px-safe-4" data-open-file={f.path}>
                  <button type="button" onClick={() => props.onFile(f.path)} className="flex min-w-0 flex-1 items-center gap-3 self-stretch py-1.5 text-left">
                    <Icon.file className="size-5 shrink-0 text-muted" />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[15px]">{f.name}</span>
                        {props.unsaved.has(f.path) && <span className="size-2 shrink-0 rounded-full bg-accent" aria-label={t("저장 안 함")} data-unsaved />}
                      </span>
                      <span className="block truncate text-xs text-muted">{shown(f.path, cwd)}</span>
                    </span>
                  </button>
                  <button type="button" onClick={() => props.onCloseOpen(f.path)} aria-label={t("{name} 닫기", { name: f.name })} className="-mr-3 shrink-0 p-3 text-muted">
                    <Icon.x className="size-4" />
                  </button>
                </div>
              ))}
            </div>
          </Group>
        )}
        {!places && !error && <RowsOutline />}
        {error && <LoadError error={error} where={home ? t("홈") : cwd} onRetry={() => setRound((r) => r + 1)} />}
        {listed && listed.folders.length > 0 && (
          <Group title={home ? t("세션 폴더") : t("이 세션의 폴더")}>
            {listed.folders.map((f) => (
              <PlaceRow key={f.path} path={f.path} label={t(KIND_TEXT[f.kind])} onOpen={() => props.onFolder(f.path)} />
            ))}
          </Group>
        )}
        {listed && listed.more.length > 0 && (
          <Group title={t("그 밖의 폴더")}>
            {listed.more.map((f) => (
              <PlaceRow key={f.path} path={f.path} label={t(KIND_TEXT[f.kind])} detail={f.due ? t("패스키 확인 후 열림") : undefined} onOpen={() => props.onFolder(f.path)} />
            ))}
          </Group>
        )}
        {none && (
          <EmptyState icon={<Icon.folder className="size-6" />} title={t("열 수 있는 폴더가 없습니다")} detail={t('설정 > 계정과 보안의 "파일을 열 수 있는 폴더"에 추가하면 여기에 표시됩니다.')} />
        )}
      </ToolScroll>
    </>
  );
}

const NAMES = new Intl.Collator(undefined, { numeric: true });

// A listing with an entry put where the broker would list it, folders first; an entry of that name gives way.
function placed(l: FolderListing, e: ListEntry): FolderListing {
  const rest = l.entries.filter((x) => x.name !== e.name);
  const i = rest.findIndex((x) => Number(x.dir) < Number(e.dir) || (x.dir === e.dir && NAMES.compare(x.name, e.name) > 0));
  const entries = i < 0 ? [...rest, e] : [...rest.slice(0, i), e, ...rest.slice(i)];
  return { ...l, entries, total: l.total + entries.length - l.entries.length };
}

type Naming = { kind: "new" } | { kind: "rename"; entry: ListEntry };

// A folder's entries, a page at a time; what it held when last listed shows at once while it is listed again, and
// below a failure that a retry may mend. Files and folders are made here (New, when the folder takes them), and
// renamed, deleted and their history shown from a row's actions; each change stays on its row with its undo while the
// page shows.
export function Folder(props: {
  placeKey: string;
  api: string;
  entry: Entry;
  path: string;
  cwd: string;
  back?: () => void;
  onFolder: (path: string) => void;
  onFile: (path: string) => void;
  onSearch: (folder: string) => void;
  onNewFile: (path: string, name: string) => void;
}) {
  const { placeKey: key, api, entry, path, cwd } = props;
  const [listing, setListing] = useState<FolderListing | undefined>(keptListing(key, path));
  const [error, setError] = useState<string>();
  const [more, setMore] = useState(false);
  const [round, setRound] = useState(0);
  const [changes, setChanges] = useState<Map<string, RowChange>>(new Map());
  const [actions, setActions] = useState<ListEntry>();
  const [naming, setNaming] = useState<Naming>();
  const [deleting, setDeleting] = useState<ListEntry>();
  const [versions, setVersions] = useState<ListEntry>();
  const [headMenu, setHeadMenu] = useState(false);
  const [trash, setTrash] = useState(false);
  const stepUp = useStepUp();
  const list = (from: number) =>
    stepUp.run(() => request<FolderListing>("GET", `${api}/files/list?${new URLSearchParams({ path, ...(from ? { from: String(from) } : {}) })}`), t("홈 폴더 열기"));
  const run = <T,>(fn: () => Promise<T>) => stepUp.run(fn, t("홈 폴더의 파일 변경"));
  useEffect(() => {
    let live = true;
    list(0).then(
      (l) => {
        if (!live) return;
        if (!l) return setError("step_up_required");
        keepListing(key, path, l);
        setListing(l);
        setError(undefined);
      },
      (e: unknown) => live && setError(errorOf(e)),
    );
    return () => {
      live = false;
    };
  }, [api, path, round]);
  const box = useKeptScroll(key, entry, Boolean(listing));
  const loadMore = () => {
    if (!listing?.next || more) return;
    setMore(true);
    list(listing.next)
      .then((l) => l && setListing({ ...l, entries: [...listing.entries, ...l.entries] }))
      .catch(() => toast(t("더 불러오지 못했습니다")))
      .finally(() => setMore(false));
  };
  const open = (p: string, dir: boolean) => (dir ? props.onFolder(p) : props.onFile(p));

  const change = (name: string, c?: RowChange) =>
    setChanges((m) => {
      const n = new Map(m);
      if (c) n.set(name, c);
      else n.delete(name);
      return n;
    });
  // The listing as the page shows it from now on; deleted rows are kept only on the page, not in what a revisit shows.
  const relist = (fn: (l: FolderListing) => FolderListing, gone?: string) =>
    setListing((l) => {
      if (!l) return l;
      const next = fn(l);
      keepListing(key, path, { ...next, entries: next.entries.filter((e) => e.name !== gone && !changes.get(e.name)?.gone) });
      return next;
    });

  const make = async (name: string, kind: "file" | "folder") => {
    try {
      const r = await run(() => manage.make(api, path, name, kind));
      if (!r) return { error: "step_up_required" };
      setNaming(undefined);
      relist((l) => placed(l, { name: r.name, dir: kind === "folder", size: 0, mtime: Date.now() }));
      if (kind === "file") return void props.onNewFile(r.path, r.name);
      change(r.name, { line: { state: "done", what: t("생성됨"), undo: () => void remove({ name: r.name, dir: true, size: 0, mtime: 0 }) } });
    } catch (e) {
      return failureOf(e);
    }
  };

  const renamed = (from: string, to: string) => {
    relist((l) => ({ ...l, entries: l.entries.map((e) => (e.name === from ? { ...e, name: to } : e)) }));
    movedPath(key, at(path, from), at(path, to), pathHref);
    moveBuffers(key, at(path, from), at(path, to));
  };

  const rename = async (e: ListEntry, name: string) => {
    try {
      const r = await run(() => manage.rename(api, at(path, e.name), name));
      if (!r) return { error: "step_up_required" };
      setNaming(undefined);
      renamed(e.name, r.name);
      change(e.name);
      change(r.name, { line: { state: "done", what: t("이름 변경됨"), undo: () => void renameBack(r.name, e.name) } });
    } catch (err) {
      return failureOf(err);
    }
  };

  const renameBack = async (now: string, was: string) => {
    change(now, { line: { state: "busy", what: t("되돌리는 중") } });
    try {
      const r = await run(() => manage.rename(api, at(path, now), was));
      if (!r) return change(now, { line: { state: "done", what: t("이름 변경됨"), undo: () => void renameBack(now, was) } });
      renamed(now, r.name);
      change(now);
      change(r.name, { line: { state: "done", what: t("되돌림") } });
    } catch (err) {
      change(now, { line: { state: "failed", error: failureText(failureOf(err)) } });
    }
  };

  const remove = async (e: ListEntry) => {
    const p = at(path, e.name);
    setDeleting(undefined);
    change(e.name, { line: { state: "busy", what: t("삭제 중") } });
    try {
      const r = await run(() => manage.remove(api, p));
      if (!r?.id) return change(e.name);
      const id = r.id;
      relist((l) => l, e.name);
      closeUnder(key, p, (f) => dirty(bufferOf(bufferKey(key, f))));
      change(e.name, { gone: true, line: { state: "done", what: t("삭제됨"), undo: () => void putBack(e.name, id) } });
    } catch (err) {
      change(e.name, { line: { state: "failed", error: failureText(failureOf(err)) } });
    }
  };

  const putBack = async (name: string, id: string) => {
    change(name, { gone: true, line: { state: "busy", what: t("복원 중") } });
    try {
      const r = await run(() => manage.restore(api, id));
      if (!r) return change(name, { gone: true, line: { state: "done", what: t("삭제됨"), undo: () => void putBack(name, id) } });
      change(name);
      if (r.name !== name) {
        relist((l) => {
          const e = l.entries.find((x) => x.name === name);
          return e ? placed(l, { ...e, name: r.name }) : l;
        });
        return change(r.name, { line: { state: "done", what: t("이름이 있어 '{name}'(으)로 복원됨", { name: r.name }) } });
      }
      relist((l) => l);
      change(r.name, { line: { state: "done", what: t("복원됨") } });
    } catch (err) {
      change(name, { gone: true, line: { state: "failed", error: failureText(failureOf(err)) } });
    }
  };

  const refresh = () => {
    setChanges(new Map());
    setRound((r) => r + 1);
  };

  return (
    <>
      <PageHead title={baseName(path) || path} path={shown(path, cwd) || path} back={props.back}>
        <HeadButton label={t("이 폴더에서 찾기")} onClick={() => props.onSearch(path)} data-files-search="">
          <Icon.search />
        </HeadButton>
        <HeadButton label={t("새로고침")} onClick={refresh} data-files-refresh="">
          <Icon.refresh />
        </HeadButton>
        {listing?.make && (
          <button
            type="button"
            onClick={() => flushSync(() => setNaming({ kind: "new" }))}
            className="mx-1 flex shrink-0 items-center gap-1 rounded-xl bg-accent px-3 py-2 text-sm font-medium text-white"
            data-files-new
          >
            <Icon.plus className="size-4" />
            {t("새 항목")}
          </button>
        )}
        <HeadButton label={t("폴더 메뉴")} onClick={() => setHeadMenu(true)} data-files-menu="">
          <Icon.dots />
        </HeadButton>
      </PageHead>
      <ToolScroll ref={box} className="pb-safe">
        {!listing && !error && <RowsOutline />}
        {error && (
          <LoadError
            error={error}
            where={shown(path, cwd) || path}
            onRetry={() => {
              setError(undefined);
              refresh();
            }}
          />
        )}
        {listing && keepsRead(error) && (
          <div data-folder-page={path} data-total={listing.total}>
            {listing.entries.map((e) => {
              const c = changes.get(e.name);
              const row = <EntryRow key={e.name} entry={e} folder={path} onOpen={open} line={c?.line} gone={c?.gone} inline={Boolean(c)} onActions={() => setActions(e)} />;
              if (!c) return row;
              return (
                <div key={e.name} className="flex items-center border-b border-line" data-changed-row data-changed={changedMark(c.line)}>
                  {row}
                  {c.line.undo && (c.line.state === "done" || c.line.state === "busy") && (
                    <span className="mr-3 shrink-0">
                      <UndoPill onClick={c.line.undo} busy={c.line.state === "busy"} />
                    </span>
                  )}
                </div>
              );
            })}
            {!listing.entries.length && <EmptyState icon={<Icon.folder className="size-6" />} title={t("빈 폴더입니다")} />}
            {listing.next !== undefined && (
              <button type="button" onClick={loadMore} disabled={more} className="min-h-12 w-full px-safe-4 text-sm font-medium text-accent" data-files-more>
                {more ? t("불러오는 중…") : t("더 보기 ({n}개 남음)", { n: listing.total - listing.entries.length })}
              </button>
            )}
            {listing.capped && <div className="px-safe-4 py-3 text-xs text-muted">{t("항목이 너무 많아 일부만 읽었습니다.")}</div>}
          </div>
        )}
      </ToolScroll>
      {headMenu && (
        <Sheet onClose={() => setHeadMenu(false)}>
          <Row
            label={t("경로 복사")}
            onClick={() => {
              setHeadMenu(false);
              copyText(path, t("경로를 복사했습니다"));
            }}
          />
          <Row
            label={t("휴지통")}
            onClick={() => {
              setHeadMenu(false);
              setTrash(true);
            }}
          />
        </Sheet>
      )}
      {actions && (
        <ItemMenu
          entry={actions}
          path={at(path, actions.name)}
          onRename={() =>
            flushSync(() => {
              setActions(undefined);
              setNaming({ kind: "rename", entry: actions });
            })
          }
          onDelete={() => {
            setActions(undefined);
            if (actions.dir && !actions.link) setDeleting(actions);
            else void remove(actions);
          }}
          onHistory={() => {
            setActions(undefined);
            setVersions(actions);
          }}
          onClose={() => setActions(undefined)}
        />
      )}
      {naming?.kind === "new" && (
        <NameSheet title={t("새로 만들기")} kinds where={t("{folder} 안에 만듭니다", { folder: shortPath(path) })} action={t("만들기")} onSubmit={make} onClose={() => setNaming(undefined)} />
      )}
      {naming?.kind === "rename" && (
        <NameSheet
          title={t("이름 변경")}
          initial={naming.entry.name}
          action={t("변경")}
          onSubmit={(name) => rename(naming.entry, name)}
          onClose={() => setNaming(undefined)}
        />
      )}
      {deleting && <DeleteFolderSheet api={api} path={at(path, deleting.name)} run={run} onDelete={() => void remove(deleting)} onClose={() => setDeleting(undefined)} />}
      {versions && <VersionsSheet api={api} path={at(path, versions.name)} name={versions.name} onRestored={() => setRound((r) => r + 1)} onClose={() => setVersions(undefined)} />}
      {trash && <TrashSheet api={api} run={run} onRestored={(r) => dirName(r.path) === path && refresh()} onClose={() => setTrash(false)} />}
      {stepUp.sheet}
    </>
  );
}
