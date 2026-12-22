import { Fragment } from "react";
import type { ChartBar } from "../../../../broker/src/protocol.ts";
import { t } from "../../i18n/index.ts";
import { shownText } from "../../unseen.ts";
import { Key, Name, Tip, colorOf, momentText, useFold, usePointed } from "./parts.tsx";
import { extent, linePath, sparkAxis, timesOf, valueText, type BarChart, type TimeChart } from "./scale.ts";

const LABEL = "line-clamp-2 min-w-0 text-[13px] leading-tight";
const VALUE = "text-right text-[13px] whitespace-nowrap tabular-nums";
const PERCENT = "text-right text-xs whitespace-nowrap text-muted tabular-nums";
const BELOW_ZERO = 7;

// Where each group of bars ends, when every group's bars stand together.
export function groupEnds(bars: ChartBar[]): number[] | undefined {
  const ends: number[] = [];
  const seen = new Set<string>();
  for (const [i, b] of bars.entries()) {
    if (b.group === undefined) return undefined;
    if (i && b.group === bars[i - 1].group) ends[ends.length - 1] = i + 1;
    else if (seen.has(b.group)) return undefined;
    else ends.push(i + 1);
    seen.add(b.group);
  }
  return ends.length < bars.length ? ends : undefined;
}

// Bars from one zero line, those below zero to its left.
export function Bars({ chart, start, legend }: { chart: BarChart; start: string; legend: string }) {
  const { bars, names = [], total } = chart;
  const ends = groupEnds(bars);
  const { shown, more } = useFold(bars.length, ends);
  const [lo, hi] = extent([[0], bars.map((b) => b.value)]);
  const part = (v: number) => `${(Math.abs(v) / (hi - lo || 1)) * 100}%`;
  const parts = bars.some((b) => b.percent);
  return (
    <div>
      {ends && (
        <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-[12.5px]">
          {names.map((name, n) => (
            <span key={n} className="flex max-w-full min-w-0 items-center gap-1.5">
              <Key color={colorOf(n)} />
              <span className="truncate">
                <Name name={name} start={legend} />
              </span>
            </span>
          ))}
        </div>
      )}
      <div className={`grid items-center gap-x-2 ${ends ? "gap-y-0.5" : "gap-y-1.5"} ${parts ? "grid-cols-[fit-content(38%)_minmax(0,1fr)_auto_auto]" : "grid-cols-[fit-content(42%)_minmax(0,1fr)_auto]"}`}>
        {bars.slice(0, shown).map((b, i) => {
          const starts = !ends || i === 0 || ends.includes(i);
          const apart = ends && i > 0 && starts ? "pt-1.5" : "";
          return (
            <Fragment key={i}>
              {starts && (
                <span className={`${LABEL} ${apart}`} style={ends && { gridRow: `span ${ends.find((end) => end > i)! - i}` }}>
                  <Name name={ends ? b.group! : b.label} start={start} />
                </span>
              )}
              <span className={apart} aria-hidden>
                <span className={`relative block ${ends ? "h-3" : "h-3.5"}`}>
                  {b.value !== 0 && (
                    <span
                      className={`absolute inset-y-0 min-w-0.5 ${b.value < 0 ? "rounded-l-[4px]" : "rounded-r-[4px]"}`}
                      style={{ width: part(b.value), background: colorOf(ends ? b.series! : b.value < 0 ? BELOW_ZERO : 0), ...(b.value < 0 ? { right: part(hi) } : { left: part(lo) }) }}
                    />
                  )}
                  {lo < 0 && <span className="absolute -inset-y-1 w-px bg-muted/60" style={{ left: part(lo) }} />}
                </span>
              </span>
              <span className={`${VALUE} ${apart}`}>
                {ends && <span className="sr-only">{shownText(names[b.series!])} </span>}
                {b.text}
              </span>
              {parts && <span className={`${PERCENT} ${apart}`}>{b.percent}</span>}
            </Fragment>
          );
        })}
      </div>
      {more}
      {total && (
        <div className="mt-2 flex justify-between border-t border-line pt-1.5 text-[13px]">
          <span className="text-muted">{t("합계")}</span>
          <span className="font-medium tabular-nums">{total}</span>
        </div>
      )}
    </div>
  );
}

export function Share({ chart, start }: { chart: BarChart; start: string }) {
  // The parts fill the bar only when what they grow by adds up to one or more.
  const [, largest] = extent([chart.bars.map((b) => b.value)]);
  return (
    <div>
      <div className="flex h-3 gap-0.5 overflow-hidden rounded-full" aria-hidden>
        {chart.bars.map((b, n) => b.value > 0 && <span key={n} className="min-w-0.5" style={{ flex: `${b.value / largest} 0 0`, background: colorOf(n, b.rest) }} />)}
      </div>
      <div className="mt-2.5 grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-1.5">
        {chart.bars.map((b, n) => (
          <Fragment key={n}>
            <Key color={colorOf(n, b.rest)} />
            <span className={LABEL}>
              <Name name={b.label} rest={b.rest} start={start} />
            </span>
            <span className={VALUE}>{b.text}</span>
            <span className={PERCENT}>{b.percent}</span>
          </Fragment>
        ))}
      </div>
    </div>
  );
}

const SPARK = { high: 22, room: 2 };
const TIP_HIGH = 64;

interface Spot {
  row: number;
  i: number;
  room: [before: number, after: number];
  under: boolean;
}

// A small line for each series, all on one scale and over the same times.
export function Sparks({ chart, start }: { chart: TimeChart; start: string }) {
  const times = timesOf(chart);
  const { shown, more } = useFold(chart.series.length);
  const { spot, pointing } = usePointed<Spot>((a, b) => a.row === b.row && a.i === b.i);
  const { lo, hi } = sparkAxis(chart);
  const x = (at: number) => (chart.to > chart.from ? ((at - chart.from) / (chart.to - chart.from)) * 100 : 50);
  const y = (v: number) => SPARK.room + (1 - (v - lo) / (hi - lo)) * (SPARK.high - 2 * SPARK.room);
  const base = y(Math.max(lo, Math.min(0, hi)));
  const nearest = (row: number, clientX: number, line: HTMLElement): Spot => {
    const { left, top, width } = line.getBoundingClientRect();
    const near = times[row].map((at) => Math.abs((x(at) / 100) * width - (clientX - left)));
    const i = near.indexOf(Math.min(...near));
    const card = line.closest("[data-chart]")!.parentElement!;
    const edges = card.getBoundingClientRect();
    const point = left + (x(times[row][i]) / 100) * width;
    return { row, i, room: [point - edges.left, edges.right - point], under: !card.contains(document.elementFromPoint(left, top - TIP_HIGH)) };
  };
  return (
    <div>
      <div className="grid grid-cols-[fit-content(38%)_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1">
        <span className="col-span-3 -mb-1 text-right text-[11px] text-muted">{t("마지막")}</span>
        {chart.series.slice(0, shown).map((s, row) => {
          const { path, alone } = linePath(
            s.values.map((v, i) => [x(times[row][i]), y(v)]),
            s.breaks,
          );
          const here = spot?.row === row ? spot : undefined;
          return (
            <Fragment key={row}>
              <span className={LABEL}>
                <Name name={s.name} start={start} />
              </span>
              <span className="relative block" style={{ height: SPARK.high }} {...pointing((e) => nearest(row, e.clientX, e.currentTarget))} data-chart-spark={row}>
                <svg viewBox={`0 0 100 ${SPARK.high}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" aria-hidden>
                  <line x1={0} x2={100} y1={base} y2={base} stroke="var(--line)" vectorEffect="non-scaling-stroke" />
                  <path d={path} fill="none" stroke={colorOf(0)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                </svg>
                {[...alone, ...(here ? [here.i] : [])].map((i) => (
                  <span key={i} className="absolute size-2 -translate-1/2 rounded-full ring-2 ring-surface" style={{ left: `${x(times[row][i])}%`, top: y(s.values[i]), background: colorOf(0) }} />
                ))}
                {here && (
                  <Tip
                    at={x(times[row][here.i]) / 100}
                    room={here.room}
                    title={momentText(times[row][here.i], chart)}
                    rows={[{ text: valueText(s.values[here.i], s.unit) }]}
                    style={{ [here.under ? "top" : "bottom"]: "100%" }}
                  />
                )}
              </span>
              <span className={VALUE}>{s.last}</span>
            </Fragment>
          );
        })}
      </div>
      {more}
    </div>
  );
}
