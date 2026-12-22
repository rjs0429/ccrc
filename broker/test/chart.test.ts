import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChartInfo } from "../src/protocol.ts";
import { chartOf } from "../src/sessions/chart.ts";

type Timed = Extract<ChartInfo, { series: unknown }>;
type Bars = Extract<ChartInfo, { bars: unknown }>;

const clock = (written: string): number => Date.parse(`${written}Z`);
const csv = (columns: string, rows: unknown[][]): string => [columns, ...rows.map((r) => r.join(","))].join("\n");
const days = (values: number[]): string =>
  csv(
    "d,n",
    values.map((v, i) => [`2026-12-0${i + 1}`, v]),
  );

function timed(input: unknown, result: string, earlier?: (id?: string) => string[]): Timed {
  const chart = chartOf(input, result, earlier);
  assert.ok(chart && "series" in chart, result);
  return chart;
}

function bars(input: unknown, result: string): Bars {
  const chart = chartOf(input, result);
  assert.ok(chart && "bars" in chart, result);
  return chart;
}

test("bars come from the result's text, in the unit it writes", () => {
  const chart = bars({ title: "Build steps", x: "step", y: ["time"] }, 'bar chart "Build steps" · time · from CSV\n- resolve: 850ms\n- compile: 3.40s\n- 묶기: 0s\n- a: b: 1.5min');
  assert.deepEqual(chart, {
    title: "Build steps",
    measure: "time",
    form: "bars",
    unit: { kind: "seconds" },
    bars: [
      { label: "resolve", text: "850ms", value: 0.85 },
      { label: "compile", text: "3.40s", value: 3.4 },
      { label: "묶기", text: "0s", value: 0 },
      { label: "a: b", text: "1.5min", value: 90 },
    ],
  });
  const units = (value: string) => bars({}, `bar chart · n · from CSV\n- a: ${value}`);
  assert.deepEqual([units("-$1,234.50").unit, units("-$1,234.50").bars[0].value], [{ kind: "money", sign: "$" }, -1234.5]);
  assert.deepEqual([units("2.5MB").unit, units("2.5MB").bars[0].value], [{ kind: "bytes" }, 2_500_000]);
  assert.deepEqual([units("1,200 req/s").unit, units("1,200 req/s").bars[0].value], [{ kind: "number", sign: "req/s" }, 1200]);
  assert.deepEqual([units("12.5%").unit, units("9.88G").bars[0].value], [{ kind: "percent" }, 9.88e9]);
});

test("bars that add up end with their total; elsewhere a bar may be called that", () => {
  const added = bars({ combine: "sum", x: "k", y: ["n"] }, "bar chart · n · from CSV\n- a: 22 · 34.4%\n- b: 42 · 65.6%\n- total: 64");
  assert.equal(added.total, "64");
  assert.deepEqual(
    added.bars.map((b) => [b.label, b.percent]),
    [
      ["a", "34.4%"],
      ["b", "65.6%"],
    ],
  );
  const named = bars({ x: "k", y: ["n"] }, "bar chart · n · from CSV\n- a: 5\n- total: 5");
  assert.deepEqual([named.bars.length, named.total], [2, undefined]);
});

test("a bar's label is split into its group and what tells its bars apart", () => {
  const input = { x: "k", y: ["before", "after"], by: ["g"], data: csv("k,g,before,after", [["read all", "p", 12, 4], ["read all", "q", 11, 5]]) };
  const split = bars(input, "bar chart · before, after · from CSV\n- read all p before: 12\n- read all p after: 4\n- read all q before: 11\n- read all q after: 5");
  assert.deepEqual(split.names, ["p before", "p after", "q before", "q after"]);
  assert.deepEqual(
    split.bars.map((b) => [b.group, b.series]),
    [
      ["read all", 0],
      ["read all", 1],
      ["read all", 2],
      ["read all", 3],
    ],
  );
  const unseen = bars({ x: "k", y: ["before", "after"] }, "bar chart · before, after · from CSV\n- a before: 1\n- a after: 2");
  assert.deepEqual([unseen.names, unseen.bars[1].group, unseen.bars[1].series], [["before", "after"], "a", 1], "by its value columns when the rows are not here");
  assert.equal(bars({ x: "k", y: ["n"], by: ["g"] }, "bar chart · n · from CSV\n- a p: 1\n- a q: 2").names, undefined, "not without rows that tell");
});

test("the parts past the largest are marked as the rest", () => {
  const share = bars({ form: "share", x: "k", y: ["n"] }, "share bar · n · from CSV\n- a: 50 · 70.4%\n- 3 others: 21 · 29.6%\nnote: 3 parts drawn as one: these are the 1 largest of 4");
  assert.deepEqual(
    share.bars.map((b) => b.rest),
    [undefined, true],
  );
  assert.equal(bars({ x: "k", y: ["n"] }, "share bar · n · from CSV\n- a: 5 · 50%\n- 3 others: 5 · 50%").bars[1].rest, undefined, "a part may be named so");
});

const LATENCY = {
  title: "Latency by route",
  x: "at",
  y: ["p95"],
  by: ["route"],
  zone: "local",
  marks: [{ at: "2026-12-22T10:12:30Z", label: "deploy: v2" }],
  data: csv("at,route,p95", [
    ["2026-12-22T10:00:00Z", "/a", "120ms"],
    ["2026-12-22T10:00:00Z", "/b", "340ms"],
    ["2026-12-22T10:05:00Z", "/a", "135ms"],
    ["2026-12-22T10:05:00Z", "/b", "410ms"],
    ["2026-12-22T10:10:00Z", "/a", "128ms"],
    ["2026-12-22T10:10:00Z", "/b", "378ms"],
    ["2026-12-22T10:15:00Z", "/a", "150ms"],
    ["2026-12-22T10:20:00Z", "/a", "144ms"],
    ["2026-12-22T10:20:00Z", "/b", "0.52s"],
  ]),
};
const LATENCY_TEXT = [
  'line chart "Latency by route" · p95 · Dec 22 2026 19:00 → 19:20 Asia/Seoul · from CSV',
  "- /b: max 520ms at 19:20 · last 520ms · min 340ms · mean 412ms · 4 points",
  "- /a: max 150ms at 19:15 · last 144ms · min 120ms · mean 135ms · 5 points",
  "mark at 19:12: deploy: v2",
  "note: 1 missing sample, left blank where the gap is wide enough to see",
].join("\n");

test("a series takes its points from the rows, on the clock its head names", () => {
  assert.deepEqual(timed(LATENCY, LATENCY_TEXT), {
    title: "Latency by route",
    measure: "p95",
    notes: ["1 missing sample, left blank where the gap is wide enough to see"],
    form: "line",
    from: clock("2026-12-22T19:00"),
    to: clock("2026-12-22T19:20"),
    grain: "minute",
    zone: "Asia/Seoul",
    series: [
      {
        name: "/b",
        unit: { kind: "seconds" },
        max: "520ms",
        last: "520ms",
        min: "340ms",
        mean: "412ms",
        at: ["19:00", "19:05", "19:10", "19:20"].map((t) => clock(`2026-12-22T${t}`)),
        values: [0.34, 0.41, 0.378, 0.52],
        breaks: [3],
        points: 4,
      },
      {
        name: "/a",
        unit: { kind: "seconds" },
        max: "150ms",
        last: "144ms",
        min: "120ms",
        mean: "135ms",
        at: ["19:00", "19:05", "19:10", "19:15", "19:20"].map((t) => clock(`2026-12-22T${t}`)),
        values: [0.12, 0.135, 0.128, 0.15, 0.144],
        points: 5,
      },
    ],
    marks: [{ at: clock("2026-12-22T19:12:30"), label: "deploy: v2" }],
  });
});

const VALUES = [5, 9, 3, 12, 7, 8, 2, 11];
const hour = (i: number) => `2026-12-01T0${i}:00`;
const each = (of: (i: number) => string) => VALUES.map((_, i) => of(i)).join("\n");
const EIGHT = "line chart · v · Dec 1 2026 00:00 → 07:00 · from CSV\n- v: max 12 at 03:00 · last 11 · min 2 · mean 7.1 · 8 points";
const MISSING = "note: 1 missing sample, left blank where the gap is wide enough to see";

test("a line is open only where its own series leaves a sample out", () => {
  const at = (minute: number, second: string) => `2026-12-22T10:${String(minute).padStart(2, "0")}:${second}Z`;
  const a = [10, 17, 11, 18, 12, 19, 13, 20, 14, 21, 15, 22];
  const b = [30, 35, 40, 34, 39, undefined, 33, 38, 32, 37, 31, 36];
  const text = [
    "line chart · v · Dec 22 2026 10:00:00 → 10:11:02 UTC · from CSV",
    "- b: max 40 at 10:02:02 · last 36 · min 30 · mean 35 · 11 points",
    "- a: max 22 at 10:11:00 · last 22 · min 10 · mean 16 · 12 points",
    MISSING,
  ].join("\n");
  const breaks = (blank: boolean) => {
    const rows = a.flatMap((v, i) => [[at(i, "00"), "a", v], ...(b[i] !== undefined || blank ? [[at(i, "02"), "b", b[i] ?? ""]] : [])]);
    return timed({ x: "t", y: ["v"], by: ["k"], data: csv("t,k,v", rows) }, text).series.map((s) => s.breaks);
  };
  assert.deepEqual(breaks(false), [[5], undefined], "a row that is not there");
  assert.deepEqual(breaks(true), [[5], undefined], "an empty cell");
});

test("a series of working days is not open at its weekends, nor one of months at the longer ones", () => {
  const breaks = (dates: string[], range: string) => {
    const values = dates.map((_, i) => i + 1);
    const text = `line chart · a · ${range} · from CSV\n- a: max ${dates.length} at ${range.split(" → ")[1]} · last ${dates.length} · min 1 · mean ${(dates.length + 1) / 2} · ${dates.length} points\n${MISSING}`;
    return timed({ x: "d", y: ["a"], data: csv("d,a", dates.map((d, i) => [d, values[i]])) }, text).series[0].breaks;
  };
  const december = [1, 2, 3, 4, 7, 8, 9, 11, 14, 15, 16, 17, 18, 21].map((d) => `2026-12-${String(d).padStart(2, "0")}`);
  assert.deepEqual(breaks(december, "Dec 1 2026 → Dec 21"), [7]);
  assert.deepEqual(breaks(["01", "02", "03", "05", "06", "07", "08"].map((m) => `2026-${m}`), "Jan 2026 → Aug 2026"), [3]);
});

test("a series without a value is left out with its times", () => {
  const data = `time,k,v\n${each((i) => `${hour(i)},${i % 2 ? "b" : "a"},${VALUES[i]}`)}\n2026-12-01T09:00,c,`;
  const text = "line chart · v · Dec 1 2026 00:00 → 07:00 · from CSV\n- b: max 12 at 03:00 · last 11 · min 8 · mean 10.0 · 4 points\n- a: max 7 at 04:00 · last 2 · min 2 · mean 4.3 · 4 points\nnote: 1 with no value, not drawn: c";
  assert.equal(timed({ x: "time", y: ["v"], by: ["k"], data: `${data}\n` }, text).to, clock("2026-12-01T07:00"));
});

test("a chart whose text its rows do not bear out is not made", () => {
  for (const [from, to] of [
    ["max 520ms", "max 530ms"],
    ["at 19:15", "at 19:10"],
    ["mean 135ms", "mean 139ms"],
    ["5 points", "6 points"],
    ["- /a:", "- /c:"],
  ])
    assert.equal(chartOf(LATENCY, LATENCY_TEXT.replace(from, to)), undefined, `${from} → ${to}`);
  assert.equal(chartOf({ ...LATENCY, data: undefined }, LATENCY_TEXT), undefined, "no rows at all");
});

test("a chart has no series under another's name, nor a number that is not finite", () => {
  const unnamed = `line chart · w · ${EIGHT.split(" · ")[2]} · from CSV\n${EIGHT.split("\n")[1].replace("- v:", "- w:")}`;
  assert.equal(chartOf({ x: "time", y: [], data: `time,\n${each((i) => `${hour(i)},${VALUES[i]}`)}` }, unnamed.replace("· w ·", "·  ·")), undefined);
  assert.equal(chartOf({}, "bar chart · n · from CSV\n- a: 1e999\n- b: 5"), undefined);
  const past = "line chart · n · Dec 1 2026 → Dec 2 · from CSV\n- n: max 9 at Dec 1 · last 5 · min 5 · mean 7 · 2 points";
  assert.equal(chartOf({ x: "d", y: ["n"], data: "d,n\n2026-12-01,1e999\n2026-12-02,5" }, past), undefined);
});

test("a call without data is drawn from an earlier result that agrees, or from the one it names", () => {
  const { data, ...input } = LATENCY;
  const asked: unknown[] = [];
  const earlier = (id?: string) => {
    asked.push(id);
    return id === undefined ? ["nothing here", data] : id === "toolu_7" ? [data] : [];
  };
  assert.equal(timed(input, LATENCY_TEXT, earlier).series[1].points, 5);
  assert.equal(timed({ ...input, data: "toolu_7" }, LATENCY_TEXT, earlier).series[1].points, 5);
  assert.deepEqual(asked, [undefined, "toolu_7"]);
});

test("columns a call leaves out are the ones whose reading agrees", () => {
  const data = csv("when,host,load", [
    ["2026-12-22T10:00", "a", 2],
    ["2026-12-22T10:00", "b", 3],
    ["2026-12-22T10:10", "a", 3],
    ["2026-12-22T10:10", "b", 5],
  ]);
  const chart = timed({ data }, "line chart · load · Dec 22 2026 10:00 → 10:10 · from CSV\n- b: max 5 at 10:10 · last 5 · min 3 · mean 4 · 2 points\n- a: max 3 at 10:10 · last 3 · min 2 · mean 2.5 · 2 points");
  assert.deepEqual(
    chart.series.map((s) => [s.name, s.values]),
    [
      ["b", [3, 5]],
      ["a", [2, 3]],
    ],
  );
  assert.equal(chart.series[1].at, undefined, "the times of the series before");
});

test("a call that names x and y may leave out what splits them", () => {
  const data = csv("time,k,v", VALUES.flatMap((v, i) => [[hour(i), "a", v], [hour(i), "b", v + 1]]));
  const text = EIGHT.replace("- v: ", "- b: max 13 at 03:00 · last 12 · min 3 · mean 8.1 · 8 points\n- a: ");
  assert.deepEqual(timed({ x: "time", y: ["v"], data }, text).series.map((s) => [s.name, s.values[0]]), [["b", 6], ["a", 5]]);
  assert.equal(chartOf({ x: "time", y: ["v"], combine: "sum", data }, text), undefined, "not rows it combines");
});

test("rows are read from records, tables and columns set apart by spaces", () => {
  const text = "line chart · n · Dec 1 2026 → Dec 3 · from it\n- n: max 135 at Dec 2 · last 98 · min 98 · mean 118 · 3 points";
  const rows = [["2026-12-01", 120], ["2026-12-02", 135], ["2026-12-03", 98]] as const;
  const records = rows.map(([day, n]) => ({ day, n }));
  for (const [what, data] of Object.entries({
    records,
    json: JSON.stringify({ took: 3, hits: records }),
    lines: records.map((r) => JSON.stringify(r)).join("\n"),
    columns: { columns: [{ name: "day" }, { name: "n" }], rows },
    markdown: `| day | n |\n|---|---:|\n${rows.map((r) => `| ${r.join(" | ")} |`).join("\n")}`,
    psql: `    day     |  n\n------------+-----\n${rows.map((r) => ` ${r.join(" | ")}`).join("\n")}\n(3 rows)`,
    aligned: `day          n\n${rows.map((r) => r.join("   ")).join("\n")}`,
    quoted: `"n";"day"\n${rows.map(([day, n]) => `"${n}";"${day}"`).join("\n")}`,
    tabs: `day\tn\n${rows.map((r) => r.join("\t")).join("\n")}`,
  })) {
    const chart = timed({ x: "day", y: ["n"], data }, text);
    assert.deepEqual([chart.series[0].values, chart.series[0].at, chart.grain], [[120, 135, 98], rows.map(([day]) => clock(`${day}T00:00`)), "day"], what);
  }
});

test("a column that tells no series apart is not what names them", () => {
  const data = csv("time,region,host,v,w", VALUES.flatMap((v, i) => [[hour(i), "eu", "a", v, 40 + v], [hour(i), "eu", "b", v + 1, 41 + v]]));
  const names = (input: object, rows: string, ...lines: string[]) =>
    timed({ x: "time", ...input, data: rows }, ["line chart · v · Dec 1 2026 00:00 → 07:00 · from CSV", ...lines].join("\n")).series.map((s) => [s.name, s.values[0]]);
  const one = data.replace(/^.*,b,.*\n?/gm, "").trim();
  const v = "max 12 at 03:00 · last 11 · min 2 · mean 7.1 · 8 points";
  const w = "max 52 at 03:00 · last 51 · min 42 · mean 47.1 · 8 points";
  assert.deepEqual(names({ y: ["v"], by: ["host"] }, one, `- v a: ${v}`), [["v a", 5]], "a lone value column, then the value");
  assert.deepEqual(names({ y: ["v", "w"], by: ["host"] }, one, `- v: ${v}`, `- w: ${w}`), [["v", 5], ["w", 45]], "the value columns");
  assert.deepEqual(names({ y: ["v"], by: ["region", "host"] }, data, "- b: max 13 at 03:00 · last 12 · min 3 · mean 8.1 · 8 points", `- a: ${v}`), [["b", 6], ["a", 5]], "the other columns");
  const input = { x: "k", y: ["n"], by: ["year", "team"], data: csv("k,year,team,n", [["east", 2026, "p", 3], ["east", 2026, "q", 4], ["west", 2026, "p", 1]]) };
  const grouped = bars(input, "bar chart · n 2026 · from CSV\n- east p: 3\n- east q: 4\n- west p: 1");
  assert.deepEqual([grouped.names, grouped.bars.map((b) => b.group)], [["p", "q"], ["east", "east", "west"]], "nor its bars");
});

test("rows are read from what a command prints, with other lines and tables around them", () => {
  const list = VALUES.map((v, i) => ({ time: hour(i), v }));
  for (const [what, data] of Object.entries({
    "lists by column": JSON.stringify({ units: ["h", "n"], hourly: { time: list.map((r) => r.time), v: VALUES } }),
    "JSON between lines of text": `Response:\n${JSON.stringify(list, null, 2)}\ndone`,
    "JSON lines among a log's": `starting\n${each((i) => JSON.stringify(list[i]))}\ndone`,
    "a table after a line of JSON": `[8]\ntime,v\n${each((i) => `${hour(i)},${VALUES[i]}`)}`,
    "a table whose rows are numbered": `               time   v\n${each((i) => `${i}  ${hour(i)}  ${VALUES[i]}`)}`,
    "colored text": `\x1b[1mtime,v\x1b[0m\n${each((i) => `${hour(i)},${VALUES[i]}`)}`,
    "the first of two tables": `time,v\n${each((i) => `${hour(i)},${VALUES[i]}`)}\n\ntime,w\n${each((i) => `${hour(i)},1`)}`,
    "a table with a line of words after it": ` time | v \n------+---\n${each((i) => ` ${hour(i)} | ${VALUES[i]}`)}\n(8 rows)\n\n time | w \n------+---\n ${hour(0)} | 5\n(1 row)`,
    "a table with an empty first cell": `n | time | v\n${each((i) => ` | ${hour(i)} | ${VALUES[i]}`)}`,
  }))
    assert.deepEqual(timed({ x: "time", y: ["v"], data }, EIGHT).series[0].values, VALUES, what);
});

test("the last row keeps the empty cell it ends with", () => {
  for (const by of [",", "\t", ";"]) {
    const data = `time${by}v${by}note\n${each((i) => [hour(i), VALUES[i], i === 7 ? "" : "ok"].join(by))}`;
    assert.deepEqual(timed({ x: "time", y: ["v"], data }, EIGHT).series[0].values, VALUES, JSON.stringify(by));
  }
  const text = `line chart · v · Dec 1 2026 00:00 → 07:00 · from CSV\n- v: max 12 at 03:00 · last 2 · min 2 · mean 6.6 · 7 points\n${MISSING}`;
  assert.equal(timed({ x: "time", y: ["v"], data: `time,v\n${each((i) => `${hour(i)},${i === 7 ? "" : VALUES[i]}`)}` }, text).to, clock("2026-12-01T07:00"));
});

test("rows without a header are read by their columns' places", () => {
  const counted = each((i) => `${String(VALUES[i]).padStart(7)} 2026-12-0${i + 1}`);
  const text = "line chart · column 1 · Dec 1 2026 → Dec 8 · from aligned columns with no header\n- column 1: max 12 at Dec 4 · last 11 · min 2 · mean 7.1 · 8 points";
  assert.deepEqual(timed({}, text, () => [counted]).series[0].values, VALUES);
  const second = EIGHT.replace("· v ·", "· column 2 ·").replace("- v:", "- column 2:");
  assert.deepEqual(timed({ x: "column 1", y: ["column 2"], data: each((i) => `${hour(i)}|${VALUES[i]}`) }, second).series[0].values, VALUES);
  for (const other of ["a() {\n\t\n}", "loop\n;\nend", "a\n|\nb", "--- ---", "- -\nok"])
    assert.equal(timed({}, text, () => [other, counted]).series[0].points, 8, `after ${JSON.stringify(other)}, which has no row`);
});

test("B is a billion in money, and bytes elsewhere", () => {
  const read = (cells: unknown[], line: string, unit?: string) =>
    timed({ x: "year", y: ["v"], ...(unit ? { unit } : {}), data: csv("year,v", cells.map((v, i) => [2022 + i, v])) }, `line chart · v · 2022 → ${2021 + cells.length} · from CSV\n- v: ${line} · ${cells.length} points`).series[0];
  const plain = read([1.2e9, 9.6e9, 12.3e9], "max $12.3B at 2024 · last $12.3B · min $1.20B · mean $7.70B", "$");
  assert.deepEqual([plain.unit, plain.values], [{ kind: "money", sign: "$" }, [1.2e9, 9.6e9, 12.3e9]]);
  assert.deepEqual(read(["$812M", "$1.2B", "$950M", "$2.5B"], "max $2.5B at 2025 · last $2.5B · min $812M · mean $1.37B").values, [812e6, 1.2e9, 950e6, 2.5e9]);
  const bytes = read(["1.2B", "3.4B", "2.6B"], "max 3.4B at 2023 · last 2.6B · min 1.2B · mean 2.4B");
  assert.deepEqual([bytes.unit, bytes.values], [{ kind: "bytes" }, [1.2, 3.4, 2.6]]);
  assert.equal(bars({}, "bar chart · v · from CSV\n- a: $9.6B\n- b: $812M").bars[0].value, 9.6e9);
});

test("a time spent may be written in its parts", () => {
  const data = csv("d,took", ["4m20s", "4m45s", "5m2s", "4m10s", "1h 2m"].map((v, i) => [`2026-12-0${i + 1}`, v]));
  const text = "line chart · took · Dec 1 2026 → Dec 5 · from CSV\n- took: max 1.03h at Dec 5 · last 1.03h · min 4.17min · mean 16.06min · 5 points";
  assert.deepEqual(timed({ x: "d", y: ["took"], data }, text).series[0].values, [260, 285, 302, 250, 3720]);
});

test("times are read as Claude Code reads them", () => {
  const read = (range: string, peak: string, ...cells: unknown[]) =>
    timed({ x: "t", y: ["n"], data: csv("t,n", cells.map((c, i) => [c, i])) }, `line chart · n · ${range} · from CSV\n- n: max 1 at ${peak} · last 1 · min 0 · mean 0.5 · 2 points`);
  const weeks = read("Sep 7 2026 → Sep 14", "Sep 14", "2026-W37", "2026-W38");
  assert.deepEqual([weeks.from, weeks.to], [clock("2026-09-07T00:00"), clock("2026-09-14T00:00")]);
  const months = read("Sep 2026 → Oct", "Oct 2026", "2026-09", "2026-10");
  assert.deepEqual([months.grain, months.to], ["month", clock("2026-10-01T00:00")]);
  const years = read("2025 → 2026", "2026", 2025, 2026);
  assert.deepEqual([years.grain, years.from], ["year", clock("2025-01-01T00:00")]);
  const epoch = read("Dec 22 2026 01:00:00 → 01:00:05 UTC", "01:00:05", 1797901200, 1797901205);
  assert.deepEqual([epoch.grain, epoch.zone, epoch.to], ["second", "UTC", clock("2026-12-22T01:00:05")]);
  const offset = read("Dec 22 2026 01:00 → 02:00 UTC", "02:00", "2026-12-22T10:00+09:00", "2026-12-22T11:00+09:00");
  assert.equal(offset.from, clock("2026-12-22T01:00"));
});

test("columns that stack keep the peak of their totals, and the smallest series as one", () => {
  const rows = [[13, 1, 17], [8, 1, 16]].flatMap((values, d) => values.map((v, k) => [`2026-12-0${d + 1}`, "abc"[k], v]));
  const chart = timed(
    { form: "columns", combine: "sum", x: "d", y: ["n"], by: ["k"], data: csv("d,k,n", rows) },
    [
      "column chart · n · Dec 1 2026 → Dec 2 · total max 31 at Dec 1 · from CSV",
      "- c: max 17 at Dec 1 · last 16 · min 16 · mean 16.5 · total 33 · 2 points",
      "- 2 others: max 14 at Dec 1 · last 9 · min 9 · mean 11.5 · total 23 · 2 points",
      "note: 2 series drawn as one (a, b): these are the 1 largest of 3",
      "note: in a terminal, parts of a column thinner than a row may not show",
    ].join("\n"),
  );
  assert.equal(chart.peak, "31");
  assert.deepEqual(chart.notes, ["2 series drawn as one (a, b): these are the 1 largest of 3"], "not the remark on terminals");
  assert.deepEqual([chart.series[1].rest, chart.series[1].values, chart.series[1].total], [true, [14, 9], "23"]);
});

test("rows of one time are combined as the call asks", () => {
  const data = csv("d,n", [["2026-12-01", 5], ["2026-12-01", 7], ["2026-12-02", 9]]);
  const text = (mean: string, total = "") => `line chart · n · Dec 1 2026 → Dec 2 · from CSV\n- n: max ${mean} at Dec 1 · last 9 · min 9 · mean 10.5${total} · 2 points`;
  assert.deepEqual(timed({ x: "d", y: ["n"], combine: "sum", data }, text("12", " · total 21")).series[0].values, [12, 9]);
  assert.equal(chartOf({ x: "d", y: ["n"], data }, text("12")), undefined, "not without being asked to");
});

test("a log scale leaves out what it cannot show", () => {
  const chart = timed(
    { log: true, x: "d", y: ["n"], data: days([1, -10, 100, 0, 1000]) },
    "line chart · n · Dec 1 2026 → Dec 5 · log scale · from CSV\n- n: max 1,000 at Dec 5 · last 1,000 · min 1 · mean 367 · 3 points\nnote: 2 cells of n not read: -10, 0 (a log scale cannot show it)",
  );
  assert.deepEqual([chart.log, chart.series[0].values, chart.to], [true, [1, 100, 1000], clock("2026-12-05T00:00")]);
});

test("a long series keeps its ends and the largest and smallest of each stretch; too many columns become a line", () => {
  const values = Array.from({ length: 1440 }, (_, i) => 10 + (i % 37));
  const data = csv(
    "t,n",
    values.map((v, i) => [new Date(clock("2026-12-22T00:00") + i * 60_000).toISOString().slice(0, 19), v]),
  );
  const mean = (values.reduce((a, b) => a + b) / values.length).toFixed(2);
  const chart = timed({ form: "columns", x: "t", y: ["n"], data }, `column chart · n · Dec 22 2026 00:00 → 23:59 · from CSV\n- n: max 46 at 00:36 · last ${values.at(-1)} · min 10 · mean ${mean} · 1,440 points`);
  const [series] = chart.series;
  assert.equal(chart.form, "line");
  assert.ok(series.values.length <= 400 && series.values.length > 300, String(series.values.length));
  assert.equal(series.points, 1440);
  assert.deepEqual([Math.max(...series.values), Math.min(...series.values), series.values[0], series.values.at(-1)], [46, 10, 10, values.at(-1)]);
  assert.equal(series.at?.length, series.values.length);
});

test("names cut short in the text find their rows again", () => {
  const long = (end: string) => `a name that goes on for longer than the text has room for ${end}`;
  const data = csv("t,k,n", [["2026-12-01", long("x"), 1], ["2026-12-02", long("x"), 2], ["2026-12-01", long("y"), 3], ["2026-12-02", long("y"), 4]]);
  const chart = timed(
    { x: "t", y: ["n"], by: ["k"], data },
    "line chart · n · Dec 1 2026 → Dec 2 · from CSV\n- a name that…for y: max 4 at Dec 2 · last 4 · min 3 · mean 3.5 · 2 points\n- a name that…for x: max 2 at Dec 2 · last 2 · min 1 · mean 1.5 · 2 points",
  );
  assert.deepEqual(
    chart.series.map((s) => s.values),
    [
      [3, 4],
      [1, 2],
    ],
  );
});

test("other texts make no chart", () => {
  for (const text of ["", "ok", "line chart", "bar chart · n · from CSV", "Not drawn. CSV: no numbers", "bar chart · n · from CSV\n- a: about 5", "bar chart · n · from CSV\n- a: 5ms\n- b: 5MB"])
    assert.equal(chartOf({ x: "k", y: ["n"] }, text), undefined, text);
  assert.equal(chartOf(undefined, "bar chart · n · from CSV\n- a: 5")?.form, "bars", "a call whose input is not here");
  const below = "column chart · n · Dec 1 2026 → Dec 2 · from CSV\n- n: max 5 at Dec 1 · last -3 · min -3 · mean 1 · 2 points";
  assert.equal(chartOf({ x: "d", y: ["n"], data: days([5, -3]) }, below), undefined, "columns stand on zero");
  assert.equal(chartOf({ x: "d", y: ["n"], data: days([5, -3]) }, below.replace("column", "line"))?.form, "line");
});

test("a text longer than the chart tool writes is not read", () => {
  const bar = (n: number, label = "a") => `- ${label}${n}: 5`;
  const text = (lines: string[], head = "n") => `bar chart · ${head} · from CSV\n${lines.join("\n")}`;
  assert.equal(bars({}, text(Array.from({ length: 60 }, (_, i) => bar(i)))).bars.length, 60);
  assert.equal(chartOf({}, text(Array.from({ length: 61 }, (_, i) => bar(i)))), undefined);
  assert.equal(chartOf({}, text([bar(1, " · last : max at ".repeat(200))])), undefined);
  assert.equal(chartOf({}, text([bar(1)], "n".repeat(9000))), undefined);
});

test("no text or data keeps the broker long", () => {
  const minute = (i: number) => new Date(clock("2026-12-01T00:00") + i * 60_000).toISOString().slice(0, 16);
  const quick = (what: string, make: () => ChartInfo | undefined): ChartInfo | undefined => {
    const from = performance.now();
    const chart = make();
    assert.ok(performance.now() - from < 2000, what);
    return chart;
  };
  const marks = Array.from({ length: 5000 }, (_, i) => ({ at: minute(i), label: `m${i % 7}` }));
  const data = csv("time,v", Array.from({ length: 300 }, (_, i) => [minute(i), i % 50]));
  const text = ["line chart · v · Dec 1 2026 00:00 → 04:59 · from CSV", "- v: max 49 at 00:49 · last 49 · min 0 · mean 24.5 · 300 points", ...marks.map((m) => `mark at ${m.at.slice(11)}: ${m.label}`)].join("\n");
  const marked = quick("marks", () => chartOf({ x: "time", y: ["v"], data, marks }, text));
  assert.equal(marked && "series" in marked && marked.marks?.length, 12);
  const facts = `- ${"a: max 1 at 1 · last 1 · min 1 · mean 1 · total 1 ".repeat(19)}`;
  quick("lines", () => chartOf({ x: "time", y: ["v"] }, [text.split("\n")[0], ...Array(60).fill(facts)].join("\n"), () => Array(5).fill(data)));
  const columns = Array.from({ length: 6000 }, (_, i) => `c${i % 1000}`);
  quick("rows shorter than their columns", () => chartOf({ x: "time", y: ["v"], data: JSON.stringify({ columns, rows: columns.map(() => []) }) }, EIGHT));
  quick("lists of other lengths", () => chartOf({ x: "time", y: ["v"], data: JSON.stringify({ all: columns.map(() => 1), ...Object.fromEntries(columns.map((_, i) => [`k${i}`, [1]])) }) }, EIGHT));
});

test("titles, names and remarks are cut to what a phone shows", () => {
  const long = "x".repeat(400);
  const chart = bars({ title: `${long}\nmore`, x: "k", y: ["n", "m"], data: [{ k: long, n: 1, m: 2 }] }, `bar chart · n, m · from JSON\n- ${long} n: 1\n- ${long} m: 2\nnote: ${long}`);
  assert.deepEqual([chart.title?.length, chart.bars[0].group?.length, chart.notes?.[0].length], [201, 201, 301]);
});
