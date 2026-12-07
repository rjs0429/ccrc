import { useLines } from "../../components/frame/changes.ts";
import { setFolderMuted, setMuted } from "../../components/SessionActions.tsx";
import { Icon } from "../../components/ui.tsx";
import { t } from "../../i18n/index.ts";
import { baseName, sessionTitle, shortPath } from "../../labels.ts";
import { useApp } from "../../state.ts";
import { groupFolder, placeLabel } from "../../worktree.ts";
import { ListEmpty, ListRow, SectionTitle } from "./common.tsx";

// The folders and the sessions whose notifications are off, as the list knows them; each row turns them on again, and
// stays with the undo of that until the screen is left.
export function MutedSection() {
  const sessions = useApp((s) => s.sessions);
  const lines = useLines("session:");
  const folderLines = useLines("folder:");
  if (!sessions) return null;
  const folders = [...new Set(sessions.filter((s) => s.folderMuted || folderLines.has(groupFolder(s.cwd))).map((s) => groupFolder(s.cwd)))];
  const muted = sessions.filter((s) => s.muted || lines.has(s.id));
  return (
    <section className="space-y-2" data-muted-list>
      <SectionTitle>{t("알림 끈 세션·폴더")}</SectionTitle>
      <div className="rounded-xl bg-surface">
        {folders.map((f) => (
          <ListRow
            key={f}
            data-muted-folder={f}
            lead={<Icon.folder className="size-5 shrink-0 text-muted" />}
            title={baseName(f)}
            detail={shortPath(f)}
            line={folderLines.get(f)}
            action={t("켜기")}
            onAction={() => setFolderMuted(f, false)}
          />
        ))}
        {muted.map((s) => (
          <ListRow
            key={s.id}
            data-muted-row={s.id}
            lead={<span className="mx-[5px] size-2.5 shrink-0 rounded-full border border-line" />}
            title={sessionTitle(s)}
            detail={placeLabel(s.cwd)}
            line={lines.get(s.id)}
            action={t("켜기")}
            onAction={() => setMuted(s.id, false)}
          />
        ))}
        {!folders.length && !muted.length && <ListEmpty>{t("알림을 끈 세션이나 폴더가 없습니다")}</ListEmpty>}
      </div>
      <p className="px-1 text-xs break-keep text-pretty text-muted">{t("목록이나 폴더 탭에서 길게 눌러 끕니다. 답을 기다리는 요청은 계속 알립니다.")}</p>
    </section>
  );
}
