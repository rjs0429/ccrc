import type { ChartGrain } from "../../../broker/src/protocol.ts";
import { lang, locale } from "./index.ts";

// Dates, times and numbers as the current language writes them. Korean keeps its own forms; English takes the
// locale's (en-US: "Oct 15", "4:07 PM").
const two = (n: number) => String(n).padStart(2, "0");
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

const dates = new Map<string, Intl.DateTimeFormat>();
const numbers = new Map<string, Intl.NumberFormat>();

function dateFormat(o: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale()} ${JSON.stringify(o)}`;
  let f = dates.get(key);
  if (!f) dates.set(key, (f = new Intl.DateTimeFormat(locale(), o)));
  return f;
}

const valid = (d: Date) => !Number.isNaN(d.getTime());

// most, least: how many decimals it may and must have.
export function num(n: number, most = 3, least = 0): string {
  const key = `${locale()} ${most} ${least}`;
  let f = numbers.get(key);
  if (!f) numbers.set(key, (f = new Intl.NumberFormat(locale(), { maximumFractionDigits: most, minimumFractionDigits: least })));
  return f.format(n);
}

// "16:07" / "4:07 PM"; nothing for a time that does not read.
export function clock(at?: Date | string | number): string {
  if (at === undefined || at === "") return "";
  const d = new Date(at);
  if (!valid(d)) return "";
  return lang() === "ko" ? `${two(d.getHours())}:${two(d.getMinutes())}` : dateFormat({ hour: "numeric", minute: "2-digit" }).format(d);
}

// "10월 18일" / "Oct 18".
export function monthDay(d: Date): string {
  return lang() === "ko" ? `${d.getMonth() + 1}월 ${d.getDate()}일` : dateFormat({ month: "short", day: "numeric" }).format(d);
}

// A date line: "10월 15일 (목)" / "Thu, Oct 15", with the year for another year than now's.
export function dayLabel(at: Date, now = new Date()): string {
  const year = at.getFullYear() !== now.getFullYear();
  if (lang() !== "ko") return dateFormat({ weekday: "short", month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) }).format(at);
  const day = `${at.getMonth() + 1}월 ${at.getDate()}일 (${WEEKDAYS[at.getDay()]})`;
  return year ? `${at.getFullYear()}년 ${day}` : day;
}

// The full local date and time: "2026년 10월 15일 (목) 16:07:05" / "Thu, Oct 15, 2026, 4:07:05 PM".
export function fullTime(at: Date): string {
  if (lang() !== "ko") return dateFormat({ weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }).format(at);
  return `${at.getFullYear()}년 ${dayLabel(at, at)} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}

// "10월 18일 16:07" / "Oct 18, 4:07 PM".
export function dateTime(at: Date): string {
  return lang() === "ko" ? `${monthDay(at)} ${clock(at)}` : dateFormat({ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);
}

// "10/18 16:07" / "10/18, 4:07 PM".
export function shortDateTime(at: Date): string {
  return lang() === "ko" ? `${at.getMonth() + 1}/${at.getDate()} ${clock(at)}` : dateFormat({ month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);
}

// The time a chart's own clock shows: at gives it as if that clock were UTC.
const GRAINS: ChartGrain[] = ["year", "month", "day", "minute", "second"];

function chartWords(at: number, last: ChartGrain): string[] {
  const d = new Date(at);
  const time = [d.getUTCHours(), d.getUTCMinutes(), ...(last === "second" ? [d.getUTCSeconds()] : [])].map(two).join(":");
  return [`${d.getUTCFullYear()}년`, `${d.getUTCMonth() + 1}월`, `${d.getUTCDate()}일`, time].slice(0, Math.min(4, GRAINS.indexOf(last) + 1));
}

function chartFormat(first: ChartGrain, last: ChartGrain): Intl.DateTimeFormat {
  const from = GRAINS.indexOf(first);
  const to = GRAINS.indexOf(last);
  return dateFormat({
    ...(from === 0 ? { year: "numeric" } : {}),
    ...(from <= 1 && to >= 1 ? { month: "short" } : {}),
    ...(from <= 2 && to >= 2 ? { day: "numeric" } : {}),
    ...(to >= 3 ? { hour: "numeric", minute: "2-digit" } : {}),
    ...(to === 4 ? { second: "2-digit" } : {}),
    timeZone: "UTC",
  });
}

// From the unit first to the unit last: month to minute is "12월 22일 19:05" / "Dec 22, 7:05 PM".
export function chartTime(at: number, first: ChartGrain, last: ChartGrain): string {
  if (lang() !== "ko") return chartFormat(first, last).format(at);
  return chartWords(at, last).slice(Math.min(3, GRAINS.indexOf(first))).join(" ");
}

// One of the times between from and to, without the year or the day that they share.
export function chartMoment(at: number, from: number, to: number, last: ChartGrain): string {
  const [a, b] = [from, to].map((ms) => chartWords(ms, "day"));
  const day = last === "minute" || last === "second" ? a.join() !== b.join() : true;
  return chartTime(at, last === "year" || a[0] !== b[0] ? "year" : day ? "month" : "minute", last);
}

// "12월 22일 19:00–19:20" / "Dec 22, 7:00 – 7:20 PM", with the years when one is not now's or no day is told.
export function chartSpan(from: number, to: number, last: ChartGrain, now = new Date()): string {
  const years = last === "year" || last === "month" || [from, to].some((at) => new Date(at).getUTCFullYear() !== now.getFullYear());
  const first = years ? "year" : "month";
  if (lang() !== "ko") return chartFormat(first, last).formatRange(from, to);
  const [a, b] = [from, to].map((at) => chartWords(at, last));
  const start = a.slice(years ? 0 : 1).join(" ");
  let same = a.findIndex((word, i) => word !== b[i]);
  if (same < 0) return start;
  // The day of a time comes with its month.
  if (same === 2 && a.length > 3) same = 1;
  const end = b.slice(same).join(" ");
  return `${start}${end.includes(" ") ? " – " : "–"}${end}`;
}
