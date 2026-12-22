import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChartSeries, ChartUnit } from "../src/protocol.ts";
import { nameText, remarkText, sharedStart } from "../../web/src/components/chart/remarks.ts";
import { columnPath, linePath, logAxis, plotsOf, slotsOf, sparkAxis, timeTicks, timesOf, valueAxis, valueText, type TimeChart } from "../../web/src/components/chart/scale.ts";
import { chartMoment, chartSpan, chartTime } from "../../web/src/i18n/format.ts";
import { setLang } from "../../web/src/i18n/index.ts";

// Some ICU versions put narrow or thin spaces into times and ranges.
const plain = (s: string) => s.replace(/[\u202f\u00a0\u2009]/g, " ");
const clock = (written: string): number => Date.parse(`${written}Z`);
const number: ChartUnit = { kind: "number" };

function english(fn: () => void): void {
  setLang("en", ["en-US"]);
  try {
    fn();
  } finally {
    setLang("ko");
  }
}

const series = (values: number[], more: Partial<ChartSeries> = {}): ChartSeries => ({ name: "n", unit: number, max: "", last: "", min: "", mean: "", values, points: values.length, ...more });

function chart(times: string[], more: Partial<TimeChart> = {}): TimeChart {
  const at = times.map(clock);
  return { form: "line", from: at[0], to: at.at(-1)!, grain: "minute", series: [series(at.map((_, i) => i), { at })], ...more };
}

test("a value is written in full, in the unit its size takes", () => {
  const written = (v: number, kind: ChartUnit["kind"], sign?: string) => valueText(v, { kind, sign });
  assert.deepEqual(
    [0, 0.378, 0.0000125, 3.4, 90, 5400, 1_036_800].map((v) => written(v, "seconds")),
    ["0s", "378ms", "12.5µs", "3.4s", "1.5min", "1.5h", "12d"],
  );
  assert.deepEqual(
    [512, 2_150_000_000].map((v) => written(v, "bytes")),
    ["512B", "2.15GB"],
  );
  assert.deepEqual(
    [1234567, 1234.5678, -3, 0.00012, 2.5e12].map((v) => written(v, "number")),
    ["1,234,567", "1,234.6", "-3", "0.00012", "2.5T"],
  );
  assert.deepEqual([written(1200, "number", "req/s"), written(-1234.5, "money", "$"), written(20, "money", "€"), written(45.25, "percent")], ["1,200 req/s", "-$1,234.50", "€20", "45.25%"]);
  assert.deepEqual([0.5, 0.0153, -0.0034, 0.00002, 2.5e12].map((v) => written(v, "money", "$")), ["$0.50", "$0.0153", "-$0.0034", "$0.00002", "$2.50T"]);
});

test("an axis runs from round number to round number, over what its values need", () => {
  const ticks = (unit: ChartUnit, lo: number, hi: number, steps = 4, zero = false) => valueAxis(unit, lo, hi, steps, zero).ticks.map((t) => t.text);
  assert.deepEqual(ticks({ kind: "seconds" }, 0.12, 0.52), ["0", "200ms", "400ms", "600ms"], "from zero, which its values come near");
  assert.deepEqual(ticks(number, 85, 170), ["50", "100", "150", "200"], "not from zero, which they do not");
  assert.deepEqual(ticks(number, 85, 170, 4, true), ["0", "50", "100", "150", "200"], "columns stand on it");
  assert.deepEqual(ticks({ kind: "percent" }, 0.3, 4.6, 3), ["0%", "2%", "4%", "6%"]);
  assert.deepEqual(ticks({ kind: "percent" }, 99.1, 99.9), ["99.0%", "99.2%", "99.4%", "99.6%", "99.8%", "100.0%"]);
  assert.deepEqual(ticks({ kind: "percent" }, 15, 130), ["0%", "50%", "100%", "150%"]);
  assert.deepEqual(ticks(number, -5, 7), ["-5", "0", "5", "10"]);
  assert.deepEqual(ticks(number, -1005, -1000, 3), ["-1,006", "-1,004", "-1,002", "-1,000"]);
  assert.deepEqual(ticks({ kind: "money", sign: "$" }, 0.5, 2), ["0", "$0.50", "$1.00", "$1.50", "$2.00"]);
  assert.deepEqual(ticks({ kind: "money", sign: "$" }, 0.0042, 0.0153), ["0", "$0.005", "$0.010", "$0.015", "$0.020"]);
  assert.deepEqual(ticks({ kind: "money", sign: "$" }, 1.2e9, 12.3e9, 3), ["0", "$5B", "$10B", "$15B"]);
  assert.deepEqual(ticks({ kind: "money", sign: "€" }, 1.8e9, 3.9e9, 5), ["€1.5B", "€2.0B", "€2.5B", "€3.0B", "€3.5B", "€4.0B"]);
  assert.deepEqual(ticks({ kind: "seconds" }, 0, 2700), ["0", "15min", "30min", "45min"], "minutes in the steps of a clock");
  assert.deepEqual([ticks(number, 0, 0), ticks(number, 42, 42)], [["0", "1"], ["0", "20", "40", "60"]], "one value alone");
  const { lo, hi } = valueAxis(number, 13, 27, 4, false);
  assert.deepEqual([lo, hi], [10, 30]);
});

test("a log axis goes by powers of ten", () => {
  const axis = logAxis(number, 0.3, 1000);
  assert.deepEqual([axis.lo, axis.hi], [0.1, 1000]);
  assert.deepEqual(
    axis.ticks.map((t) => t.text),
    ["0.1", "1", "10", "100", "1,000"],
  );
  assert.ok(logAxis(number, 1e-6, 1e9).ticks.length <= 6);
  assert.equal(logAxis(number, 5, 5).ticks.length, 2);
});

const WIDE = 300;
const room = (c: TimeChart, slots?: ReturnType<typeof slotsOf>) => {
  const place = (at: number) => (slots ? ((slots.of(at) + 0.5) / slots.times.length) * WIDE : c.to > c.from ? ((at - c.from) / (c.to - c.from)) * WIDE : WIDE / 2);
  return { left: 0, right: WIDE, place, measure: (text: string) => text.length * 8 };
};
const under = (c: TimeChart, columns?: ReturnType<typeof slotsOf>) => timeTicks(c, room(c, columns), columns?.times).map((t) => t.text);

test("the times under a line are round ones, as many as fit", () => {
  assert.deepEqual(under(chart(["2026-12-22T19:00", "2026-12-22T19:20"])), ["19:00", "19:05", "19:10", "19:15", "19:20"]);
  assert.deepEqual(under(chart(["2026-12-20T06:00", "2026-12-22T18:00"])), ["12:00", "12월 21일", "12:00", "12월 22일", "12:00"]);
  assert.deepEqual(under(chart(["2025-10-01T00:00", "2026-07-01T00:00"], { grain: "month" })), ["11월", "2026년", "3월", "5월", "7월"]);
  assert.deepEqual(under(chart(["2026-12-22T19:07", "2026-12-22T19:08"])), ["19:07", "19:08"]);
  assert.deepEqual(under(chart(["2026-12-22T19:00"])), ["19:00"]);
  assert.deepEqual(under(chart(["2026-12-22T10:00:00.100", "2026-12-22T10:00:00.900"], { grain: "second" })), ["10:00:00"], "the same words once");
  const ticks = timeTicks(chart(["2026-12-22T19:00", "2026-12-22T19:20"]), room(chart(["2026-12-22T19:00", "2026-12-22T19:20"])));
  assert.ok(ticks[0].x === 0 && ticks.at(-1)!.x === WIDE - 40, "the words stay inside");
});

test("columns are written under with their own times", () => {
  const daily = chart(
    Array.from({ length: 60 }, (_, i) => new Date(clock("2026-10-21T00:00") + i * 86_400_000).toISOString().slice(0, 16)),
    { form: "columns", grain: "day" },
  );
  assert.deepEqual(under(daily, slotsOf(daily)), ["11월", "12월"], "the first days of months, rather than days any number apart");
  const odd = chart(["2026-12-22T10:07", "2026-12-22T10:17", "2026-12-22T10:27"], { form: "columns" });
  assert.deepEqual(under(odd, slotsOf(odd)), ["10:07", "10:17", "10:27"]);
});

test("columns stand in even places, and a time belongs to the one whose period holds it", () => {
  const gap = slotsOf(chart(["2026-12-01T00:00", "2026-12-02T00:00", "2026-12-05T00:00"], { form: "columns", grain: "day" }));
  assert.equal(gap.times.length, 5);
  assert.deepEqual(
    ["2026-12-01T00:00", "2026-12-02T12:00", "2026-12-05T00:00"].map((t) => gap.of(clock(t))),
    [0, 1, 4],
  );
  const months = slotsOf(chart(["2026-01-01T00:00", "2026-02-01T00:00", "2026-04-01T00:00"], { form: "columns", grain: "month" }));
  assert.deepEqual(months.times, ["2026-01", "2026-02", "2026-03", "2026-04"].map((m) => clock(`${m}-01T00:00`)));
  const jitter = slotsOf(chart(["2026-12-22T10:00:00", "2026-12-22T10:01:02", "2026-12-22T10:02:01"], { form: "columns", grain: "second" }));
  assert.deepEqual([jitter.times.length, jitter.of(clock("2026-12-22T10:01:02"))], [3, 1]);
  const uneven = slotsOf(chart(["2026-12-22T10:00", "2026-12-22T10:04", "2026-12-22T10:10"], { form: "columns" }));
  assert.deepEqual([uneven.times.length, uneven.of(clock("2026-12-22T10:09"))], [3, 1]);
});

test("lines share a plot while their unit is one and their sizes are near", () => {
  const plots = (own: ChartSeries[], more: Partial<TimeChart> = {}) => plotsOf(chart(["2026-12-22T10:00"], { series: own, ...more }));
  assert.deepEqual(plots([series([200]), series([30]), series([19])]), [[0, 1], [2]]);
  assert.deepEqual(plots([series([200]), series([3]), series([0])], { log: true }), [[0, 1, 2]]);
  assert.deepEqual(plots([series([1], { unit: { kind: "seconds" } }), series([1], { unit: { kind: "percent" } }), series([2], { unit: { kind: "seconds" } })]), [[0, 2], [1]]);
  assert.deepEqual(plots([series([5]), series([4])], { form: "columns" }), [[0], [1]]);
  assert.deepEqual(plots([series([5]), series([4])], { form: "columns", peak: "9" }), [[0, 1]], "columns that stack");
});

test("series that leave out their times have those of the one before; small lines share one scale", () => {
  const c = chart(["2026-12-22T10:00", "2026-12-22T10:10"], { form: "sparks" });
  c.series.push(series([27, 13]));
  assert.deepEqual(timesOf(c)[1], timesOf(c)[0]);
  c.series[0].values = [20, 14];
  const { lo, hi } = sparkAxis(c);
  assert.deepEqual([lo, hi], [10, 30]);
});

test("a line is lifted where samples are missing, and a point with none beside it is told apart", () => {
  const { path, alone } = linePath([[0, 1], [10, 2], [20, 3], [30, 4]], [2, 3]);
  assert.equal(path, "M0.0 1.0L10.0 2.0M20.0 3.0M30.0 4.0");
  assert.deepEqual(alone, [2, 3]);
  assert.deepEqual(linePath([[5, 5]]).alone, [0]);
  assert.equal(columnPath(10, 0, 20, 100, true), "M10 100V4Q10 0 14 0H26Q30 0 30 4V100Z");
  assert.equal(columnPath(10, 99, 20, 100, true), "M10 100V100Q10 99 11 99H29Q30 99 30 100V100Z", "no rounder than it is high");
});

test("times and ranges leave out what goes without saying", () => {
  const now = new Date("2026-12-22T12:00:00Z");
  const span = (from: string, to: string, last: Parameters<typeof chartSpan>[2]) => plain(chartSpan(clock(from), clock(to), last, now));
  const moment = (at: string, from: string, to: string, last: Parameters<typeof chartMoment>[3]) => plain(chartMoment(clock(at), clock(from), clock(to), last));
  assert.equal(span("2026-12-22T19:00", "2026-12-22T19:20", "minute"), "12월 22일 19:00–19:20");
  assert.equal(span("2026-12-21T23:50", "2026-12-22T00:10", "minute"), "12월 21일 23:50 – 12월 22일 00:10");
  assert.equal(span("2026-12-01T00:00", "2026-12-07T00:00", "day"), "12월 1일–7일");
  assert.equal(span("2026-12-30T00:00", "2027-01-02T00:00", "day"), "2026년 12월 30일 – 2027년 1월 2일");
  assert.equal(span("2026-09-01T00:00", "2026-12-01T00:00", "month"), "2026년 9월–12월");
  assert.equal(span("2022-01-01T00:00", "2025-01-01T00:00", "year"), "2022년–2025년");
  assert.equal(span("2026-12-22T10:00", "2026-12-22T10:00", "minute"), "12월 22일 10:00");
  assert.equal(moment("2026-12-22T19:05", "2026-12-22T19:00", "2026-12-22T19:20", "minute"), "19:05");
  assert.equal(moment("2026-12-22T00:05", "2026-12-21T19:00", "2026-12-22T19:20", "minute"), "12월 22일 00:05");
  assert.equal(moment("2026-12-02T00:00", "2026-12-01T00:00", "2026-12-07T00:00", "day"), "12월 2일");
  assert.equal(moment("2026-12-31T00:00", "2026-12-30T00:00", "2027-01-02T00:00", "day"), "2026년 12월 31일");
  assert.equal(moment("2026-10-01T00:00", "2026-09-01T00:00", "2026-12-01T00:00", "month"), "10월");
  assert.equal(moment("2023-01-01T00:00", "2023-01-01T00:00", "2023-01-01T00:00", "year"), "2023년");
  english(() => {
    assert.equal(span("2026-12-22T19:00", "2026-12-22T19:20", "minute"), "Dec 22, 7:00 – 7:20 PM");
    assert.equal(span("2026-12-01T00:00", "2026-12-07T00:00", "day"), "Dec 1 – 7");
    assert.equal(moment("2026-12-22T19:05", "2026-12-22T19:00", "2026-12-22T19:20", "minute"), "7:05 PM");
    assert.equal(plain(chartTime(clock("2026-12-22T19:05:09"), "month", "second")), "Dec 22, 7:05:09 PM");
  });
});

test("Claude Code's remarks are said in the app's language, and others as they are", () => {
  const said: [note: string, ko: string, en: string][] = [
    ["1 missing sample, left blank where the gap is wide enough to see", "값이 없는 시점 1개는 비워 두었습니다", "1 missing sample left blank"],
    ["6 bars not shown: these are the 24 largest of 30", "30개 중 큰 24개만 표시합니다", "The 24 largest of 30"],
    ["2 series not shown (a, b (old)): these are the 8 largest of 10", "10개 중 큰 8개만 표시합니다 (제외: a, b (old))", "The 8 largest of 10 (not shown: a, b (old))"],
    ["1 series not shown (a): a chart has at most 3 plots", "그래프는 3개까지 표시합니다 (제외: a)", "At most 3 plots (not shown: a)"],
    ["4 parts drawn as one: these are the 8 largest of 12", "작은 4개는 하나로 합쳐 표시합니다", "The 4 smallest are drawn as one"],
    ["1 with no value, not drawn: c", "값이 없는 1개는 표시하지 않습니다 (c)", "1 without a value not shown (c)"],
    ["2 cells of n not read: -10 (a log scale cannot show it), x (not a number)", "n 열에서 읽지 못한 값 2개: -10 (로그 눈금에 표시할 수 없음), x (숫자 아님)", "2 cells of n not read: -10 (a log scale can't show it), x (not a number)"],
    ["mark late at 2026-12-20 not drawn: outside the times drawn", "범위 밖의 표식은 표시하지 않습니다: late (2026-12-20)", "Mark outside the times shown: late (2026-12-20)"],
    ["drawn as bars, not as columns: k holds names, not times", "k 열이 시간이 아니어서 가로 막대로 표시합니다", "Shown as bars, as k holds no times"],
    ["rows combined by mean", "같은 항목의 값은 평균으로 합쳤습니다", "Rows combined by mean"],
    ["something new", "something new", "something new"],
  ];
  for (const [note, ko] of said) assert.equal(remarkText(note), ko);
  assert.deepEqual([nameText("3 others", true), nameText("3 others")], ["기타 3개", "3 others"]);
  english(() => {
    for (const [note, , en] of said) assert.equal(remarkText(note), en);
    assert.equal(nameText("3 others", true), "3 others");
  });
});

test("names too long to show leave out the start all of them share", () => {
  const path = "packages/mobile/web/src/components/";
  const cut = (names: string[]) => names.map((name) => name.slice(sharedStart(names).length));
  assert.equal(sharedStart([`${path}Chat.tsx`, `${path}Composer.tsx`]), path);
  assert.deepEqual(cut(["GET /api/v2/teams/{team}/members", "GET /api/v2/teams/{team}/projects"]), ["members", "projects"]);
  assert.deepEqual(cut(["GET /api/v2/teams/{team}/logs", "GET /api/v2/teams/{team}/logs?page=2"]), ["logs", "logs?page=2"], "one the start of the other");
  assert.deepEqual(cut(["checkout-service-production-eu-1", "checkout-service-production-us-1"]), ["eu-1", "us-1"], "a part of a word, where no other cut is near");
  assert.deepEqual(cut([`${"가나다라".repeat(5)}마`, `${"가나다라".repeat(5)}바`]), ["마", "바"], "anywhere, in a name with no parts");
  assert.deepEqual(cut(["서울특별시 강남구 역삼동 첫째 지점", "서울특별시 강남구 역삼동 둘째 지점"]), ["첫째 지점", "둘째 지점"], "wide letters are fewer to a line");
  assert.deepEqual(cut([`${"a".repeat(24)}👩‍💻`, `${"a".repeat(24)}👩‍🔬`]), ["👩‍💻", "👩‍🔬"], "no letter is cut in two");
  for (const names of [
    ["response time web-1", "response time web-2"],
    [`${path}Chat.tsx`],
    [`${path}Chat.tsx`, `${path}Chat.tsx`],
    [`${path}Chat.tsx`, `${path}Items.tsx`, "README.md"],
    ["src/a/very/long/way/down/to/one.ts", "src/b/very/long/way/down/to/one.ts"],
    ["", path],
    [],
  ])
    assert.equal(sharedStart(names), "", JSON.stringify(names));
  assert.deepEqual([nameText(`${path}Chat.tsx`, undefined, path), nameText("3 others", true, path)], ["…Chat.tsx", "기타 3개"]);
});
