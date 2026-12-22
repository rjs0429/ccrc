import { Fragment, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { chartMoment } from "../../i18n/format.ts";
import { t } from "../../i18n/index.ts";
import { shownText } from "../../unseen.ts";
import type { TimeChart } from "./scale.ts";

const COLORS = 8;

// Series take the palette's colours in their order; what is drawn as one of the smallest is grey.
export const colorOf = (n: number, rest?: boolean): string => (rest || n >= COLORS ? "var(--chart-rest)" : `var(--chart-${n + 1})`);

// The colour of a series beside its name: a stroke for a line, a dot for what is filled.
export function Key({ color, line }: { color: string; line?: boolean }) {
  return <span className={`shrink-0 rounded-full ${line ? "h-[3px] w-3" : "size-2.5"}`} style={{ background: color }} aria-hidden />;
}

export const momentText = (at: number, { from, to, grain }: TimeChart): string => chartMoment(at, from, to, grain);

export interface TipRow {
  text: string;
  name?: string;
  color?: string;
}

// The values at the time pointed at, on the side of it with more room.
export function Tip({ x, width, title, rows, line, style }: { x: number; width: number; title: string; rows: TipRow[]; line?: boolean; style?: CSSProperties }) {
  const right = x > width / 2;
  return (
    <div
      className="pointer-events-none absolute z-10 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs shadow-lg"
      style={{ maxWidth: Math.max(x, width - x) - 10, ...(right ? { right: width - x + 10 } : { left: x + 10 }), ...style }}
      data-chart-tip
    >
      <div className="text-[11px] whitespace-nowrap text-muted">{title}</div>
      <div className="mt-0.5 grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-x-1.5 gap-y-0.5">
        {rows.map((r, i) => (
          <Fragment key={i}>
            {r.color ? <Key color={r.color} line={line} /> : <span />}
            <span className="font-semibold whitespace-nowrap tabular-nums">{shownText(r.text)}</span>
            <span className="truncate text-muted">{r.name}</span>
          </Fragment>
        ))}
        {!rows.length && <span className="col-span-3 whitespace-nowrap text-muted">{t("값 없음")}</span>}
      </div>
    </div>
  );
}

// The spot pointed at in a chart: under a mouse, or tapped until the next tap there or a press anywhere else.
export function usePointed<T>(same: (a: T, b: T) => boolean) {
  const [spot, setSpot] = useState<T>();
  const press = useRef<globalThis.PointerEvent>(undefined);
  const shown = spot !== undefined;
  useEffect(() => {
    if (!shown) return;
    const away = (e: Event) => e !== press.current && setSpot(undefined);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [shown]);
  const pointing = (find: (e: MouseEvent<HTMLElement>) => T) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => void (press.current = e.nativeEvent),
    onPointerMove: (e: PointerEvent<HTMLElement>) => e.pointerType === "mouse" && setSpot(find(e)),
    onPointerLeave: (e: PointerEvent<HTMLElement>) => e.pointerType === "mouse" && setSpot(undefined),
    onClick: (e: MouseEvent<HTMLElement>) => {
      const next = find(e);
      if (press.current?.pointerType !== "mouse") setSpot(spot !== undefined && same(spot, next) ? undefined : next);
    },
  });
  return { spot, setSpot, pointing };
}

const ROWS_FOLD = 16;
const ROWS_FIRST = 12;

// Many rows show the first ones, up to the end of their group, and a button for the rest.
export function useFold(rows: number, ends?: number[]): { shown: number; more: ReactNode } {
  const [open, setOpen] = useState(false);
  if (rows <= ROWS_FOLD) return { shown: rows, more: null };
  const first = ends?.find((end) => end >= ROWS_FIRST) ?? ROWS_FIRST;
  return {
    shown: open ? rows : first,
    more: (
      <button onClick={() => setOpen(!open)} className="mt-1 -mb-1 min-h-9 text-sm font-medium text-accent" data-chart-more>
        {open ? t("접기") : t("나머지 {n}개 더 보기", { n: rows - first })}
      </button>
    ),
  };
}
