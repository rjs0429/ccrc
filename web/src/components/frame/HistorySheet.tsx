import type { ReactNode } from "react";
import { t, tc } from "../../i18n/index.ts";
import { clock, dayLabel } from "../../i18n/format.ts";
import { Failed } from "../sheets/parts.tsx";
import { Icon, Sheet, Skeleton, SkeletonRows } from "../ui.tsx";
import { EmptyState, UndoPill } from "./Frame.tsx";

// One change as the history sheet lists it. who: the device it came from in the screen's words; text: the change;
// state: whether it can be undone now, changed again since, or is listed only.
export interface HistoryItem {
  id: string;
  at: number;
  title: string;
  who: string;
  laptop?: boolean;
  text: ReactNode;
  state: "stands" | "changed" | "fixed";
  note?: string;
}

// The change history of a screen, newest first and grouped by day, each change with its undo while nothing changed it
// since. items undefined: still loading, or why it could not be read (failed) with its retry.
export function HistorySheet({
  items,
  failed,
  onRetry,
  summary,
  busy,
  onUndo,
  foot,
  onClose,
}: {
  items?: HistoryItem[];
  failed?: string;
  onRetry?: () => void;
  summary?: string;
  busy?: string;
  onUndo: (id: string) => void;
  foot?: ReactNode;
  onClose: () => void;
}) {
  const now = new Date();
  const today = now.toDateString();
  const days: { label: string; items: HistoryItem[] }[] = [];
  for (const item of items ?? []) {
    const d = new Date(item.at);
    const label = d.toDateString() === today ? tc("day", "오늘") : dayLabel(d, now);
    if (days.at(-1)?.label === label) days.at(-1)!.items.push(item);
    else days.push({ label, items: [item] });
  }
  return (
    <Sheet onClose={onClose}>
      <div className="mb-3 flex items-baseline justify-between gap-3" data-history-sheet>
        <div className="text-sm font-semibold text-muted">{t("변경 기록")}</div>
        {summary && <div className="text-xs text-muted">{summary}</div>}
      </div>
      {!items && failed ? (
        <Failed text={failed} onRetry={onRetry} />
      ) : !items ? (
        <Skeleton>
          <SkeletonRows count={4} row="mb-2 flex items-center gap-3 rounded-xl bg-surface-2 px-3.5 py-3" />
        </Skeleton>
      ) : !items.length ? (
        <EmptyState icon={<Icon.history className="size-7" />} title={t("변경 사항이 없습니다")} detail={t("여기나 노트북에서 변경하면 여기에 기록되며, 되돌릴 수 있습니다.")} />
      ) : (
        days.map((day) => (
          <div key={day.label} className="mb-3">
            <div className="mb-1.5 px-1 text-xs text-muted">{day.label}</div>
            <div className="space-y-2">
              {day.items.map((item) => (
                <div key={item.id} className="flex items-center gap-3 rounded-xl bg-surface-2 px-3.5 py-2.5" data-history-item={item.id} data-history-state={item.state}>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span className="text-[15px] font-medium break-words">{item.title}</span>
                      <span className={`rounded-md border px-1.5 text-[11px] leading-5 ${item.laptop ? "border-warn/50 text-warn" : "border-line text-muted"}`} data-history-who>
                        {item.who}
                      </span>
                    </span>
                    <span className="mt-0.5 block text-[13px] break-words">
                      {item.text}
                      <span className="text-muted"> · {clock(item.at)}</span>
                    </span>
                    {item.note && <span className="mt-0.5 block text-xs text-muted">{item.note}</span>}
                  </span>
                  {item.state === "stands" ? (
                    <UndoPill onClick={() => onUndo(item.id)} busy={busy === item.id} />
                  ) : item.state === "changed" ? (
                    <span className="shrink-0 text-xs text-muted">{t("이후 변경됨")}</span>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ))
      )}
      {foot}
      <p className="mt-3 px-1 text-xs break-keep text-pretty text-muted">{t("되돌리기도 기록되며 다시 되돌릴 수 있습니다. 노트북에서 변경된 값은 화면을 열 때 지난번 값과 비교해 찾습니다.")}</p>
    </Sheet>
  );
}
