import { Icon } from "../../components/ui.tsx";
import { t } from "../../i18n/index.ts";
import { shortPath } from "../../labels.ts";
import { useApp } from "../../state.ts";
import { SectionTitle } from "./common.tsx";

// The folders the laptop's fileRoots lets every session's viewer open, as read only: they are set on the laptop.
export function FileRootsSection() {
  const roots = useApp((s) => s.options?.fileRoots);
  if (roots === undefined) return null;
  return (
    <section className="space-y-2" data-file-roots>
      <SectionTitle>{t("파일을 열 수 있는 폴더")}</SectionTitle>
      <div className="rounded-xl bg-surface">
        {roots.length ? (
          roots.map((r) => (
            <div key={r} className="flex items-center gap-3 border-b border-line px-3.5 py-3 last:border-0" data-file-root={r}>
              <Icon.folder className="size-4 shrink-0 text-muted" />
              <span className="min-w-0 flex-1 font-mono text-[13px] break-all">{shortPath(r)}</span>
            </div>
          ))
        ) : (
          <div className="px-3.5 py-3 text-[15px] text-muted">{t("더한 폴더가 없습니다")}</div>
        )}
      </div>
      <p className="px-1 text-xs break-keep text-pretty text-muted">
        {t("파일 보기는 세션 폴더와 Claude Code의 추가 폴더에 더해 이 폴더들의 파일도 엽니다. 비밀 파일은 어디서든 열지 않습니다. 노트북에서 ccrc config set fileRoots 로 바꿉니다.")}
      </p>
    </section>
  );
}
