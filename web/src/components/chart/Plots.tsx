import { Fragment, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { ChartSeries, ChartUnit } from "../../../../broker/src/protocol.ts";
import { t } from "../../i18n/index.ts";
import { Key, Name, Tip, colorOf, coveredOf, momentText, usePointed, type TipRow } from "./parts.tsx";
import { nameText } from "./remarks.ts";
import { allTimes, columnPath, extent, linePath, logAxis, plotsOf, slotsOf, timeTicks, timesOf, valueAxis, valueText, type Axis, type TimeChart } from "./scale.ts";

const FONT = 11;
const TOP = 8;
const TIMES = 20;
const LABEL_ROOM = 8;
const RIGHT = 5;
const COLUMN_MAX = 24;

let pen: CanvasRenderingContext2D | null = null;

// How wide the words of an axis come out.
function wordWidth(text: string): number {
  if (!pen) {
    pen = document.createElement("canvas").getContext("2d");
    if (pen) pen.font = `${FONT}px ${getComputedStyle(document.body).fontFamily}`;
  }
  return pen ? Math.ceil(pen.measureText(text).width) + 1 : text.length * FONT;
}

interface Drawn {
  own: number[];
  axis: Axis;
  high: number;
}

// The plots of a chart and the moments its times fall on. Its height depends on the chart alone, so that measuring the
// width moves nothing in the conversation.
function drawnOf(chart: TimeChart) {
  const groups = plotsOf(chart);
  const columns = chart.form === "columns";
  const slots = columns ? slotsOf(chart) : undefined;
  const moments = slots?.times ?? allTimes(chart);
  const moment = new Map(moments.map((at, i) => [at, i]));
  const times = timesOf(chart);
  // The value of each series at each moment.
  const values = chart.series.map((s, n) => new Map(s.values.map((v, i) => [slots ? slots.of(times[n][i]) : moment.get(times[n][i])!, v])));
  const high = groups.length > 1 ? 88 : 140;
  const plots = groups.map((own): Drawn => {
    const stacked = columns && own.length > 1;
    const tops = stacked ? [moments.map((_, i) => own.reduce((sum, n) => sum + (values[n].get(i) ?? 0), 0))] : own.map((n) => chart.series[n].values);
    const [lo, hi] = extent(tops);
    const { unit } = chart.series[own[0]];
    return { own, high, axis: chart.log ? logAxis(unit, lo, hi) : valueAxis(unit, lo, hi, groups.length > 1 ? 3 : 4, columns) };
  });
  return { plots, moments, times, values, slots };
}

type Whole = ReturnType<typeof drawnOf>;

// The closest of ascending places to x.
function closest(places: number[], x: number): number {
  let at = places.findIndex((p) => p >= x);
  if (at < 0) at = places.length - 1;
  return at > 0 && x - places[at - 1] < places[at] - x ? at - 1 : at;
}

function Stat({ name, text, note }: { name: string; text: string; note?: string }) {
  return (
    <span className="whitespace-nowrap">
      <span className="text-muted">{name}</span> <span className="tabular-nums">{text}</span>
      {note && <span className="text-muted"> ({note})</span>}
    </span>
  );
}

const FIGURES = "mb-1.5 text-[12.5px]";

// The figures of a plot's only series, with its name where the chart has others.
function Figures({ chart, n, at, start }: { chart: TimeChart; n: number; at: number[]; start: string }) {
  const s = chart.series[n];
  const most = s.values.indexOf(extent([s.values])[1]);
  return (
    <div className={`flex flex-wrap items-center gap-x-2.5 gap-y-0.5 ${FIGURES}`}>
      {chart.series.length > 1 && (
        <span className="flex max-w-full min-w-0 items-center gap-1.5 font-medium">
          <Key color={colorOf(n, s.rest)} line={chart.form === "line"} />
          <span className="truncate">
            <Name name={s.name} rest={s.rest} start={start} />
          </span>
        </span>
      )}
      {s.points > 1 && <Stat name={t("최대")} text={s.max} note={chart.series.length > 1 ? undefined : momentText(at[most], chart)} />}
      <Stat name={t("마지막")} text={s.last} />
      {s.points > 1 && <Stat name={t("최소")} text={s.min} />}
      {s.points > 1 && <Stat name={t("평균")} text={s.mean} />}
      {s.total && s.points > 1 && <Stat name={t("합계")} text={s.total} />}
    </div>
  );
}

function Legend({ chart, own, start }: { chart: TimeChart; own: number[]; start: string }) {
  const series: [number, ChartSeries][] = own.map((n) => [n, chart.series[n]]);
  const totals = series.every(([, s]) => s.total);
  const figure = "text-right wrap-normal tabular-nums";
  return (
    <div className={`grid grid-cols-[minmax(30%,1fr)_minmax(min-content,auto)_minmax(min-content,auto)] items-center gap-x-3 gap-y-0.5 ${FIGURES}`}>
      <span className="col-start-2 text-right text-[11px] text-muted">{totals ? t("합계") : t("최대")}</span>
      <span className="text-right text-[11px] text-muted">{t("마지막")}</span>
      {series.map(([n, s]) => (
        <Fragment key={n}>
          <span className="flex min-w-0 items-center gap-1.5">
            <Key color={colorOf(n, s.rest)} line={chart.form === "line"} />
            <span className="line-clamp-2 min-w-0 leading-tight">
              <Name name={s.name} rest={s.rest} start={start} />
            </span>
          </span>
          <span className={figure}>{totals ? s.total : s.max}</span>
          <span className={figure}>{s.last}</span>
        </Fragment>
      ))}
    </div>
  );
}

interface Spot {
  plot: number;
  i: number;
  top: number;
}

const spotIn = (box: HTMLElement, plot: number, i: number): Spot => ({ plot, i, top: coveredOf(box) });

// Lines or columns over time, in as many plots as their sizes and units take, all over the same times.
export function Plots({ chart, start }: { chart: TimeChart; start: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const measure = () => setWidth(box.current!.clientWidth);
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(box.current!);
    return () => resized.disconnect();
  }, []);
  const whole = useMemo(() => drawnOf(chart), [chart]);
  const { plots, moments, times, slots } = whole;
  const left = Math.max(...plots.flatMap((p) => p.axis.ticks.map((tick) => wordWidth(tick.text)))) + LABEL_ROOM;
  const wide = Math.max(1, width - left - RIGHT);
  const place = (at: number) => left + (slots ? (slots.of(at) + 0.5) / moments.length : chart.to > chart.from ? (at - chart.from) / (chart.to - chart.from) : 0.5) * wide;
  const places = moments.map(place);
  const ticks = width ? timeTicks(chart, { left, right: width, place, measure: wordWidth }, slots?.times) : [];
  const { spot, setSpot, pointing } = usePointed<Spot>((a, b) => a.i === b.i && a.plot === b.plot);
  const rows = spot ? readAt(chart, whole, spot.i, start) : [];
  const keys = (plot: number) => (e: KeyboardEvent<HTMLElement>) => {
    const i = spot?.i ?? (e.key === "ArrowLeft" ? moments.length : -1);
    if (e.key === "Escape" && spot) setSpot(undefined);
    else if (e.key === "ArrowLeft") setSpot(spotIn(e.currentTarget, plot, Math.max(0, i - 1)));
    else if (e.key === "ArrowRight") setSpot(spotIn(e.currentTarget, plot, Math.min(moments.length - 1, i + 1)));
    else return;
    e.preventDefault();
  };
  return (
    <div ref={box} className="space-y-2.5">
      {plots.map((p, plot) => {
        const last = plot === plots.length - 1;
        const height = TOP + p.high + (last ? TIMES : 4);
        return (
          <div key={plot}>
            {p.own.length > 1 ? <Legend chart={chart} own={p.own} start={start} /> : <Figures chart={chart} n={p.own[0]} at={times[p.own[0]]} start={start} />}
            <div
              className="relative rounded-sm select-none focus-visible:outline-2 focus-visible:outline-accent"
              style={{ height }}
              tabIndex={0}
              role="img"
              aria-label={p.own.map((n) => nameText(chart.series[n].name, chart.series[n].rest)).join(", ")}
              // A tap leaves the focus, and with it the keyboard, where it is.
              onMouseDown={(e) => e.preventDefault()}
              onKeyDown={keys(plot)}
              onBlur={() => setSpot(undefined)}
              {...pointing((e) => spotIn(e.currentTarget, plot, closest(places, e.clientX - e.currentTarget.getBoundingClientRect().left)))}
              data-chart-plot={plot}
            >
              {width > 0 && (
                <svg width={width} height={height} className="absolute inset-0 overflow-visible" aria-hidden>
                  <PlotMarks chart={chart} whole={whole} plot={p} left={left} right={width - RIGHT} places={places} place={place} spot={spot?.i} />
                  {last && ticks.map((tick, i) => <AxisText key={i} x={tick.x} y={TOP + p.high + 16} text={tick.text} />)}
                </svg>
              )}
              {spot?.plot === plot && (
                <Tip at={places[spot.i] / width} room={[places[spot.i], width - places[spot.i]]} title={momentText(moments[spot.i], chart)} rows={rows} line={chart.form === "line"} style={{ top: spot.top }} />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function AxisText({ x, y, text, end }: { x: number; y: number; text: string; end?: boolean }) {
  return (
    <text x={x} y={y} fontSize={FONT} fill="var(--muted)" textAnchor={end ? "end" : undefined} className="tabular-nums">
      {text}
    </text>
  );
}

const told = (v: number, unit: ChartUnit) => ({ text: valueText(v, unit), bare: unit.sign && unit.kind === "number" ? valueText(v, { kind: "number" }) : undefined });

// What each series says at a moment. Where only some of a series' points are here, the closest of them stands in.
function readAt(chart: TimeChart, { values, moments, times }: Whole, i: number, start: string): TipRow[] {
  const read = chart.series.flatMap((s, n) => {
    const near = s.points > s.values.length ? s.values[closest(times[n], moments[i])] : undefined;
    const value = values[n].get(i) ?? near;
    return value === undefined ? [] : [{ s, n, value }];
  });
  const rows: TipRow[] = read.map(({ s, n, value }) => ({ ...told(value, s.unit), ...(chart.series.length > 1 ? { name: nameText(s.name, s.rest, start), color: colorOf(n, s.rest) } : {}) }));
  if (chart.peak && read.length > 1) rows.push({ ...told(read.reduce((sum, r) => sum + r.value, 0), chart.series[0].unit), name: t("합계") });
  return rows;
}

interface MarksProps {
  chart: TimeChart;
  whole: Whole;
  plot: Drawn;
  left: number;
  right: number;
  places: number[];
  place: (at: number) => number;
  spot?: number;
}

function PlotMarks({ chart, whole, plot, left, right, places, place, spot }: MarksProps) {
  const { own, axis, high } = plot;
  const bottom = TOP + high;
  const scale = chart.log ? Math.log10 : (v: number) => v;
  const y = (v: number) => bottom - ((scale(v) - scale(axis.lo)) / (scale(axis.hi) - scale(axis.lo))) * high;
  const slot = (right - left) / places.length;
  const gap = Math.min(2, slot / 3);
  const thick = Math.min(COLUMN_MAX, slot - gap);
  const columns = chart.form === "columns";
  return (
    <>
      {columns && spot !== undefined && <rect x={places[spot] - Math.max(slot, 6) / 2} y={TOP} width={Math.max(slot, 6)} height={high} fill="var(--surface-2)" />}
      {axis.ticks.map((tick, i) => (
        <Fragment key={i}>
          <line x1={left} x2={right} y1={y(tick.at)} y2={y(tick.at)} stroke="var(--line)" />
          <AxisText x={left - LABEL_ROOM + 2} y={y(tick.at) + 4} text={tick.text} end />
        </Fragment>
      ))}
      {columns
        ? places.map((at, i) => {
            const stack = own.filter((n) => whole.values[n].get(i));
            let base = 0;
            return stack.map((n, k) => {
              const from = base;
              base += whole.values[n].get(i)!;
              const low = y(from) - (k && y(from) - y(base) > 4 ? 2 : 0);
              return <path key={`${i} ${n}`} d={columnPath(at - thick / 2, Math.min(y(base), low - 1), thick, low, k === stack.length - 1)} fill={colorOf(n, chart.series[n].rest)} />;
            });
          })
        : own.map((n) => {
            const s = chart.series[n];
            const { path, alone } = linePath(
              s.values.map((v, i) => [place(whole.times[n][i]), y(v)]),
              s.breaks,
            );
            return (
              <g key={n}>
                <path d={path} fill="none" stroke={colorOf(n, s.rest)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {alone.map((i) => (
                  <Dot key={i} x={place(whole.times[n][i])} y={y(s.values[i])} color={colorOf(n, s.rest)} />
                ))}
              </g>
            );
          })}
      {[...new Set(chart.marks?.map((m) => place(m.at)))].map((x) => (
        <line key={x} x1={x} x2={x} y1={0} y2={bottom} stroke="var(--text)" strokeOpacity={0.6} strokeWidth={1.5} strokeDasharray="5 3" />
      ))}
      {!columns && spot !== undefined && (
        <>
          <line x1={places[spot]} x2={places[spot]} y1={TOP} y2={bottom} stroke="var(--muted)" />
          {own.map((n) => {
            const v = whole.values[n].get(spot);
            return v !== undefined && <Dot key={n} x={places[spot]} y={y(v)} color={colorOf(n, chart.series[n].rest)} />;
          })}
        </>
      )}
    </>
  );
}

const Dot = ({ x, y, color }: { x: number; y: number; color: string }) => <circle cx={x} cy={y} r={5} fill={color} stroke="var(--surface)" strokeWidth={2} />;
