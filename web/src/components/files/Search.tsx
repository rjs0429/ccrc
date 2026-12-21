import { useEffect, useState } from "react";
import { SEARCH_MAX, type FileHit, type FileSearch } from "../../../../broker/src/protocol.ts";
import { ApiError, request } from "../../api.ts";
import { t, tc } from "../../i18n/index.ts";
import { EmptyState } from "../frame/Frame.tsx";
import { ToolScroll } from "../frame/ToolFrame.tsx";
import { useStepUp } from "../StepUp.tsx";
import { Icon, Spinner } from "../ui.tsx";
import { PageHead, RowsOutline, baseName, useKeptScroll } from "./Explorer.tsx";
import { LoadError, dirName, shown } from "./FileView.tsx";
import type { Entry, SearchMode } from "./store.ts";
import { NO_AUTOFILL } from "../../fields.ts";

const TYPING_MS = 300;

const errorOf = (e: unknown): string => (!(e instanceof ApiError) ? "offline" : typeof e.body.error === "string" ? e.body.error : "failed");

function HitRow({ hit, folder, onOpen }: { hit: FileHit; folder: string; onOpen: () => void }) {
  const where = dirName(hit.path) === folder ? "" : shown(dirName(hit.path), folder);
  return (
    <button type="button" onClick={onOpen} className="flex min-h-12 w-full items-center gap-3 border-b border-line px-safe-4 py-1.5 text-left active:bg-surface-2" data-hit={hit.path} data-hit-line={hit.line}>
      <Icon.file className="size-5 shrink-0 text-muted" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px]">
          {baseName(hit.path)}
          {hit.line !== undefined && <span className="text-muted">:{hit.line}</span>}
          {where && <span className="text-xs text-muted"> · {where}</span>}
        </span>
        {hit.text !== undefined && <span className="block truncate font-mono text-xs text-muted">{hit.text.trim()}</span>}
      </span>
    </button>
  );
}

// Files under a folder by name or by a line of their text, found as the query is typed; a hit opens the file, at its
// line for a text hit, and the hits come back scrolled as they were.
export function Search(props: {
  placeKey: string;
  entry: Entry;
  api: string;
  folder: string;
  q: string;
  mode: SearchMode;
  cwd: string;
  back?: () => void;
  onChange: (q: string, mode: SearchMode) => void;
  onFile: (path: string, line?: number) => void;
}) {
  const { api, folder, cwd } = props;
  const [q, setQ] = useState(props.q);
  const [mode, setMode] = useState(props.mode);
  const [found, setFound] = useState<FileSearch>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [tries, setTries] = useState(0);
  const stepUp = useStepUp();
  const query = q.trim();
  useEffect(() => {
    props.onChange(q, mode);
    setError(undefined);
    if (!query) {
      setFound(undefined);
      setBusy(false);
      return;
    }
    let live = true;
    setBusy(true);
    const timer = window.setTimeout(() => {
      stepUp
        .run(() => request<FileSearch>("GET", `${api}/files/search?${new URLSearchParams({ path: folder, q: query, mode })}`), t("홈 폴더에서 찾기"))
        .then(
          (r) => {
            if (!live) return;
            setFound(r);
            if (!r) setError("step_up_required");
          },
          (e: unknown) => live && setError(errorOf(e)),
        )
        .finally(() => live && setBusy(false));
    }, TYPING_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query, mode, api, folder, tries]);
  const box = useKeptScroll(props.placeKey, props.entry, Boolean(found));
  const tab = (m: SearchMode, label: string) => (
    <button type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={`px-2.5 py-1.5 ${mode === m ? "bg-accent-soft text-fg" : "text-muted"}`} data-search-mode={m}>
      {label}
    </button>
  );
  return (
    <>
      <PageHead title={t("찾기")} path={shown(folder, cwd) || folder} back={props.back} />
      <div className="flex items-center gap-2 border-b border-line px-safe-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-surface px-3">
          <Icon.search className="size-4 shrink-0 text-muted" />
          <input
            {...NO_AUTOFILL}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            placeholder={mode === "name" ? t("파일 이름") : t("파일 안의 글")}
            aria-label={tc("file search", "검색어")}
            maxLength={256}
            enterKeyHint="search"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            className="min-w-0 flex-1 bg-transparent py-2 text-[16px] outline-none"
            data-files-query
          />
          {busy && <Spinner className="size-4 shrink-0 text-muted" />}
          {q && (
            <button type="button" onClick={() => setQ("")} aria-label={t("검색 지우기")} className="-mr-1.5 shrink-0 rounded-full p-1.5 text-muted">
              <Icon.x className="size-4" />
            </button>
          )}
        </div>
        <span role="group" aria-label={t("찾는 방식")} className="flex shrink-0 overflow-hidden rounded-lg border border-line text-xs">
          {tab("name", t("이름"))}
          {tab("text", t("내용"))}
        </span>
      </div>
      <ToolScroll ref={box} className="pb-safe">
        {busy && !found && <RowsOutline />}
        {error && <LoadError error={error} where={shown(folder, cwd) || folder} onRetry={() => setTries((n) => n + 1)} />}
        {found && !error && (
          <div data-search-results={found.hits.length} aria-busy={busy}>
            {found.hits.map((h) => (
              <HitRow key={`${h.path}:${h.line ?? ""}`} hit={h} folder={folder} onOpen={() => props.onFile(h.path, h.line)} />
            ))}
            {!found.hits.length && <EmptyState icon={<Icon.search className="size-6" />} title={t("찾은 것이 없습니다")} />}
            {(found.more || found.slow) && (
              <div className="px-safe-4 py-3 text-xs text-muted" data-search-more>
                {found.slow ? t("시간이 오래 걸려 찾은 데까지만 표시됩니다.") : t("처음 {n}개만 표시됩니다.", { n: SEARCH_MAX })}
              </div>
            )}
          </div>
        )}
      </ToolScroll>
      {stepUp.sheet}
    </>
  );
}
