import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { FilePlaces, FolderListing, ListEntry } from "../../../../broker/src/protocol.ts";
import { ApiError, request } from "../../api.ts";
import { shortDateTime } from "../../i18n/format.ts";
import { k, t, tc } from "../../i18n/index.ts";
import { shortPath, sizeText } from "../../labels.ts";
import { toast } from "../../state.ts";
import { copyText } from "../clipboard.ts";
import { EmptyState } from "../frame/Frame.tsx";
import { ToolScroll } from "../frame/ToolFrame.tsx";
import { useStepUp } from "../StepUp.tsx";
import { Icon, Skeleton, SkeletonBlock, SkeletonRows, screenRows } from "../ui.tsx";
import { LoadError, shown } from "./FileView.tsx";
import { keepListing, keepScroll, keptListing, type Entry, type OpenFile } from "./store.ts";

const ROW_PX = 50;

const at = (folder: string, name: string) => `${folder === "/" ? "" : folder}/${name}`;
export const baseName = (p: string) => p.split("/").filter(Boolean).pop() ?? p;

const errorOf = (e: unknown): string => (!(e instanceof ApiError) ? "offline" : typeof e.body.error === "string" ? e.body.error : "failed");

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

const GIT_TEXT: Record<NonNullable<ListEntry["git"]>, string> = { M: k("바뀜"), A: k("추가됨"), U: k("git 이 아직 모름") };

// A row of a folder, of the same height everywhere the explorer lists: its name, size and time, git's mark, and
// whether .gitignore leaves it out.
export function EntryRow({ entry, folder, onOpen }: { entry: ListEntry; folder: string; onOpen: (path: string, dir: boolean) => void }) {
  const detail = [
    entry.away ? t("열 수 없는 곳을 가리키는 링크") : entry.dir ? tc("folder entry", "폴더") : sizeText(entry.size),
    entry.mtime ? shortDateTime(new Date(entry.mtime)) : "",
    entry.ignored ? t("git 이 무시함") : "",
  ].filter(Boolean);
  return (
    <button
      type="button"
      onClick={() => (entry.away ? toast(t("열 수 있는 폴더 밖을 가리키는 링크입니다")) : onOpen(at(folder, entry.name), entry.dir))}
      className={`flex min-h-12 w-full items-center gap-3 border-b border-line px-safe-4 py-1.5 text-left active:bg-surface-2 ${entry.ignored || entry.away ? "text-muted" : ""}`}
      data-entry={entry.name}
      data-git={entry.git}
      data-ignored={entry.ignored ? "" : undefined}
      data-away={entry.away ? "" : undefined}
    >
      {entry.dir ? <Icon.folder className="size-5 shrink-0 text-muted" /> : <Icon.file className="size-5 shrink-0 text-muted" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px]">
          {entry.name}
          {entry.link && <span className="text-muted"> ↗</span>}
        </span>
        <span className="block truncate text-xs text-muted">{detail.join(" · ")}</span>
      </span>
      {entry.git && (
        <span className={`shrink-0 font-mono text-xs font-semibold ${entry.git === "M" ? "text-warn" : "text-ok"}`} title={t(GIT_TEXT[entry.git])}>
          {entry.git}
        </span>
      )}
      {entry.dir && !entry.away && <Icon.chevronRight className="size-4 shrink-0 text-muted" />}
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
function useKeptScroll(key: string, entry: Entry, ready: boolean) {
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
  useEffect(() => {
    let live = true;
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
  }, [api]);
  const box = useKeptScroll(key, entry, Boolean(places));
  const none = places && !places.folders.length && !places.more.length;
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
        {error && !places && <LoadError error={error} where={home ? t("홈") : cwd} />}
        {places && places.folders.length > 0 && (
          <Group title={home ? t("세션 폴더") : t("이 세션의 폴더")}>
            {places.folders.map((f) => (
              <PlaceRow key={f.path} path={f.path} label={t(KIND_TEXT[f.kind])} onOpen={() => props.onFolder(f.path)} />
            ))}
          </Group>
        )}
        {places && places.more.length > 0 && (
          <Group title={t("그 밖의 폴더")}>
            {places.more.map((f) => (
              <PlaceRow key={f.path} path={f.path} label={t(KIND_TEXT[f.kind])} detail={f.due ? t("패스키 확인 뒤 열림") : undefined} onOpen={() => props.onFolder(f.path)} />
            ))}
          </Group>
        )}
        {none && <EmptyState icon={<Icon.folder className="size-6" />} title={t("열 수 있는 폴더가 없습니다")} detail={t("설정 > 계정과 보안의 \"파일을 열 수 있는 폴더\"에 넣으면 여기 보입니다.")} />}
      </ToolScroll>
    </>
  );
}

// A folder's entries, a page at a time; what it held when last listed shows at once while it is listed again.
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
}) {
  const { placeKey: key, api, entry, path, cwd } = props;
  const [listing, setListing] = useState<FolderListing | undefined>(keptListing(key, path));
  const [error, setError] = useState<string>();
  const [more, setMore] = useState(false);
  const [round, setRound] = useState(0);
  const stepUp = useStepUp();
  const list = (from: number) =>
    stepUp.run(() => request<FolderListing>("GET", `${api}/files/list?${new URLSearchParams({ path, ...(from ? { from: String(from) } : {}) })}`), t("홈 폴더 열기"));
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
  return (
    <>
      <PageHead title={baseName(path) || path} path={shown(path, cwd) || path} back={props.back}>
        <HeadButton label={t("이 폴더에서 찾기")} onClick={() => props.onSearch(path)} data-files-search="">
          <Icon.search />
        </HeadButton>
        <HeadButton label={t("경로 복사")} onClick={() => copyText(path, t("경로를 복사했습니다"))} data-files-copy="">
          <Icon.copy />
        </HeadButton>
        <HeadButton label={t("새로고침")} onClick={() => setRound((r) => r + 1)} data-files-refresh="">
          <Icon.refresh />
        </HeadButton>
      </PageHead>
      <ToolScroll ref={box} className="pb-safe">
        {!listing && !error && <RowsOutline />}
        {error && <LoadError error={error} where={shown(path, cwd) || path} />}
        {listing && !error && (
          <div data-folder-page={path} data-total={listing.total}>
            {listing.entries.map((e) => (
              <EntryRow key={e.name} entry={e} folder={path} onOpen={open} />
            ))}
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
      {stepUp.sheet}
    </>
  );
}
