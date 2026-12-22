import { Fragment, memo, useMemo } from "react";
import type { ChartInfo } from "../../../../broker/src/protocol.ts";
import { chartSpan } from "../../i18n/format.ts";
import { t } from "../../i18n/index.ts";
import { shownText } from "../../unseen.ts";
import { momentText } from "./parts.tsx";
import { Plots } from "./Plots.tsx";
import { remarkText, sharedStart } from "./remarks.ts";
import { Bars, Share, Sparks, groupEnds } from "./Rows.tsx";
import { sparkAxis, type TimeChart } from "./scale.ts";

function timeFacts(chart: TimeChart): (string | false | undefined)[] {
  const ticks = chart.form === "sparks" ? sparkAxis(chart).ticks : [];
  return [
    chartSpan(chart.from, chart.to, chart.grain),
    chart.zone,
    chart.log && t("로그 눈금"),
    chart.peak && t("합계 최대 {value}", { value: chart.peak }),
    ticks.length > 0 && t("눈금 {from} – {to}", { from: ticks[0].text, to: ticks.at(-1)!.text }),
  ];
}

function Caption({ chart }: { chart: ChartInfo }) {
  const facts = [chart.measure && shownText(chart.measure), ...("series" in chart ? timeFacts(chart) : [])].filter(Boolean);
  return (
    <div className="text-xs text-muted">
      {facts.map((fact, i) => (
        <Fragment key={i}>
          {i > 0 && " · "}
          <span className="inline-block max-w-full">{fact}</span>
        </Fragment>
      ))}
    </div>
  );
}

// What the names beside a chart's marks leave out, and those of its legend where they are others.
function startsOf(chart: ChartInfo): { start: string; legend: string } {
  if ("series" in chart) return { start: sharedStart(chart.series.flatMap((s) => (s.rest ? [] : [s.name]))), legend: "" };
  if (chart.form === "bars" && groupEnds(chart.bars)) return { start: sharedStart(chart.bars.map((b) => b.group!)), legend: sharedStart(chart.names ?? []) };
  return { start: sharedStart(chart.bars.flatMap((b) => (b.rest ? [] : [b.label]))), legend: "" };
}

function Picture({ chart, start, legend }: { chart: ChartInfo; start: string; legend: string }) {
  if ("series" in chart) return chart.form === "sparks" ? <Sparks chart={chart} start={start} /> : <Plots chart={chart} start={start} />;
  return chart.form === "share" ? <Share chart={chart} start={start} /> : <Bars chart={chart} start={start} legend={legend} />;
}

// A chart Claude drew with Claude Code's chart tool, in the app's own marks and colours.
export const Chart = memo(function Chart({ chart }: { chart: ChartInfo }) {
  const { start, legend } = useMemo(() => startsOf(chart), [chart]);
  return (
    <div className="px-3 pb-3" data-chart={chart.form}>
      <div className="selectable mb-2">
        {chart.title && <div className="text-[14px] leading-snug font-medium">{shownText(chart.title)}</div>}
        <Caption chart={chart} />
        {[...new Set([legend, start])].filter(Boolean).map((left) => (
          <div key={left} className="text-xs text-muted" data-chart-start>
            … = {shownText(left)}
          </div>
        ))}
      </div>
      <Picture chart={chart} start={start} legend={legend} />
      {"series" in chart && chart.marks && (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs" data-chart-marks>
          {chart.marks.map((m, i) => (
            <span key={i} className="min-w-0">
              <span className="text-muted">{momentText(m.at, chart)}</span> {shownText(m.label)}
            </span>
          ))}
        </div>
      )}
      {chart.notes && (
        <div className="selectable mt-2 space-y-0.5 text-xs text-muted" data-chart-notes>
          {chart.notes.map((note, i) => (
            <div key={i}>{shownText(remarkText(note))}</div>
          ))}
        </div>
      )}
    </div>
  );
});
