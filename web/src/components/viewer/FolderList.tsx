import type { FileView } from "../../../../broker/src/protocol.ts";
import { FOLDER_MAX } from "../../../../broker/src/protocol.ts";
import { shortDateTime } from "../../i18n/format.ts";
import { t, tc } from "../../i18n/index.ts";
import { sizeText } from "../../labels.ts";
import { Icon } from "../ui.tsx";

// What a folder a link points to holds; a tap opens the entry over it.
export function FolderList({ view, onOpen }: { view: FileView; onOpen: (path: string) => void }) {
  const entries = view.entries ?? [];
  const at = (name: string) => `${view.path === "/" ? "" : view.path}/${name}`;
  if (!entries.length) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-muted">
        <Icon.folder className="size-10" />
        <div>{t("빈 폴더입니다")}</div>
      </div>
    );
  }
  return (
    <div className="pb-2" data-folder-list>
      {entries.map((e) => (
        <button
          key={e.name}
          onClick={() => onOpen(at(e.name))}
          data-entry={e.name}
          className="flex w-full items-center gap-3 border-b border-line px-safe-4 py-2.5 text-left active:bg-surface-2"
        >
          {e.dir ? <Icon.folder className="size-5 shrink-0 text-muted" /> : <Icon.file className="size-5 shrink-0 text-muted" />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px]">{e.name}</span>
            <span className="block truncate text-xs text-muted">
              {e.dir ? tc("folder entry", "폴더") : sizeText(e.size)}
              {e.mtime ? ` · ${shortDateTime(new Date(e.mtime))}` : ""}
            </span>
          </span>
          <Icon.chevronRight className="size-4 shrink-0 text-muted" />
        </button>
      ))}
      {view.more && (
        <div className="px-safe-4 py-3 text-xs text-muted">{t("처음 {n}개만 표시됩니다. 숨김 파일은 제외하고 표시됩니다.", { n: FOLDER_MAX })}</div>
      )}
    </div>
  );
}
