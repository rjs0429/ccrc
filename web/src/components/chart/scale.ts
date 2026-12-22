import type { ChartGrain, ChartInfo, ChartSeries, ChartUnit } from "../../../../broker/src/protocol.ts";
import { chartTime, num } from "../../i18n/format.ts";

export type TimeChart = Extract<ChartInfo, { series: ChartSeries[] }>;
export type BarChart = Exclude<ChartInfo, { series: ChartSeries[] }>;

type Scale = [size: number, sign: string];

const COUNTS: Scale[] = [
  [1e12, "T"],
  [1e9, "G"],
  [1e6, "M"],
  [1, ""],
];
// What numbers of each kind are written in, as in Claude Code's result.
const SCALES: Record<ChartUnit["kind"], Scale[]> = {
  seconds: [
    [86_400, "d"],
    [3600, "h"],
    [60, "min"],
    [1, "s"],
    [1e-3, "ms"],
    [1e-6, "µs"],
    [1e-9, "ns"],
  ],
  bytes: [
    [1e15, "PB"],
    [1e12, "TB"],
    [1e9, "GB"],
    [1e6, "MB"],
    [1e3, "kB"],
    [1, "B"],
  ],
  percent: [[1, "%"]],
  money: COUNTS.map(([size, sign]) => [size, sign === "G" ? "B" : sign]),
  number: COUNTS,
};

const written = (n: number, sign: string, unit: ChartUnit, most: number, least: number): string =>
  `${n < 0 ? "-" : ""}${unit.kind === "money" ? (unit.sign ?? "") : ""}${num(Math.abs(n), most, least)}${sign}`;

// A value on its own, in full where the result rounds it.
export function valueText(v: number, unit: ChartUnit): string {
  const size = Math.abs(v);
  const counted = unit.kind === "money" || unit.kind === "number";
  const [by, sign] = SCALES[unit.kind].find(([s]) => (counted && size < 1e12 ? s === 1 : size ? s <= size : s === 1)) ?? SCALES[unit.kind].at(-1)!;
  const n = size / by;
  const cents = unit.kind === "money" && !Number.isInteger(n) ? 2 : 0;
  const most = (n >= 1 && cents) || (n >= 100 ? 1 : n >= 10 ? 2 : n >= 1 || !n ? 3 : Math.min(20, 3 - Math.floor(Math.log10(n))));
  return `${written(v / by, sign, unit, most, cents)}${unit.kind === "number" && unit.sign ? ` ${unit.sign}` : ""}`;
}

export interface Axis {
  lo: number;
  hi: number;
  ticks: { at: number; text: string }[];
}

const CLOCK_STEPS: Record<string, number[]> = { min: [1, 2, 5, 10, 15, 20, 30], h: [1, 2, 3, 4, 6, 12, 24] };

function roundStep(least: number, sign: string): number {
  const own = least > 1 ? CLOCK_STEPS[sign]?.find((s) => s >= least) : undefined;
  if (own) return own;
  const ten = 10 ** Math.floor(Math.log10(least));
  return ten * ([1, 2, 5].find((n) => n * ten >= least * 0.999999) ?? 10);
}

// The values an axis runs over, from round number to round number, in about as many steps as asked. Columns stand on
// zero; lines start from it where their values come near it, and percentages run over the whole of 100.
export function valueAxis(unit: ChartUnit, lo: number, hi: number, steps: number, zero: boolean): Axis {
  if (zero || lo === hi) [lo, hi] = [Math.min(0, lo), Math.max(0, hi)];
  else if (unit.kind === "percent" && lo >= 0 && hi <= 100) [lo, hi] = [0, 100];
  else if (lo > 0 && lo * 3 <= hi) lo = 0;
  else if (hi < 0 && hi * 3 >= lo) hi = 0;
  if (lo === hi) [hi, steps] = [1, 1];
  const none = unit.kind === "percent" ? "0%" : "0";
  const scales = SCALES[unit.kind];
  const largest = scales.findIndex(([size]) => size <= Math.max(-lo, hi));
  let [by, sign] = scales.at(largest)!;
  let step = roundStep((hi - lo) / by / steps, sign);
  // Values close together for their size take a smaller unit rather than many decimals.
  for (let i = largest + 1; step < 0.01 && largest >= 0 && i < scales.length; i++) {
    [by, sign] = scales[i];
    step = roundStep((hi - lo) / by / steps, sign);
  }
  const first = Math.floor(lo / by / step + 1e-9);
  const last = Math.ceil(hi / by / step - 1e-9);
  const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  const least = Math.min(20, unit.kind === "money" && by === 1 && decimals ? Math.max(2, decimals) : decimals);
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => {
    const n = (first + i) * step;
    return { at: n * by, text: first + i ? written(n, sign, unit, least, least) : none };
  });
  return { lo: first * step * by, hi: last * step * by, ticks };
}

// An axis for a log scale, whole powers of ten apart.
export function logAxis(unit: ChartUnit, lo: number, hi: number): Axis {
  const first = Math.floor(Math.log10(lo) + 1e-9);
  const last = Math.max(first + 1, Math.ceil(Math.log10(hi) - 1e-9));
  const every = Math.ceil((last - first) / 5);
  const scales = unit.kind === "seconds" ? SCALES.seconds.filter(([size]) => size <= 1) : SCALES[unit.kind];
  const ticks: Axis["ticks"] = [];
  for (let p = first; p <= last; p += every) {
    const at = 10 ** p;
    const [by, sign] = scales.find(([size]) => size <= at * 1.000001) ?? scales.at(-1)!;
    ticks.push({ at, text: written(at / by, sign, unit, Math.min(20, Math.max(0, -p)), 0) });
  }
  return { lo: 10 ** first, hi: 10 ** last, ticks };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GRAINS: ChartGrain[] = ["year", "month", "day", "minute", "second"];

// Steps along a time axis: in ms for a time of day, else in days, months or years.
const STEPS: [ChartGrain, number[]][] = [
  ["second", [1000, 2000, 5000, 10_000, 15_000, 30_000]],
  ["minute", [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720].map((n) => n * MINUTE)],
  ["day", [1, 2, 7, 14]],
  ["month", [1, 2, 3, 6]],
  ["year", [1, 2, 5, 10, 20, 50, 100, 1000]],
];
const TICKS_MAX = 40;

const monthOf = (ms: number): number => new Date(ms).getUTCFullYear() * 12 + new Date(ms).getUTCMonth();
const monthStart = (month: number): number => Date.UTC(1970, month - 1970 * 12);

function timesAt(from: number, to: number, unit: ChartGrain, n: number): number[] {
  const found: number[] = [];
  const upTo = (at: (i: number) => number) => {
    for (let i = 0; at(i) <= to && found.length <= TICKS_MAX; i++) found.push(at(i));
  };
  if (unit === "month" || unit === "year") {
    const months = unit === "year" ? n * 12 : n;
    const first = Math.ceil((monthOf(from - 1) + 1) / months) * months;
    upTo((i) => monthStart(first + i * months));
  } else if (unit === "day") {
    const first = Math.ceil(from / DAY) * DAY;
    upTo((i) => first + i * n * DAY);
  } else {
    const first = Math.ceil(from / n) * n;
    upTo((i) => first + i * n);
  }
  return found;
}

function tickText(at: number, unit: ChartGrain): string {
  if (unit === "day" || (at % DAY === 0 && (unit === "minute" || unit === "second"))) return chartTime(at, "month", "day");
  if (unit === "month" && monthOf(at) % 12 === 0) return chartTime(at, "year", "year");
  return chartTime(at, unit === "second" ? "minute" : unit, unit);
}

export interface Tick {
  // Where the words start.
  x: number;
  text: string;
}

const TICK_ROOM = 10;

// Where a time axis is drawn, and how wide its words come out.
export interface Room {
  left: number;
  right: number;
  place: (at: number) => number;
  measure: (text: string) => number;
}

// Words centred at their places but kept inside the axis; undefined when two of them come too close.
function placed(times: number[], text: (at: number) => string, { left, right, place, measure }: Room): Tick[] | undefined {
  let end = -Infinity;
  const ticks: Tick[] = [];
  for (const time of times) {
    const words = text(time);
    const wide = measure(words);
    const x = Math.max(left, Math.min(place(time) - wide / 2, right - wide));
    if (x < end + TICK_ROOM) return undefined;
    end = x + wide;
    ticks.push({ x, text: words });
  }
  return ticks;
}

// The times written along an axis: the closest round ones whose words fit side by side, or else as many of the chart's own
// as do. Columns are written under with their own times only.
export function timeTicks({ from, to, grain }: TimeChart, room: Room, columns?: number[]): Tick[] {
  const own = columns && new Set(columns);
  for (const [unit, sizes] of STEPS) {
    if (GRAINS.indexOf(unit) > GRAINS.indexOf(grain)) continue;
    for (const n of sizes) {
      const times = timesAt(from, to, unit, n);
      if (times.length < 2) break;
      if (times.length > TICKS_MAX || (own && !times.every((at) => own.has(at)))) continue;
      const ticks = placed(times, (at) => tickText(at, unit), room);
      if (ticks) return ticks;
    }
  }
  const text = (at: number) => tickText(at, grain);
  const rest = columns ?? (text(from) === text(to) ? [from] : [from, to]);
  for (let every = 1; ; every++) {
    const ticks = placed(
      rest.filter((_, i) => i % every === 0),
      text,
      room,
    );
    if (ticks) return ticks;
  }
}

// When each series has its values.
export function timesOf(chart: TimeChart): number[][] {
  let at: number[] = [];
  return chart.series.map((s) => (at = s.at ?? at));
}

export const allTimes = (chart: TimeChart): number[] => [...new Set(timesOf(chart).flat())].sort((a, b) => a - b);

const SLOTS_MAX = 500;
const SLOT_SLACK = 0.1;

// The places of columns, an even run of times with those that have no column among them, and the place whose period
// holds a time.
export function slotsOf(chart: TimeChart): { times: number[]; of: (at: number) => number } {
  const all = allTimes(chart);
  const months = chart.grain === "month" || chart.grain === "year";
  const count = months ? monthOf : (at: number) => at;
  const start = count(chart.from);
  const step = all.length > 1 ? Math.min(...all.slice(1).map((at, i) => count(at) - count(all[i]))) : 1;
  const steps = (at: number) => (count(at) - start) / step + SLOT_SLACK;
  const of = (at: number) => Math.floor(steps(at));
  const even = step > 0 && of(chart.to) < SLOTS_MAX && all.every((at) => steps(at) - of(at) < 2 * SLOT_SLACK);
  if (!even) return { times: all, of: (at) => all.filter((t) => t <= at).length - 1 };
  return { times: Array.from({ length: of(chart.to) + 1 }, (_, i) => (months ? monthStart(start + i * step) : start + i * step)), of };
}

const sizeOf = (s: ChartSeries): number => s.values.reduce((most, v) => Math.max(most, Math.abs(v)), 0);

// The series each plot of a chart shows: columns that stack share one, others have one each; lines share one where they
// have a unit in common and none is much larger than another.
export function plotsOf(chart: TimeChart): number[][] {
  if (chart.form === "columns") return chart.peak ? [chart.series.map((_, n) => n)] : chart.series.map((_, n) => [n]);
  const plots: { unit: string; most: number; own: number[] }[] = [];
  const order = chart.series.map((_, n) => n).sort((a, b) => sizeOf(chart.series[b]) - sizeOf(chart.series[a]) || a - b);
  for (const n of order) {
    const { unit } = chart.series[n];
    const key = `${unit.kind} ${unit.sign ?? ""}`;
    const size = sizeOf(chart.series[n]);
    const plot = plots.find((p) => p.unit === key && (chart.log || !size || size * 10 >= p.most));
    if (plot) plot.own.push(n);
    else plots.push({ unit: key, most: size, own: [n] });
  }
  return plots.map((p) => p.own.sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]);
}

export const extent = (lists: number[][]): [lo: number, hi: number] => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const list of lists) for (const v of list) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
  return [lo, hi];
};

// The one scale that small lines side by side are drawn on.
export function sparkAxis(chart: TimeChart): Axis {
  const [lo, hi] = extent(chart.series.map((s) => s.values));
  return valueAxis(chart.series[0].unit, lo, hi, 4, false);
}

// A line through points, lifted before each of breaks, and the points with none beside them on it.
export function linePath(points: [x: number, y: number][], breaks: number[] = []): { path: string; alone: number[] } {
  const lifted = new Set([0, ...breaks]);
  const path = points.map(([x, y], i) => `${lifted.has(i) ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
  return { path, alone: points.flatMap((_, i) => (lifted.has(i) && (i + 1 === points.length || lifted.has(i + 1)) ? [i] : [])) };
}

// A column from the bottom up, its top corners rounded where it ends.
export function columnPath(x: number, top: number, wide: number, bottom: number, round: boolean): string {
  const r = round ? Math.min(4, wide / 2, bottom - top) : 0;
  const right = x + wide;
  return `M${x} ${bottom}V${top + r}Q${x} ${top} ${x + r} ${top}H${right - r}Q${right} ${top} ${right} ${top + r}V${bottom}Z`;
}
