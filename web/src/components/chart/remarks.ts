import { t } from "../../i18n/index.ts";
import { shownText } from "../../unseen.ts";

// The name of a series or part; Claude Code calls what it draws as one "3 others".
export const nameText = (name: string, rest?: boolean): string => (rest ? t("기타 {n}개", { n: parseInt(name) }) : shownText(name));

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
