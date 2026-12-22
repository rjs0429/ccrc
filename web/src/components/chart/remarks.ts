import { t } from "../../i18n/index.ts";
import { shownText } from "../../unseen.ts";

// The name of a series or part, less a start it has; Claude Code calls what it draws as one "3 others".
export const nameText = (name: string, rest?: boolean, start = ""): string =>
  rest ? t("기타 {n}개", { n: parseInt(name) }) : `${start && "…"}${shownText(name.slice(start.length))}`;

const WIDE = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Extended_Pictographic}]/u;
// How many letters of a name show wherever it is drawn, and how early names have to differ to be told apart.
const FITS = 24;
const NEAR = 12;
// Where a name may be cut: after a part of a path or a sentence, else after a part of a word.
const EDGES = [/[/\\\s.:]/, /[^\p{L}\p{N}]/u];

// The start that all names share, where they are too long to show whole and differ late. A letter of each is left at least.
export function sharedStart(names: string[]): string {
  if (new Set(names).size < 2) return "";
  const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const all = names.map((name) => Array.from(letters.segment(name), (s) => s.segment));
  if (all.every((name) => name.reduce((n, c) => n + (WIDE.test(c) ? 1.5 : 1), 0) <= FITS)) return "";
  const least = Math.min(...all.map((name) => name.length)) - 1;
  const shared = all[0].slice(0, Math.max(0, all[0].findIndex((c, i) => i >= least || all.some((name) => name[i] !== c))));
  if (shared.length < NEAR) return "";
  const cut = EDGES.map((edge) => shared.findLastIndex((c) => edge.test(c)) + 1).find((n) => n && shared.length - n < NEAR);
  return shared.slice(0, cut).join("");
}

const N = String.raw`([\d,]+)`;
const REMARKS: [RegExp, (m: string[]) => string][] = [
  [new RegExp(`^${N} missing samples?, left blank`), ([, n]) => t("값이 없는 시점 {n}개는 비워 두었습니다", { n })],
  [new RegExp(`^${N} (?:bars?|series) not shown: these are the ${N} largest of ${N}$`), ([, , shown, all]) => t("{all}개 중 큰 {shown}개만 표시합니다", { all, shown })],
  [new RegExp(`^${N} (?:bars?|series) not shown \\((.*)\\): these are the ${N} largest of ${N}$`), ([, , names, shown, all]) => t("{all}개 중 큰 {shown}개만 표시합니다 (제외: {names})", { all, shown, names })],
  [new RegExp(`^${N} series not shown \\((.*)\\): a chart has at most ${N} plots$`), ([, , names, most]) => t("그래프는 {most}개까지 표시합니다 (제외: {names})", { most, names })],
  [new RegExp(`^${N} (?:parts|series) drawn as one: `), ([, n]) => t("작은 {n}개는 하나로 합쳐 표시합니다", { n })],
  [new RegExp(`^${N} (?:parts|series) drawn as one \\((.*)\\): `), ([, n, names]) => t("작은 {n}개는 하나로 합쳐 표시합니다 ({names})", { n, names })],
  [new RegExp(`^${N} with no value, not drawn: (.*)$`), ([, n, names]) => t("값이 없는 {n}개는 표시하지 않습니다 ({names})", { n, names })],
  [
    new RegExp(`^${N} cells? of (.*?) not read: (.*)$`),
    ([, n, column, cells]) =>
      t("{column} 열에서 읽지 못한 값 {n}개: {cells}", {
        n,
        column,
        cells: cells.replaceAll("(not a number)", t("(숫자 아님)")).replaceAll("(a log scale cannot show it)", t("(로그 눈금에 표시할 수 없음)")),
      }),
  ],
  [/^mark (?:(.*) )?at (.+) not drawn: outside the times drawn$/, ([, label, at]) => t("범위 밖의 표식은 표시하지 않습니다: {mark}", { mark: label ? `${label} (${at})` : at })],
  [/^the last point may still be filling/, () => t("마지막 값은 아직 집계 중일 수 있습니다")],
  [/^drawn as bars, not as columns: (.*) holds names, not times$/, ([, column]) => t("{column} 열이 시간이 아니어서 가로 막대로 표시합니다", { column })],
  [/^(.*) equals the sum of the other parts/, ([, name]) => t("{name} 항목이 나머지의 합과 같습니다", { name })],
  [/^rows combined by mean$/, () => t("같은 항목의 값은 평균으로 합쳤습니다")],
  [/^rows combined by max$/, () => t("같은 항목의 값은 최댓값으로 합쳤습니다")],
  [/^rows combined by min$/, () => t("같은 항목의 값은 최솟값으로 합쳤습니다")],
];

// Claude Code's remark on a chart in the app's language, or as Claude Code wrote it.
export function remarkText(note: string): string {
  for (const [form, said] of REMARKS) {
    const m = form.exec(note);
    if (m) return said(m);
  }
  return note;
}
