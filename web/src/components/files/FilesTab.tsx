import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../i18n/index.ts";
import { dismissTop, useLayer } from "../../nav.ts";
import { copyText } from "../clipboard.ts";
import { useUnsaved } from "../editor/store.ts";
import { ToolBar } from "../frame/ToolFrame.tsx";
import { openTool, type ToolBodyProps } from "../frame/toolTabs.ts";
import { Icon, Spinner } from "../ui.tsx";
import { Folder, Places } from "./Explorer.tsx";
import { FileView, dirName, pathHref, type FileTarget } from "./FileView.tsx";
import { VersionsSheet } from "./History.tsx";
import { Search } from "./Search.tsx";
import {
  apiOf,
  begin,
  closeOpen,
  keepScroll,
  placeKey,
  popFrom,
  popTo,
  push,
  replaceTop,
  shownFile,
  takeAsked,
  updatePage,
  useFiles,
  type Entry,
  type OpenFile,
  type Page,
} from "./store.ts";

// A page over the first holds an entry of the history on a phone, so the back and the edge swipe close it first.
function PageLayer({ onClose }: { onClose: () => void }) {
  useLayer(onClose);
  return null;
}

// The editor's code comes with the first file edited.
const EditPage = lazy(() => import("../editor/EditPage.tsx"));

const fileOf = (path: string, line?: number): Page => ({ kind: "file", target: { href: pathHref(path) + (line ? `#L${line}` : "") } });
const isFilePage = (p: Page): boolean => p.kind === "file" || p.kind === "edit";
const pathOf = (e: Entry): string | undefined => (e.page.kind === "edit" ? e.page.path : e.path);

// The files tab: where to start, folders, a search and files, one page on show at a time. On a phone each page over the
// first is a step of the history; a wide window's panel steps back in the page instead, and has a tab for each file
// opened at the place.
export default function FilesTab({ place, shown, beside }: ToolBodyProps) {
  const key = placeKey(place);
  const api = apiOf(place);
  const cwd = place.kind === "chat" ? place.cwd : "";
  const sessionId = place.kind === "chat" ? place.sessionId : undefined;
  const st = useFiles(key);
  const unsaved = useUnsaved(key);
  const closing = useRef(false);
  const [begun, setBegun] = useState(false);
  // The file whose history shows, and a count of versions put back, which reads the file shown again.
  const [versions, setVersions] = useState<{ path: string; name: string }>();
  const [reloads, setReloads] = useState(0);

  useLayoutEffect(() => {
    begin(key, beside);
    setBegun(true);
  }, [key]);
  useEffect(() => {
    if (st.asked && st.pages.length) takeAsked(key);
  }, [st.asked]);
  // The tools close once the pages over a page a link opened have left the history.
  useLayoutEffect(() => {
    if (!closing.current || st.pages.length > 1) return;
    closing.current = false;
    dismissTop();
  }, [st.pages.length]);

  const pages = st.pages;
  const top = pages.at(-1);
  if (!top || !begun) return null;
  const below = pages.at(-2);

  const back = () => {
    if (!beside) return dismissTop();
    if (pages.length > 1) popFrom(key, top.id);
  };
  // A page another tab's link asked for steps back to that tab.
  const stepBack = (e: Entry) => {
    popFrom(key, e.id);
    if (e.from) openTool(e.from);
  };
  // The page under the files on top: the explorer they were opened from.
  const underFiles = (): Entry | undefined => pages.findLast((e) => !isFilePage(e.page));
  const closeFile = () => {
    if (!beside && top.from) return dismissTop();
    const under = underFiles();
    if (under) return popTo(key, under.id);
    if (beside) return replaceTop(key, { kind: "places" });
    closing.current = true;
    if (pages.length > 1) popTo(key, pages[0].id);
    else dismissTop();
  };
  const openFolder = (path: string) => push(key, { kind: "folder", path });
  const openFile = (path: string, line?: number) => push(key, fileOf(path, line));
  // An open file with edits not saved opens in the editor.
  const pageOf = (f: OpenFile): Page => (unsaved.has(f.path) ? { kind: "edit", path: f.path, name: f.name } : fileOf(f.path));
  const showOpen = (f: OpenFile) => (isFilePage(top.page) ? replaceTop(key, pageOf(f)) : push(key, pageOf(f)));
  const closeTab = (f: OpenFile) => {
    closeOpen(key, f.path);
    if (isFilePage(top.page) && pathOf(top) === f.path) closeFile();
  };
  const showExplorer = () => {
    const under = underFiles();
    if (under) popTo(key, under.id);
    else replaceTop(key, { kind: "places" });
  };
  const pageBack = beside && pages.length > 1 ? back : undefined;
  const p = top.page;

  return (
    <>
      {!beside && shown && pages.slice(1).map((e) => <PageLayer key={e.id} onClose={() => stepBack(e)} />)}
      {beside && (
        <ToolBar>
          <div role="tablist" aria-label={t("열어 둔 파일")} className="flex min-w-0 flex-1 gap-1 overflow-x-auto" data-files-tabs>
            <button
              type="button"
              role="tab"
              aria-selected={!isFilePage(p)}
              onClick={showExplorer}
              className={`shrink-0 rounded-lg px-3 py-1.5 text-sm ${!isFilePage(p) ? "bg-surface-2 font-semibold" : "text-muted"}`}
              data-files-tab="explorer"
            >
              {t("탐색기")}
            </button>
            {st.open.map((f) => {
              const on = isFilePage(p) && pathOf(top) === f.path;
              return (
                <span key={f.path} className={`flex max-w-48 shrink-0 items-center rounded-lg text-sm ${on ? "bg-surface-2 font-semibold" : "text-muted"}`} data-files-tab={f.path}>
                  <button type="button" role="tab" aria-selected={on} onClick={() => showOpen(f)} title={f.path} className="flex min-w-0 items-center gap-1.5 py-1.5 pl-3">
                    {unsaved.has(f.path) && <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-label={t("저장 안 함")} data-unsaved />}
                    <span className="truncate">{f.name}</span>
                  </button>
                  <button type="button" onClick={() => closeTab(f)} aria-label={t("{name} 닫기", { name: f.name })} className="shrink-0 rounded-lg p-1.5">
                    <Icon.x className="size-3.5" />
                  </button>
                </span>
              );
            })}
          </div>
        </ToolBar>
      )}
      {p.kind === "places" && (
        <Places
          key={top.id}
          placeKey={key}
          api={api}
          entry={top}
          open={st.open}
          unsaved={unsaved}
          cwd={cwd}
          home={place.kind === "home"}
          showOpen={!beside}
          back={pageBack}
          onFolder={openFolder}
          onFile={(path) => {
            const f = st.open.find((o) => o.path === path);
            push(key, f ? pageOf(f) : fileOf(path));
          }}
          onCloseOpen={(path) => closeOpen(key, path)}
        />
      )}
      {p.kind === "folder" && (
        <Folder
          key={top.id}
          placeKey={key}
          api={api}
          entry={top}
          path={p.path}
          cwd={cwd}
          back={pageBack}
          onFolder={openFolder}
          onFile={(path) => openFile(path)}
          onSearch={(folder) => push(key, { kind: "search", folder, q: "", mode: "name" })}
          onNewFile={(path, name) => push(key, { kind: "edit", path, name })}
        />
      )}
      {p.kind === "search" && (
        <Search
          key={top.id}
          placeKey={key}
          entry={top}
          api={api}
          folder={p.folder}
          q={p.q}
          mode={p.mode}
          cwd={cwd}
          back={pageBack}
          onChange={(q, mode) => updatePage(key, top.id, { ...p, q, mode })}
          onFile={openFile}
        />
      )}
      {p.kind === "file" && (
        <FileView
          key={`${top.id}:${reloads}`}
          api={api}
          sessionId={sessionId}
          cwd={cwd}
          target={p.target}
          linked={below?.page.kind === "file"}
          onBack={back}
          onClose={closeFile}
          onDrop={back}
          onLink={(target: FileTarget) => push(key, { kind: "file", target })}
          onFolder={(path) => updatePage(key, top.id, { kind: "folder", path })}
          onShown={(path, name) => shownFile(key, top.id, path, name)}
          onEdit={(view) => push(key, { kind: "edit", path: view.path, name: view.name })}
          unsaved={top.path !== undefined && unsaved.has(top.path)}
          scrollTo={top.scroll}
          onKeepScroll={(y) => keepScroll(key, top.id, y)}
          menu={(view) => [
            { label: t("경로 복사"), run: () => copyText(view.path, t("경로를 복사했습니다")) },
            { label: t("탐색기에서 보기"), run: () => push(key, { kind: "folder", path: dirName(view.path) }) },
            ...(view.edit ? [{ label: t("기록"), run: () => setVersions({ path: view.path, name: view.name }) }] : []),
          ]}
        />
      )}
      {versions && (
        <VersionsSheet api={api} path={versions.path} name={versions.name} onRestored={() => setReloads((n) => n + 1)} onClose={() => setVersions(undefined)} />
      )}
      {p.kind === "edit" && (
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center text-muted" data-edit-loading>
              <Spinner className="size-6" />
            </div>
          }
        >
          <EditPage key={top.id} api={api} place={key} sessionId={sessionId} cwd={cwd} path={p.path} name={p.name} onBack={back} />
        </Suspense>
      )}
    </>
  );
}
