import type { ChartBar, ChartGrain, ChartInfo, ChartSeries, ChartUnit } from "../protocol.ts";

// Claude Code's chart tool draws on Claude Code's own screens only and answers Claude with text: a head, a line for each
// bar, part or series, the marks and the notes. The chart is made from that text; the points of a series, which the text
// only sums up, come from the rows the call was given, when they agree with what it says of them.

// Claude Code charts no result as long as this.
export const CHART_DATA_MAX = 64 * 1024;

// The chart tool writes neither more nor longer lines, marks no more times and cuts a name in no more places.
const HEAD_MAX = 8000;
const LINES_MAX = 60;
const LINE_MAX = 1000;
const MARKS_MAX = 12;
const CUTS_MAX = 3;

const TITLE_MAX = 200;
const NOTE_MAX = 300;
const NOTES_MAX = 6;
const NAMES_MAX = 8;
const POINTS_MAX = 1200;
const SERIES_POINTS = { least: 40, most: 400 };
const JSON_DEPTH = 4;
// With more columns than this left unnamed, a call leaves more than one way to read its rows.
const OPEN_COLUMNS = 3;
const DAY = 86_400_000;

type Row = Record<string, unknown>;
type Bars = Extract<ChartInfo, { bars: ChartBar[] }>;
type Timed = Extract<ChartInfo, { series: ChartSeries[] }>;

const isRow = (v: unknown): v is Row => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strings = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((n): n is string => typeof n === "string" && n !== "");
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);
// A name as the result writes it, but for the lines and the length it cuts.
const text = (v: unknown): string => (v === null || v === undefined ? "" : String(v).replace(/[^\S\n]+/g, " ").trim());

const FORMS: Record<string, ChartInfo["form"]> = { "line chart": "line", "column chart": "columns", "bar chart": "bars", "share bar": "share", sparklines: "sparks" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// How a head writes the first time of its range: "Dec 22 2026 10:00", "Dec 1 2026", "Sep 2026", "2022".
const GRAINS: [ChartGrain, RegExp][] = [
  ["second", / \d\d:\d\d:\d\d/],
  ["minute", / \d\d:\d\d/],
  ["day", /^[A-Z][a-z]{2} \d{1,2} \d{4}/],
  ["month", /^[A-Z][a-z]{2} \d{4}/],
];

interface Told {
  form: ChartInfo["form"];
  title: string;
  measure: string;
  grain: ChartGrain;
  zone?: string;
  log: boolean;
  peak?: string;
  lines: string[];
  marks: { at: string; label: string }[];
  notes: string[];
}

// The result's text in its parts. The head gives its facts between dots, the ones it may leave out last.
function read(result: string): Told | undefined {
  const [head, ...body] = result.split("\n");
  const word = Object.keys(FORMS).find((f) => head.startsWith(`${f} `));
  const values = body.filter((l) => l.startsWith("- "));
  if (!word || head.length > HEAD_MAX || values.length > LINES_MAX || values.some((l) => l.length > LINE_MAX)) return undefined;
  const [, title = "", rest] = /^(?: "(.*?)")?((?: · .*)?)$/.exec(head.slice(word.length)) ?? [];
  if (rest === undefined) return undefined;
  const facts = rest.split(" · ").slice(1);
  const told: Told = { form: FORMS[word], title, measure: "", grain: "year", log: false, lines: values.map((l) => l.slice(2)), marks: [], notes: [] };
  for (let fact = facts.at(-1); fact !== undefined; fact = facts.at(-1)) {
    const peak = /^total max (.+) at .+$/.exec(fact);
    if (peak) told.peak = peak[1];
    else if (fact === "log scale") told.log = true;
    else if (fact.startsWith("rows combined by ")) told.notes.push(fact);
    else if (!/^(from|each from) /.test(fact)) break;
    facts.pop();
  }
  if (told.form !== "bars" && told.form !== "share") {
    const range = facts.pop() ?? "";
    const last = / ([A-Za-z][\w+-]*(?:\/[\w+-]+)*)$/.exec(range)?.[1];
    if (last && !MONTHS.includes(last)) told.zone = last;
    told.grain = GRAINS.find(([, written]) => written.test(range))?.[0] ?? "year";
  }
  told.measure = facts.join(" · ");
  for (const line of body) {
    const mark = /^mark at (.+?)(?:: (.*))?$/.exec(line);
    if (line.startsWith("note: ")) told.notes.push(line.slice(6));
    else if (mark && told.marks.length < MARKS_MAX) told.marks.push({ at: mark[1], label: mark[2] ?? "" });
  }
  return told;
}

const SECONDS: Record<string, number> = { ns: 1e-9, µs: 1e-6, ms: 1e-3, s: 1, min: 60, h: 3600, d: 86_400 };
const BYTES: Record<string, number> = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, PB: 1e15, EB: 1e18 };
const COUNTS: Record<string, number> = { "": 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18 };
const MONEY: Record<string, number> = { ...COUNTS, B: 1e9 };
const BINARY = [1, 2, 3, 4, 5].map((n) => 1024 ** n);

// A number as the result writes it, rounded to the last digit shown; slack: how far the exact one may be from it. Zero
// comes without a unit.
interface Figure {
  value: number;
  slack: number;
  unit?: ChartUnit;
}

function figure(written: string): Figure | undefined {
  const m = /^([-−]?)([$€£¥]?)([-−]?)(\d[\d,]*)(\.\d+)?(?:e([-+]?\d+))?([^\d\s]*)(?: ([^·]+))?$/.exec(written);
  if (!m) return undefined;
  const [, before, sign, inside, whole, fraction = "", power = "0", suffix, counted] = m;
  if (written === "0") return { value: 0, slack: 0 };
  const [unit, scales]: [ChartUnit, Record<string, number>] = sign
    ? [{ kind: "money", sign }, MONEY]
    : counted
      ? [{ kind: "number", sign: counted }, COUNTS]
      : suffix === "%"
        ? [{ kind: "percent" }, { "%": 1 }]
        : Object.hasOwn(SECONDS, suffix)
          ? [{ kind: "seconds" }, SECONDS]
          : Object.hasOwn(BYTES, suffix)
            ? [{ kind: "bytes" }, BYTES]
            : [{ kind: "number" }, COUNTS];
  if (!Object.hasOwn(scales, suffix)) return undefined;
  const scale = scales[suffix] * 10 ** Number(power);
  const value = Number(whole.replaceAll(",", "") + fraction) * scale;
  if (!Number.isFinite(value)) return undefined;
  return { value: before || inside ? -value : value, slack: 0.501 * 10 ** -Math.max(0, fraction.length - 1) * scale, unit };
}

// The unit the figures share; undefined when they have more than one.
function unitOf(figures: Figure[]): ChartUnit | undefined {
  const units = figures.flatMap((f) => f.unit ?? []);
  return units.every((u) => u.kind === units[0].kind && u.sign === units[0].sign) ? (units[0] ?? { kind: "number" }) : undefined;
}

const agrees = (value: number, f: Figure): boolean => Number.isFinite(value) && Math.abs(value - f.value) <= f.slack + Math.abs(value) * 1e-9;

// A cell's number, and what its own unit multiplies it by when it has one ("1.2 GB", "5 min", "1.5k").
interface Cell {
  n: number;
  scale?: number;
}

const OWN = new Map<string, number>([
  ...Object.entries({ ...SECONDS, us: 1e-6, μs: 1e-6, hr: 3600, b: 1, k: 1e3, "%": 1 }),
  ...["k", "m", "g", "t", "p"].flatMap((p, n): [string, number][] => [[`${p}b`, 1000 ** (n + 1)], [`${p}ib`, BINARY[n]], [`${p}i`, BINARY[n]]]),
]);

function cell(v: unknown): Cell | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? { n: v } : undefined;
  const m = /^([-+−(]?)([$€£¥]?)(?=\.?\d)((?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:e[-+]?\d+)?)\s?([^\d\s)]*)\)?$/i.exec(str(v).trim());
  if (!m) {
    const parts = /^(?=\d)(?:(\d+)d ?)?(?:(\d+)h ?)?(?:(\d+)m ?)?(?:(\d+(?:\.\d+)?)s)?$/.exec(str(v).trim());
    return parts ? { n: [86_400, 3600, 60, 1].reduce((sum, each, i) => sum + each * Number(parts[i + 1] ?? 0), 0), scale: 1 } : undefined;
  }
  const [, sign, currency, digits, unit] = m;
  const n = Number(digits.replaceAll(",", ""));
  const scale = currency && unit === "B" ? MONEY.B : /^[MGTP]$/.test(unit) ? COUNTS[unit] : OWN.get(unit.toLowerCase());
  return { n: sign === "" || sign === "+" ? n : -n, scale };
}

const CLOCK = String.raw`(?<h>\d\d):(?<min>\d\d)(?::(?<s>\d\d)(?<part>\.\d+)?)?(?:\s?(?<zone>Z|UTC|GMT|[-+]\d\d(?::?\d\d)?)(?: UTC)?)?`;
const TIMES = [
  new RegExp(String.raw`^(?<y>\d{4})(?:[-/](?<mon>\d\d)(?:[-/](?<d>\d\d)(?:[T ]${CLOCK})?)?)?$`),
  /^(?<y>\d{4})(?<mon>\d\d)(?<d>\d\d)T(?<h>\d\d)(?<min>\d\d)(?<s>\d\d)(?<zone>Z)$/,
  new RegExp(String.raw`^(?:[A-Z][a-z]{2}, )?(?<d>\d{1,2}) (?<name>[A-Z][a-z]+) (?<y>\d{4})(?: ${CLOCK})?$`),
  new RegExp(String.raw`^(?<name>[A-Z][a-z]+) (?<d>\d{1,2}), (?<y>\d{4})(?: ${CLOCK})?$`),
];

// The time a cell gives, in ms: a moment where it names a zone or counts from the epoch, else what a clock shows then, as
// if in UTC.
function time(v: unknown): { ms: number; moment: boolean } | undefined {
  const written = typeof v === "number" ? String(v) : str(v).trim();
  if (/^\d{9,}(\.\d+)?$/.test(written)) {
    const n = Number(written);
    return { ms: n < 1e11 ? n * 1000 : n < 1e14 ? n : n < 1e17 ? n / 1e3 : n / 1e6, moment: true };
  }
  const week = /^(\d{4})-W(\d\d)$/.exec(written);
  if (week) {
    const fourth = new Date(Date.UTC(Number(week[1]), 0, 4));
    return { ms: fourth.getTime() + (Number(week[2]) * 7 - 7 - ((fourth.getUTCDay() + 6) % 7)) * DAY, moment: false };
  }
  for (const pattern of TIMES) {
    const g = pattern.exec(written)?.groups;
    if (!g) continue;
    const month = g.name ? MONTHS.indexOf(g.name.slice(0, 3)) : Number(g.mon ?? 1) - 1;
    if (month < 0) return undefined;
    const ms = Date.UTC(Number(g.y), month, Number(g.d ?? 1), Number(g.h ?? 0), Number(g.min ?? 0), Number(g.s ?? 0)) + Math.round(Number(g.part ?? 0) * 1000);
    const offset = /^([-+])(\d\d):?(\d\d)?$/.exec(g.zone ?? "");
    const ahead = offset ? (Number(offset[2]) * 60 + Number(offset[3] ?? 0)) * (offset[1] === "-" ? -60_000 : 60_000) : 0;
    return { ms: ms - ahead, moment: g.zone !== undefined };
  }
  return undefined;
}

// What a cell's time shows on the chart's clock, in the zone its head names.
type Clock = (v: unknown) => number | undefined;

function clockIn(zone = "UTC"): Clock | undefined {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  } catch {
    return undefined;
  }
  // Every zone's offset from UTC holds over each quarter of an hour.
  const offsets = new Map<number, number>();
  return (v) => {
    const t = time(v);
    if (!t || !Number.isFinite(t.ms) || Math.abs(t.ms) > 8.64e15) return undefined;
    if (!t.moment) return t.ms;
    const quarter = Math.floor(t.ms / 900_000) * 900_000;
    let offset = offsets.get(quarter);
    if (offset === undefined) {
      const p = Object.fromEntries(format.formatToParts(quarter).map((x) => [x.type, Number(x.value)]));
      offsets.set(quarter, (offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - quarter));
    }
    return t.ms + offset;
  };
}

// Whether a time as the result writes it ("19:20", "Dec 7", "Sep 2026") is that of ms, as far as it says.
function tells(written: string, ms: number): boolean {
  const day = new Date(ms);
  const iso = day.toISOString();
  return written.split(" ").every((word) => {
    if (word.includes(":")) return iso.slice(11).startsWith(word);
    if (/^\d{4}$/.test(word)) return day.getUTCFullYear() === Number(word);
    if (/^\d{1,2}$/.test(word)) return day.getUTCDate() === Number(word);
    return !MONTHS.includes(word) || day.getUTCMonth() === MONTHS.indexOf(word);
  });
}

// A row's cell by its column, which names a field inside another with a dot.
function at(row: Row, column: string): unknown {
  if (Object.hasOwn(row, column)) return row[column];
  return column.split(".").reduce<unknown>((v, key) => (isRow(v) && Object.hasOwn(v, key) ? v[key] : undefined), row);
}

const named = (columns: string[], cells: unknown[]): Row => Object.fromEntries(cells.slice(0, columns.length).map((c, i) => [columns[i], c]));

// The lists of records in a JSON value, the outermost first; columns beside rows make one too, and so do lists of one
// length, each a column.
function records(value: unknown): Row[][] {
  const found: Row[][] = [];
  let level = [value];
  for (let depth = 0; depth < JSON_DEPTH && level.length; depth++) {
    const inner: unknown[] = [];
    for (const v of level) {
      if (Array.isArray(v) && v.some(isRow)) found.push(v.filter(isRow));
      if (!isRow(v)) continue;
      const { columns, rows } = v;
      if (Array.isArray(columns) && Array.isArray(rows)) {
        const head = columns.map((c) => text(isRow(c) ? c.name : c));
        found.push(rows.filter(Array.isArray).map((r) => named(head, r)));
      }
      const lists = Object.entries(v).filter((e): e is [string, unknown[]] => Array.isArray(e[1]) && e[1].every((x) => x === null || typeof x !== "object"));
      const longest = lists.reduce((most, [, list]) => Math.max(most, list.length), 0);
      const even = lists.filter(([, list]) => list.length === longest);
      if (even.length > 1) found.push(even[0][1].map((_, i) => Object.fromEntries(even.map(([name, list]) => [name, list[i]]))));
      inner.push(...Object.values(v));
    }
    level = inner;
  }
  return found.filter((rows) => rows.length);
}

function separated(table: string, by: string): string[][] {
  const lines: string[][] = [[]];
  let i = 0;
  while (i < table.length) {
    while (table[i] === " ") i++;
    let value = "";
    if (table[i] === '"') {
      for (i++; i < table.length && !(table[i] === '"' && table[i + 1] !== '"'); i++) {
        if (table[i] === '"') i++;
        value += table[i];
      }
      i++;
    }
    const from = i;
    while (i < table.length && table[i] !== by && table[i] !== "\n") i++;
    lines.at(-1)!.push((value + table.slice(from, i)).trim());
    if (table[i] === "\n") lines.push([]);
    else if (i === table.length - 1) lines.at(-1)!.push("");
    i++;
  }
  return lines;
}

// The rows under the first line that names every column asked for, up to an empty line or one of words that is no row. A
// table without a header is asked for by its columns' places.
function under(lines: string[][], columns: string[]): Row[] {
  const placed = columns.length > 0 && columns.every((c) => /^column \d+$/.test(c));
  const top = placed ? lines.findIndex((cells) => cells.length > 1) : lines.findIndex((cells) => columns.every((c) => cells.includes(c)));
  if (top < 0) return [];
  const below: string[][] = [];
  for (const cells of lines.slice(placed ? top : top + 1)) {
    const whole = cells.join("");
    if (cells.length > 1) below.push(cells);
    else if (below.length && (!whole || /[\p{L}\p{N}]/u.test(whole))) break;
  }
  const rows = below.filter((cells) => !cells.every((c) => /^[-+=:]*$/.test(c)));
  if (!rows.length) return [];
  const head = placed ? rows[0].map((_, i) => `column ${i + 1}`) : lines[top];
  // Rows may begin with a number or a name that the header has no word for.
  const extra = !placed && rows.every((cells) => cells.length === head.length + 1) ? 1 : 0;
  return rows.filter((cells) => cells.length === head.length + extra).map((cells) => named(head, cells.slice(extra)));
}

// The tables in a call's data, as records or a text, each way it can be split. Other lines may stand
// around a text's JSON, or between its lines of JSON.
function* tables(data: unknown, columns: string[]): Generator<Row[]> {
  if (typeof data !== "string") return yield* records(data);
  const table = data.replaceAll("\r\n", "\n").replace(/\x1b\[[\d;]*m/g, "");
  const from = table.search(/^[ \t]*[[{]/m);
  if (from >= 0) {
    const json = table.slice(from);
    const whole = json.slice(0, Math.max(json.lastIndexOf("]"), json.lastIndexOf("}")) + 1);
    const each = () => json.split("\n").filter((l) => /^\s*[[{]/.test(l)).map((l) => JSON.parse(l));
    for (const parse of [() => [JSON.parse(whole)], () => ((all) => [all, ...all])(each())]) {
      try {
        for (const value of parse()) yield* records(value);
        break;
      } catch {}
    }
  }
  const lines = table.split("\n").map((l) => l.trim());
  // Bars stand around the cells of a table when all its lines begin with one.
  const framed = lines.every((l) => !l.includes("|") || l.startsWith("|"));
  const ways = [
    () => (table.includes("|") ? lines.map((l) => (framed ? l.replace(/^\||\|$/g, "") : l).split("|").map((c) => c.trim())) : []),
    ...[",", "\t", ";"].map((by) => () => separated(table, by)),
    () => lines.map((l) => l.split(/\s{2,}/)),
    () => lines.map((l) => l.split(/\s+/)),
  ];
  for (const way of ways) {
    const rows = under(way(), columns);
    if (rows.length) yield rows;
  }
}

// How a call reads its rows: the column along the chart, the value columns, and those that split the rows into series.
interface Reading {
  x: string;
  ys: string[];
  by: string[];
}

// A call may leave columns out where its rows allow one reading only; which one that is shows in what agrees.
function readings(rows: Row[], input: Row, ys: string[], timed: boolean): Reading[] {
  const by = strings(input.by);
  const x = str(input.x);
  const given = x && strings(input.y).length ? [{ x, ys, by }] : [];
  if (given.length && (!timed || by.length || str(input.combine))) return given;
  const open = Object.keys(rows[0]).filter((c) => c !== x && !ys.includes(c) && !by.includes(c));
  if (open.length > OPEN_COLUMNS) return given;
  const xs = x ? [x] : open.filter((c) => !timed || rows.some((r) => time(at(r, c))));
  return xs.flatMap((c) => [[], ...open.filter((o) => o !== c).map((o) => [o])].map((more) => ({ x: c, ys, by: [...by, ...more] })));
}

const nameIn = (row: Row, column: string): string => text(at(row, column)) || `no ${column}`;

// A column with one value for all the rows tells none of them apart.
const telling = (rows: Row[], by: string[]): string[] => by.filter((b) => new Set(rows.map((row) => nameIn(row, b))).size > 1);

// What tells a row's value in the column y from the others at the same x, by the columns that do.
const seriesIn = (row: Row, y: string, ys: string[], by: string[]): string => [...by.map((b) => nameIn(row, b)), ...(ys.length > 1 || !by.length ? [y] : [])].join(" ");

// The one of own that a name in the result stands for: it cuts a long name in the middle, and after its first line.
function meant(name: string, own: string[]): string | undefined {
  if (own.includes(name)) return name;
  const [start, ...rest] = name.split("…");
  const fits = rest.length && rest.length <= CUTS_MAX ? own.filter((o) => o.startsWith(start) && o.endsWith(rest.at(-1)!) && rest.every((part) => o.includes(part))) : [];
  return fits.length === 1 ? fits[0] : undefined;
}

type Combine = (values: number[]) => number;
const COMBINE: Record<string, Combine> = {
  sum: (v) => v.reduce((a, b) => a + b, 0),
  mean: (v) => v.reduce((a, b) => a + b, 0) / v.length,
  max: (v) => v.reduce((a, b) => Math.max(a, b), -Infinity),
  min: (v) => v.reduce((a, b) => Math.min(a, b), Infinity),
};

// The facts after a series' name hold no dot, and none is long.
const SERIES = /^(?<name>.*): (?:max (?<max>[^·]{1,80}?) at (?<at>[^·]{1,40}) · )?last (?<last>[^·]{1,80})(?: · min (?<min>[^·]{1,80}) · mean (?<mean>[^·]{1,80}))?(?: · total (?<total>[^·]{1,80}))? · (?<points>[\d,]+) points?$/;
// The series or parts past the largest, drawn as one.
const REST = /^\d+ others$/;

type Points = [at: number, value: number][];

// The points of a series in time order, when they agree with every number its line gives.
function pointsOf(line: Record<string, string | undefined>, unit: ChartUnit, cells: Map<number, Cell[]>, combine: Combine | undefined, log: boolean): Points | undefined {
  const scales = unit.kind === "seconds" ? Object.values(SECONDS) : unit.kind === "bytes" ? [...Object.values(BYTES), ...BINARY] : Object.values(COUNTS);
  const sorted = [...cells].sort((a, b) => a[0] - b[0]);
  for (const scale of scales) {
    const points = sorted
      .filter(([, list]) => list.length)
      .map(([t, list]): Points[number] => {
        const values = list.map((c) => c.n * (c.scale ?? scale));
        return [t, values.length === 1 ? values[0] : combine ? combine(values) : NaN];
      })
      .filter(([, v]) => !log || !(v <= 0));
    const values = points.map(([, v]) => v);
    if (values.length !== Number(line.points!.replaceAll(",", ""))) continue;
    const found = { max: COMBINE.max(values), last: values.at(-1)!, min: COMBINE.min(values), mean: COMBINE.mean(values), total: COMBINE.sum(values) };
    if (!Object.entries(found).every(([key, v]) => line[key] === undefined || agrees(v, figure(line[key]!)!))) continue;
    if (!line.max || points.some(([t, v]) => agrees(v, figure(line.max!)!) && tells(line.at!, t))) return points;
  }
  return undefined;
}

// Which values stand for more than max of them: the first, the last, and the smallest and largest of each stretch.
function sample(values: number[], max: number): number[] {
  if (values.length <= max) return values.map((_, i) => i);
  const kept = new Set([0]);
  const stretches = (max - 2) >> 1;
  const each = (values.length - 2) / stretches;
  for (let n = 0; n < stretches; n++) {
    let low = 1 + Math.floor(n * each);
    let high = low;
    for (let i = low; i < 1 + Math.floor((n + 1) * each); i++) {
      if (values[i] < values[low]) low = i;
      if (values[i] > values[high]) high = i;
    }
    kept.add(Math.min(low, high)).add(Math.max(low, high));
  }
  return [...kept.add(values.length - 1)];
}

// Which of a steady series' times come after ones it leaves out. In a steady series most intervals are one length and the
// others whole ones of it, by the clock or by the calendar's months; one of working days leaves no weekend out.
function skips(times: number[]): boolean[] {
  const days = times.map((t) => new Date(t));
  const monthly = days.every((d) => d.getUTCDate() === days[0].getUTCDate() && d.getTime() % DAY === times[0] % DAY);
  for (const scale of monthly ? [times, days.map((d) => d.getUTCFullYear() * 12 + d.getUTCMonth())] : [times]) {
    const steps = scale.slice(1).map((t, i) => t - scale[i]);
    const one = [...steps].sort((a, b) => a - b)[steps.length >> 1];
    if (steps.filter((s) => s === one).length * 2 <= steps.length || steps.some((s) => s % one !== 0)) continue;
    const weekends = steps.map((s, i) => (scale === times && one === DAY && days[i + 1].getUTCDay() < days[i].getUTCDay() ? Math.ceil(s / (7 * DAY)) : 0));
    const working = days.every((d) => d.getUTCDay() % 6 !== 0) && weekends.filter((n) => n > 0).length > 1;
    return [false, ...steps.map((s, i) => s / one - (working ? 2 * weekends[i] : 0) > 1)];
  }
  return times.map(() => false);
}

// The points a series' line does not run to: those after a time that has no value or is left out.
function openings(times: number[], points: Points): number[] {
  const after = skips(times);
  const places = new Map(points.map(([t], n) => [t, n]));
  const found: number[] = [];
  let open = false;
  times.forEach((t, i) => {
    const n = places.get(t);
    open ||= after[i] || n === undefined;
    if (n === undefined) return;
    if (open && n > 0) found.push(n);
    open = false;
  });
  return found;
}

function timed(told: Told, input: Row, rows: Row[], r: Reading, clock: Clock): Timed | undefined {
  const lines = told.lines.map((l) => SERIES.exec(l)?.groups);
  if (!lines.length || !lines.every((l) => l !== undefined)) return undefined;
  const units = lines.map((l) => {
    const figures = [l.max, l.last, l.min, l.mean, l.total].filter((f) => f !== undefined).map(figure);
    return figures.every((f) => f !== undefined) ? unitOf(figures) : undefined;
  });
  if (!units.every((u) => u !== undefined)) return undefined;
  const by = telling(rows, r.by);
  // The name of a lone series ends with the values of the columns that tell nothing apart.
  const ending = !by.length && r.ys.length === 1 ? r.by : [];
  const naming = (row: Row, y: string): string => [seriesIn(row, y, r.ys, by), ...ending.map((b) => nameIn(row, b))].join(" ");
  const cells = new Map<string, Map<number, Cell[]>>();
  const add = (name: string, ms: number, list: Cell[]) => {
    const own = cells.get(name) ?? new Map<number, Cell[]>();
    cells.set(name, own.set(ms, [...(own.get(ms) ?? []), ...list]));
  };
  for (const row of rows) {
    const ms = clock(at(row, r.x));
    if (ms === undefined) continue;
    for (const y of r.ys) {
      const c = cell(at(row, y));
      add(naming(row, y), ms, c ? [c] : []);
    }
  }
  // A series without a value is not drawn, and its times are not the chart's.
  for (const [name, own] of cells) if (![...own.values()].some((list) => list.length)) cells.delete(name);
  const own = [...cells.keys()];
  const names = lines.map((l) => meant(l.name, own));
  const rest = names.findIndex((name, n) => name === undefined && REST.test(lines[n].name));
  if (rest >= 0) {
    names[rest] = "";
    for (const name of own) if (!names.includes(name)) for (const [ms, list] of cells.get(name)!) add("", ms, list);
  }
  const combine = COMBINE[str(input.combine)] as Combine | undefined;
  const known = names.flatMap((name) => cells.get(name!) ?? []);
  if (known.length < lines.length) return undefined;
  const drawn = lines.map((l, n) => pointsOf(l, units[n], known[n], combine, told.log));
  if (!drawn.every((p) => p !== undefined)) return undefined;
  // Columns stand on zero.
  if (told.form === "columns" && drawn.some((p) => p.some(([, v]) => v < 0))) return undefined;
  const order = [...cells.values()].flatMap((own) => [...own.keys()]).sort((a, b) => a - b);
  const missing = told.notes.some((n) => /^[\d,]+ missing samples?\b/.test(n));
  const most = Math.min(SERIES_POINTS.most, Math.max(SERIES_POINTS.least, Math.floor(POINTS_MAX / lines.length)));
  // Columns are all there or, past what any screen has room for, lines.
  const form = told.form === "columns" && drawn.some((p) => p.length > SERIES_POINTS.most) ? "line" : (told.form as Timed["form"]);
  let before = "";
  const series = lines.map((l, n): ChartSeries => {
    const points = drawn[n];
    const kept = sample(points.map((p) => p[1]), form === "columns" ? Infinity : most);
    const when = kept.map((i) => points[i][0]);
    const open = missing ? openings([...known[n].keys()].sort((a, b) => a - b), points) : [];
    const breaks = kept.flatMap((i, k) => (k && open.some((o) => o > kept[k - 1] && o <= i) ? [k] : []));
    const repeats = before === String(when);
    before = String(when);
    return {
      name: l.name,
      unit: units[n],
      max: l.max ?? l.last,
      last: l.last,
      min: l.min ?? l.last,
      mean: l.mean ?? l.last,
      ...(l.total ? { total: l.total } : {}),
      ...(n === rest ? { rest: true } : {}),
      ...(repeats ? {} : { at: when }),
      values: kept.map((i) => (Number.isInteger(points[i][1]) ? points[i][1] : Number(points[i][1].toPrecision(7)))),
      ...(breaks.length ? { breaks } : {}),
      points: points.length,
    };
  });
  const asked = (Array.isArray(input.marks) ? input.marks.slice(0, MARKS_MAX).filter(isRow) : []).flatMap((m) => {
    const ms = clock(m.at);
    return ms === undefined ? [] : [{ at: ms, label: text(m.label) }];
  });
  const marks = told.marks.flatMap((m) => {
    const there = asked.filter((a) => tells(m.at, a.at));
    const label = meant(m.label, there.map((a) => a.label));
    return label === undefined ? [] : [{ at: there.find((a) => a.label === label)!.at, label: m.label }];
  });
  return {
    form,
    from: order[0],
    to: order.at(-1)!,
    grain: told.grain,
    ...(told.zone ? { zone: told.zone } : {}),
    ...(told.log ? { log: true } : {}),
    ...(told.peak && form === "columns" ? { peak: told.peak } : {}),
    series,
    ...(marks.length ? { marks } : {}),
  };
}

// A chart over time, from the first rows and the first reading of them that agree with its text.
function overTime(told: Told, input: Row, ys: string[], sources: unknown[]): Timed | undefined {
  const clock = clockIn(told.zone);
  if (!clock) return undefined;
  for (const data of sources) {
    for (const rows of tables(data, [...strings(input.x), ...ys, ...strings(input.by)])) {
      for (const r of readings(rows, input, ys, true)) {
        const chart = timed(told, input, rows, r, clock);
        if (chart) return chart;
      }
    }
  }
  return undefined;
}

interface Halves {
  names: string[];
  of: Map<string, [group: string, name: string]>;
}

// A bar's label joins its x and, with several bars to an x, what tells those apart. The rows say where one ends, or
// else the name of a value column at the label's end.
function halves(labels: string[], input: Row, ys: string[], sources: unknown[]): Halves | undefined {
  const by = strings(input.by);
  if (!by.length && ys.length < 2) return undefined;
  for (const data of sources) {
    for (const rows of tables(data, [...strings(input.x), ...ys, ...by])) {
      for (const r of readings(rows, input, ys, false)) {
        const apart = telling(rows, r.by);
        const pairs = rows.flatMap((row) => ys.map((y): [string, string] => [nameIn(row, r.x), seriesIn(row, y, ys, apart)]));
        const found = new Map(pairs.map((p) => [p.join(" "), p]));
        const own = [...found.keys()];
        const of = labels.flatMap((l): [string, [string, string]][] => {
          const label = meant(l, own);
          return label === undefined ? [] : [[l, found.get(label)!]];
        });
        if (of.length === labels.length) return { names: [...new Set(pairs.map((p) => p[1]))], of: new Map(of) };
      }
    }
  }
  if (by.length) return undefined;
  const ends = [...ys].sort((a, b) => b.length - a.length);
  const of = labels.flatMap((l): [string, [string, string]][] => {
    const y = ends.find((e) => l.endsWith(` ${e}`));
    return y === undefined ? [] : [[l, [l.slice(0, -y.length - 1), y]]];
  });
  return of.length === labels.length ? { names: ys, of: new Map(of) } : undefined;
}

function barsOf(told: Told, input: Row, ys: string[], sources: unknown[]): Bars | undefined {
  const lines = told.lines.map((l) => /^(?<label>.*): (?<value>.+?)(?: · (?<percent>[\d.,]+%))?$/.exec(l)?.groups);
  if (!lines.every((l) => l !== undefined)) return undefined;
  // Bars of values that add up end with their total.
  const total = told.form === "bars" && str(input.combine) === "sum" && lines.length > 1 && lines.at(-1)!.label === "total" && !lines.at(-1)!.percent ? lines.pop() : undefined;
  const figures = lines.map((l) => figure(l.value));
  if (!figures.length || !figures.every((f) => f !== undefined)) return undefined;
  const unit = unitOf(figures);
  if (!unit) return undefined;
  const found = told.form === "bars" ? halves(lines.map((l) => l.label), input, ys, sources) : undefined;
  const split = found && found.names.length > 1 && found.names.length <= NAMES_MAX ? found : undefined;
  const folded = told.form === "share" && told.notes.some((n) => n.includes(" drawn as one"));
  const bars = lines.map((l, n): ChartBar => {
    const [group, name] = split?.of.get(l.label) ?? [];
    return {
      label: l.label,
      text: l.value,
      value: figures[n].value,
      ...(l.percent ? { percent: l.percent } : {}),
      ...(group !== undefined && name !== undefined ? { group: cut(group, TITLE_MAX), series: split!.names.indexOf(name) } : {}),
      ...(folded && n === lines.length - 1 && REST.test(l.label) ? { rest: true } : {}),
    };
  });
  return { form: told.form as Bars["form"], unit, ...(split ? { names: split.names.map((n) => cut(n, TITLE_MAX)) } : {}), bars, ...(total ? { total: total.value } : {}) };
}

// Remarks about a picture made of characters.
const TERMINAL_NOTE = /^(in a terminal,|on a screen under about|the thinnest parts of a column)/;

// The chart a call drew, from its input and its result's text; undefined when it cannot be told. A call may name another
// call for its data, and draws the last result when it names none: earlier gives that call's result, or the latest few.
export function chartOf(input: unknown, result: string, earlier: (id?: string) => string[] = () => []): ChartInfo | undefined {
  const call = isRow(input) ? input : {};
  const told = read(result);
  if (!told) return undefined;
  const ys = strings(call.y).length ? strings(call.y) : told.measure.split(", ");
  const data = call.data ?? undefined;
  const other = typeof data === "string" ? earlier(data.trim()) : [];
  const sources = data === undefined ? earlier() : other.length ? other : [data];
  const made = told.form === "bars" || told.form === "share" ? barsOf(told, call, ys, sources) : overTime(told, call, ys, sources);
  if (!made) return undefined;
  const title = cut(text(call.title).replaceAll("\n", " ") || told.title, TITLE_MAX);
  const notes = told.notes.filter((n) => !TERMINAL_NOTE.test(n)).slice(0, NOTES_MAX).map((n) => cut(n, NOTE_MAX));
  return { ...(title ? { title } : {}), ...(told.measure ? { measure: cut(told.measure, TITLE_MAX) } : {}), ...(notes.length ? { notes } : {}), ...made };
}
