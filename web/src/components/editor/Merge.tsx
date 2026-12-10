import { useState } from "react";
import type { FileBase } from "../../../../broker/src/protocol.ts";
import { changedLines, resolve, type Chunk, type Pick } from "../../../../broker/src/sessions/diff3.ts";
import { t } from "../../i18n/index.ts";
import { useLayer } from "../../nav.ts";
import { ToolScroll } from "../frame/ToolFrame.tsx";
import { Button, Icon } from "../ui.tsx";

// My buffer and the laptop's file, both changed from the base the buffer was read from, merged by lines.
export interface Merging {
  base: string;
  mine: string;
  disk: { text: string; base: FileBase };
  chunks: Chunk[];
  conflicts: number;
}

const CONTEXT_LINES = 2;

const PICKS: { pick: Pick; label: () => string }[] = [
  { pick: "mine", label: () => t("내 것") },
  { pick: "theirs", label: () => t("노트북 것") },
  { pick: "both", label: () => t("둘 다") },
];

function Lines({ lines, className = "", label }: { lines: string[]; className?: string; label?: string }) {
  return (
    <div className={className}>
      {label && <div className="px-3 pt-1 font-sans text-[11px] font-semibold text-muted">{label}</div>}
      <pre className="px-3 py-1 font-mono text-[12.5px] leading-[1.55] break-all whitespace-pre-wrap">{lines.length ? lines.join("") : " "}</pre>
    </div>
  );
}

// The merge over the editor. Changes that do not overlap are both kept; each place both changed is picked, mine, the
// laptop's or both. Saving takes the laptop's file as the new base; "discard changes" takes the laptop's file whole.
export function Merge({ m, onSave, onDiscard, onClose }: { m: Merging; onSave: (text: string) => void; onDiscard: () => void; onClose: () => void }) {
  const dismiss = useLayer(onClose);
  const [picks, setPicks] = useState<(Pick | undefined)[]>(() => Array.from({ length: m.conflicts }, () => undefined));
  const left = picks.filter((p) => !p).length;
  let n = -1;
  return (
    <div className="absolute inset-0 z-10 flex flex-col bg-bg" role="dialog" aria-label={t("병합")} data-merge>
      <header className="border-b border-line bg-surface">
        <div className="flex items-center gap-1 px-safe-2 py-1">
          <button type="button" onClick={dismiss} aria-label={t("편집으로 돌아가기")} className="rounded-lg p-2" data-merge-back>
            <Icon.back />
          </button>
          <div className="min-w-0 flex-1 px-1">
            <div className="text-[15px] font-semibold">{t("병합")}</div>
            <div className="text-xs text-muted">{t("노트북의 파일이 그동안 변경되었습니다.")}</div>
          </div>
        </div>
      </header>
      <ToolScroll className="pb-4">
        {m.conflicts === 0 ? (
          <div className="px-safe-4 py-4 text-sm" data-merge-clean>
            {t("내 편집 {mine}줄과 노트북에서 변경된 {theirs}줄이 겹치지 않아 둘 다 유지합니다.", { mine: changedLines(m.base, m.mine), theirs: changedLines(m.base, m.disk.text) })}
          </div>
        ) : (
          <div className="px-safe-4 pt-3 pb-1 text-sm" data-merge-count>
            {t("양쪽에서 수정한 곳 {n}개에서 유지할 쪽을 선택하세요. 겹치지 않는 변경 사항은 둘 다 유지합니다.", { n: m.conflicts })}
          </div>
        )}
        {m.chunks.map((c, i) => {
          if ("ok" in c) return null;
          const at = ++n;
          const before = m.chunks[i - 1];
          const after = m.chunks[i + 1];
          return (
            <section key={i} className="border-b border-line px-safe-3 py-3" data-conflict={at}>
              <div className="px-1 pb-2 text-xs text-muted">{t("겹친 곳 {i}/{n}", { i: at + 1, n: m.conflicts })}</div>
              <div className="overflow-hidden rounded-xl border border-line">
                {before && "ok" in before && <Lines lines={before.ok.slice(-CONTEXT_LINES)} className="text-muted" />}
                <Lines lines={c.mine} label={t("내 편집")} className={`bg-accent-soft ${picks[at] === "theirs" ? "opacity-50" : ""}`} />
                <Lines lines={c.theirs} label={t("노트북")} className={`bg-surface-2 ${picks[at] === "mine" ? "opacity-50" : ""}`} />
                {after && "ok" in after && <Lines lines={after.ok.slice(0, CONTEXT_LINES)} className="text-muted" />}
              </div>
              <div role="radiogroup" aria-label={t("유지할 쪽")} className="mt-2 flex overflow-hidden rounded-lg border border-line text-sm">
                {PICKS.map(({ pick, label }) => (
                  <button
                    key={pick}
                    type="button"
                    role="radio"
                    aria-checked={picks[at] === pick}
                    onClick={() => setPicks((ps) => ps.map((p, j) => (j === at ? pick : p)))}
                    className={`min-h-10 flex-1 px-2 ${picks[at] === pick ? "bg-accent-soft font-semibold text-fg" : "text-muted"}`}
                    data-pick={pick}
                  >
                    {label()}
                  </button>
                ))}
              </div>
            </section>
          );
        })}
      </ToolScroll>
      <div className="pb-safe flex shrink-0 items-center gap-2 border-t border-line bg-surface px-safe-3 pt-2" data-merge-actions>
        <Button onClick={onDiscard} className="shrink-0">
          {t("변경 사항 폐기")}
        </Button>
        <span className="min-w-0 flex-1 text-right text-xs text-muted">{left > 0 && t("{n}곳 남음", { n: left })}</span>
        <Button kind="primary" disabled={left > 0} onClick={() => onSave(resolve(m.chunks, picks as Pick[]))} className="shrink-0">
          {m.conflicts ? t("병합 후 저장") : t("둘 다 유지하고 저장")}
        </Button>
      </div>
    </div>
  );
}
