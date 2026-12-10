import type { ReactNode } from "react";
import { t, tc } from "../../i18n/index.ts";
import { Icon, Spinner } from "../ui.tsx";
import { showBand, useBand, type Line } from "./changes.ts";

// The undo of a saved change: a soft accent pill, its touch area 44px tall around it.
export function UndoPill({ onClick, label = tc("undo", "되돌리기"), busy }: { onClick: () => void; label?: string; busy?: boolean }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      disabled={busy}
      className="relative inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2.5 text-[13px] font-medium text-accent after:absolute after:inset-x-0 after:-inset-y-2 disabled:opacity-60"
      data-undo
    >
      {busy ? <Spinner className="size-3.5" /> : <Icon.undo className="size-3.5" />}
      {label}
    </button>
  );
}

// A value before and after a change, the old one struck through.
export function Shift({ before, after }: { before: ReactNode; after: ReactNode }) {
  return (
    <>
      <s className="text-muted decoration-muted/60">{before}</s>
      <span className="text-muted">{" → "}</span>
      <span>{after}</span>
    </>
  );
}

// The second line of a row changed on this screen: "✓ before → after · Undo" while saved, red when the save failed,
// told apart when the value changed elsewhere meanwhile. `text` is the change in the row's words.
export function ChangeLine({ line, text }: { line: Line; text?: ReactNode }) {
  const said = text ?? line.what;
  if (line.state === "failed") {
    return (
      <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-danger" role="alert" data-change-line="failed">
        <span>{line.error ?? t("저장하지 못했습니다")}</span>
        {line.retry && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              line.retry?.();
            }}
            className="relative font-medium underline underline-offset-2 after:absolute after:-inset-3"
          >
            {t("다시 시도")}
          </button>
        )}
      </span>
    );
  }
  if (line.state === "conflict") {
    return (
      <span className="mt-0.5 block text-xs text-warn" data-change-line="conflict">
        {line.error ?? t("그동안 다른 곳에서 변경되어 되돌리지 않았습니다")}
      </span>
    );
  }
  return (
    <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs" data-change-line={line.state}>
      <span className="inline-flex min-w-0 items-center gap-1">
        {line.state === "busy" ? <Spinner className="size-3 shrink-0 text-muted" /> : <Icon.check className="size-3.5 shrink-0 text-ok" />}
        <span className="min-w-0 break-words">{said}</span>
      </span>
      {line.undo && <UndoPill onClick={line.undo} busy={line.state === "busy"} />}
    </span>
  );
}

// What a row marks of its line: a fresh save tints the row for a moment.
export const changedMark = (line?: Line): string | undefined => (line ? (line.state === "done" ? "fresh" : line.state) : undefined);

// A list or sheet with nothing in it: an icon, a title, a line more and, when there is one, what to do.
export function EmptyState({ icon, title, detail, action }: { icon: ReactNode; title: string; detail?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-6 py-8 text-center" data-empty-state>
      <span className="mb-1 text-muted">{icon}</span>
      <div className="text-[15px] font-medium">{title}</div>
      {detail && <p className="max-w-xs text-[13px] break-keep text-pretty text-muted">{detail}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

// The band under the header of the screen on show, for a conflict or a lost connection; it goes when closed.
export function ScreenBand() {
  const band = useBand();
  if (!band) return null;
  return (
    <div
      className={`flex items-center gap-2 px-safe-4 py-1.5 text-[13px] text-white ${band.tone === "danger" ? "bg-danger/90" : "bg-warn/90"}`}
      role="status"
      data-screen-band={band.tone}
    >
      <span className="min-w-0 flex-1 break-words">{band.text}</span>
      {band.action && (
        <button type="button" onClick={band.action.run} className="min-h-11 shrink-0 px-2 font-semibold">
          {band.action.label}
        </button>
      )}
      <button type="button" onClick={() => showBand()} aria-label={t("닫기")} className="-mr-2 flex size-11 shrink-0 items-center justify-center">
        <Icon.x className="size-4" />
      </button>
    </div>
  );
}

// The header button that opens a screen's change history.
export function HistoryButton({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} aria-label={t("변경 기록")} className="-m-1 flex size-11 items-center justify-center rounded-lg" data-history-open>
      <Icon.history />
    </button>
  );
}
