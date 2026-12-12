import { Fragment, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { t } from "../i18n/index.ts";
import { useLayer } from "../nav.ts";
import { useFits } from "../viewport.ts";
import { useDragClose } from "./useDragClose.ts";

type IconProps = { className?: string };

function svg(path: ReactNode, viewBox = "0 0 24 24") {
  return ({ className = "size-5" }: IconProps) => (
    <svg viewBox={viewBox} className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {path}
    </svg>
  );
}

export const Icon = {
  back: svg(<path d="M15 18l-6-6 6-6" />),
  plus: svg(<path d="M12 5v14M5 12h14" />),
  gear: svg(
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" />
    </>,
  ),
  send: svg(<path d="M12 19V5M5 12l7-7 7 7" />),
  arrowDown: svg(<path d="M12 5v14M19 12l-7 7-7-7" />),
  paperclip: svg(<path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" />),
  file: svg(
    <>
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
      <path d="M14 2v6h6M16 13H8M16 17H8" />
    </>,
  ),
  zap: ({ className = "size-3" }: IconProps) => (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path d="M13.5 2 4 13.5h6.5L9.5 22 20 9.5h-6.5z" fill="currentColor" />
    </svg>
  ),
  stop: ({ className = "size-4" }: IconProps) => (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
    </svg>
  ),
  check: svg(<path d="M20 6L9 17l-5-5" />),
  x: svg(<path d="M18 6L6 18M6 6l12 12" />),
  shield: svg(<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />),
  chevronDown: svg(<path d="M6 9l6 6 6-6" />),
  chevronRight: svg(<path d="M9 18l6-6-6-6" />),
  dots: svg(
    <>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </>,
  ),
  image: svg(
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="M21 15l-5-5L5 21" />
    </>,
  ),
  camera: svg(
    <>
      <path d="M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z" />
      <circle cx="12" cy="13" r="4" />
    </>,
  ),
  folder: svg(<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />),
  agents: svg(
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="12" r="2" />
      <path d="M6 7v10M6 9c0 3 3 3 6 3h4" />
    </>,
  ),
  search: svg(
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M21 21l-4.3-4.3" />
    </>,
  ),
  refresh: svg(
    <>
      <path d="M21 12a9 9 0 11-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
    </>,
  ),
  pencil: svg(
    <>
      <path d="M17 3a2.85 2.83 0 114 4L7.5 20.5 2 22l1.5-5.5z" />
      <path d="M15 5l4 4" />
    </>,
  ),
  copy: svg(
    <>
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
    </>,
  ),
  archive: svg(
    <>
      <rect x="2" y="3" width="20" height="5" rx="1" />
      <path d="M4 8v11a2 2 0 002 2h12a2 2 0 002-2V8M10 12h4" />
    </>,
  ),
  unarchive: svg(
    <>
      <rect x="2" y="3" width="20" height="5" rx="1" />
      <path d="M4 8v11a2 2 0 002 2h2M20 8v11a2 2 0 01-2 2h-2M9 15l3-3 3 3M12 12v9" />
    </>,
  ),
  branch: svg(
    <>
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M6 3v12M18 9a9 9 0 01-9 9" />
    </>,
  ),
  bell: svg(<path d="M6 8a6 6 0 0112 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 003.4 0" />),
  bellOff: svg(<path d="M8.7 3A6 6 0 0118 8c0 2.2.3 3.9.7 5.2M6.3 6.3A6 6 0 006 8c0 7-3 9-3 9h14M10.3 21a1.94 1.94 0 003.4 0M2 2l20 20" />),
  eyeOff: svg(<path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24M1 1l22 22" />),
  pin: svg(<path d="M12 17v5M9 10.76a2 2 0 01-1.11 1.79l-1.78.9A2 2 0 005 15.24V16a1 1 0 001 1h12a1 1 0 001-1v-.76a2 2 0 00-1.11-1.79l-1.78-.9A2 2 0 0115 10.76V7a1 1 0 011-1 2 2 0 000-4H8a2 2 0 000 4 1 1 0 011 1z" />),
  undo: svg(<path d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 010 11H11" />),
  history: svg(<path d="M3 3v5h5M3.05 13A9 9 0 106 5.3L3 8M12 7v5l4 2" />),
  trash: svg(<path d="M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6M10 11v6M14 11v6" />),
  terminal: svg(
    <>
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="M6 9l3 3-3 3M12 15h5" />
    </>,
  ),
  keyboard: svg(
    <>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M10 13h4M7 16h10" />
    </>,
  ),
};

export function Spinner({ className = "size-4" }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={`${className} animate-spin`} aria-hidden>
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth={3} opacity={0.2} />
      <path d="M21 12a9 9 0 00-9-9" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" />
    </svg>
  );
}

// A skeleton draws what is loading in outline, in its place and size, so nothing moves when it comes. It shows only once
// the content is later than SKELETON_DELAY_MS (styles.css), or at once in place of one that was showing (whose layout
// effect cleanup runs first in the same commit), so one screen's outline goes on into the next one's.
const SKELETON_DELAY_MS = 200;
const SKELETON_HANDOFF_MS = 150;
let skeletonLeft = -Infinity;

// The place of content on its way: busy for assistive technology, which reads `label` (none when "", for a place whose
// text around already says it); `note` is said on screen too, above the outline, for a wait that may be long.
export function Skeleton({ label, note, className = "", children }: { label?: string; note?: string; className?: string; children: ReactNode }) {
  const [now, setNow] = useState(false);
  useLayoutEffect(() => {
    const at = performance.now();
    const handed = at - skeletonLeft < SKELETON_HANDOFF_MS;
    if (handed) setNow(true);
    return () => {
      if (handed || performance.now() - at >= SKELETON_DELAY_MS) skeletonLeft = performance.now();
    };
  }, []);
  return (
    <div aria-busy="true" className={className} data-skeleton={now ? "now" : ""}>
      {note ? <p className="px-1 pb-2 text-sm text-muted">{note}</p> : label !== "" && <span className="sr-only">{label ?? t("불러오는 중…")}</span>}
      {children}
    </div>
  );
}

// The pieces. A line takes the height of a line of text in its class's font size and line height.
export function SkeletonLine({ className = "text-[15px]", width = "100%" }: { className?: string; width?: string }) {
  return (
    <span className={`flex h-lh items-center ${className}`} aria-hidden>
      <span className="skeleton h-[0.75em] rounded" style={{ width }} />
    </span>
  );
}

export function SkeletonBlock({ className = "" }: { className?: string }) {
  return <span className={`skeleton block ${className}`} aria-hidden />;
}

export function SkeletonCircle({ className = "size-5" }: { className?: string }) {
  return <span className={`skeleton block shrink-0 rounded-full ${className}`} aria-hidden />;
}

const LONG = ["72%", "54%", "64%", "46%", "80%", "58%"];
const SHORT = ["38%", "52%", "30%", "44%", "34%", "48%"];
const TEXT = ["100%", "94%", "97%", "88%"];
export const skeletonWidth = (n: number, short?: boolean) => (short ? SHORT : LONG)[n % LONG.length];

// How many rows of `rowPx` fill the screen's height: an outline goes no further.
export const screenRows = (rowPx: number) => Math.max(1, Math.ceil(window.innerHeight / rowPx));

// Rows of a list. `row` lays a row out as the real one (padding, gap, border); `lead` and `trail` are what start and end
// it, `title` and `meta` the font sizes of its two lines (meta null: one line), `metaClass` what sets the second line off.
export function SkeletonRows({
  count,
  row = "flex items-center gap-3 px-4 py-3",
  lead,
  trail,
  title = "text-[15px]",
  meta = "text-xs",
  metaClass = "",
}: {
  count: number;
  row?: string;
  lead?: ReactNode;
  trail?: ReactNode;
  title?: string;
  meta?: string | null;
  metaClass?: string;
}) {
  return (
    <>
      {Array.from({ length: count }, (_, n) => (
        <div key={n} className={row} aria-hidden data-skeleton-row>
          {lead}
          <span className="min-w-0 flex-1">
            <SkeletonLine className={title} width={skeletonWidth(n)} />
            {meta !== null && <SkeletonLine className={`${meta} ${metaClass}`} width={skeletonWidth(n, true)} />}
          </span>
          {trail}
        </div>
      ))}
    </>
  );
}

// Lines of running text in the font size and line height `className` gives; the last one ends short. Ragged lines end
// each at its own length, as code does.
export function SkeletonText({ lines = 3, className = "text-[15px]", last = "62%", ragged }: { lines?: number; className?: string; last?: string; ragged?: boolean }) {
  return (
    <div aria-hidden>
      {Array.from({ length: lines }, (_, n) => (
        <SkeletonLine key={n} className={className} width={ragged ? skeletonWidth(n) : n === lines - 1 ? last : TEXT[n % TEXT.length]} />
      ))}
    </div>
  );
}

// A document as Markdown draws it (.md, in its font size): a title, then paragraphs down the screen.
export function SkeletonDoc({ className = "text-[15px]" }: { className?: string }) {
  return (
    <div className={className} aria-hidden>
      <SkeletonLine className="mt-[1.1em] text-[1.25em] leading-[1.35]" width="48%" />
      {Array.from({ length: screenRows(DOC_PARAGRAPH_PX) }, (_, n) => (
        <div key={n} className="mt-[0.7em]">
          <SkeletonText lines={3 + (n % 2)} className="leading-[1.65]" last={skeletonWidth(n + 1)} />
        </div>
      ))}
    </div>
  );
}
const DOC_PARAGRAPH_PX = 100;

// A turn of the conversation outline: a bubble and an answer of three or four lines, with their times.
const TURN_PX = 200;

// A conversation as the chat draws it in its column (space-y-4): each turn the user's one-line bubble on the right, then
// Claude's answer in lines of text, each with the line of its time under it; a screenful of turns unless `count` says.
export function SkeletonBubbles({ count = screenRows(TURN_PX), answer = 3 }: { count?: number; answer?: number }) {
  return (
    <div className="space-y-4" aria-hidden>
      {Array.from({ length: count }, (_, n) => (
        <Fragment key={n}>
          <div className="flex flex-col items-end gap-1.5 pb-2" data-skeleton-row>
            <span className="skeleton block max-w-[88%] rounded-2xl rounded-br-md px-3.5 py-2.5 text-[15px] leading-relaxed" style={{ width: skeletonWidth(n + 1) }}>
              <span className="block h-lh" />
            </span>
            <span className="-mt-0.5 flex h-4 items-center">
              <SkeletonBlock className="h-2.5 w-12 rounded" />
            </span>
          </div>
          <div className="pb-2">
            <SkeletonText lines={answer + (n % 2)} className="text-[15px] leading-[1.65]" last={skeletonWidth(n + 2)} />
            <span className="mt-1 flex h-4 items-center">
              <SkeletonBlock className="h-2.5 w-16 rounded" />
            </span>
          </div>
        </Fragment>
      ))}
    </div>
  );
}

// wide: room for two columns on a landscape screen. tall: the whole height of a portrait screen below its status bar,
// with a header of the content's own in place of the title there. A sheet is a layer of the history: a tap beside it
// closes it as the back does, and so does a drag down, from its handle and title or from its content at the top.
export function Sheet({ title, onClose, children, wide, tall }: { title?: string; onClose: () => void; children: ReactNode; wide?: boolean; tall?: boolean }) {
  const dismiss = useLayer(onClose);
  const panel = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLDivElement>(null);
  const dimTop = useRef<HTMLDivElement>(null);
  const dim = useRef<HTMLDivElement>(null);
  useDragClose(panel, [handle, heading], [dimTop, dim], dismiss, Boolean(title));
  useFits(panel);
  return (
    <div className="overlay fixed inset-0 z-40" onClick={dismiss}>
      <div ref={dimTop} className="sheet-dim sheet-dim-top" aria-hidden />
      <div ref={dim} className="sheet-dim" aria-hidden />
      <div className="sheet-frame flex items-end justify-center sm:items-center">
        <div
          ref={panel}
          className={`pb-safe ${tall ? "h-[calc(100%+12px-var(--sat)-0.5rem)] sm:h-auto" : "max-h-[85%]"} w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-2xl bg-surface p-4 shadow-xl sm:max-h-full sm:rounded-2xl ${wide ? "sm:max-w-3xl" : ""}`}
          onClick={(e) => e.stopPropagation()}
          role="dialog"
        >
          {/* The handle stays on top of the panel's padding while its content scrolls under it. */}
          <div ref={handle} className="sticky -top-4 z-20 -mx-4 -mt-4 h-4 bg-surface" aria-hidden data-sheet-handle>
            <span className="absolute top-1.5 left-1/2 hidden h-[5px] w-9 -translate-x-1/2 rounded-full bg-muted/40 pointer-coarse:max-sm:block" />
          </div>
          {title && (
            <div ref={heading} className={`mb-3 text-sm font-semibold text-muted ${tall ? "hidden sm:block" : ""}`} data-sheet-title>
              {title}
            </div>
          )}
          {children}
        </div>
      </div>
    </div>
  );
}

// value: the current setting, at the end of the line; the label alone names the button. next: it opens more choices.
export function Choice({
  label,
  hint,
  value,
  selected,
  next,
  disabled,
  describedBy,
  onClick,
  ref,
}: {
  label: string;
  hint?: ReactNode;
  value?: string;
  selected?: boolean;
  next?: boolean;
  disabled?: boolean;
  describedBy?: string;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  const valueId = useId();
  const described = [describedBy, value && valueId].filter(Boolean).join(" ");
  return (
    <button
      ref={ref}
      onClick={onClick}
      disabled={disabled}
      aria-label={value ? label : undefined}
      aria-describedby={described || undefined}
      className={`flex min-h-11 w-full items-center justify-between rounded-xl px-3 py-2.5 text-left disabled:opacity-50 ${selected ? "bg-accent-soft" : "enabled:hover:bg-surface-2"}`}
    >
      <span>
        <span className="block text-[15px]">{label}</span>
        {hint && <span className="block text-xs text-muted">{hint}</span>}
      </span>
      {value && (
        <span id={valueId} className="ml-3 truncate text-sm text-muted" data-choice-value>
          {value}
        </span>
      )}
      {selected && <Icon.check className="size-4 text-accent" />}
      {next && <Icon.chevronRight className="size-4 shrink-0 text-muted" />}
    </button>
  );
}

// A sheet's most used actions side by side in equal tiles, each an icon above a short label.
export function Tiles({ children }: { children: ReactNode }) {
  return (
    <div className="grid auto-cols-fr grid-flow-col gap-2" data-tiles>
      {children}
    </div>
  );
}

export function Tile({ icon, label, disabled, describedBy, onClick }: { icon: ReactNode; label: string; disabled?: boolean; describedBy?: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-describedby={describedBy}
      className="flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-xl bg-surface-2 px-1 py-2.5 text-[13px] leading-tight enabled:hover:bg-line enabled:active:bg-line disabled:opacity-50"
    >
      {icon}
      <span className="text-center">{label}</span>
    </button>
  );
}

export function Row({ label, value, onClick }: { label: string; value?: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex w-full items-center justify-between border-b border-line px-1 py-3 text-left">
      <span className="text-[15px]">{label}</span>
      <span className="flex items-center gap-1 text-sm text-muted">
        {value}
        <Icon.chevronRight className="size-4" />
      </span>
    </button>
  );
}

export function Notice({ title, body, action, onAction }: { title: string; body?: string; action: string; onAction: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-bg px-safe-6 py-6">
      <div className="w-full max-w-sm text-center">
        <div className="text-lg font-semibold">{title}</div>
        {body && <p className="mt-2 text-sm text-muted">{body}</p>}
        <button onClick={onAction} className="mt-6 w-full rounded-xl bg-accent px-4 py-3 font-medium text-white">
          {action}
        </button>
      </div>
    </div>
  );
}

// held: shown and announced as disabled for a moment, keeping its place and focus; a press does nothing.
export function Button({
  children,
  onClick,
  kind = "secondary",
  disabled,
  held,
  className = "",
  describedBy,
}: {
  children: ReactNode;
  onClick?: () => void;
  kind?: "primary" | "secondary" | "danger" | "ghost";
  disabled?: boolean;
  held?: boolean;
  className?: string;
  describedBy?: string;
}) {
  const styles = {
    primary: "bg-accent text-white",
    secondary: "bg-surface-2 text-fg",
    danger: "bg-surface-2 text-danger",
    ghost: "text-muted",
  }[kind];
  return (
    <button
      onClick={held ? undefined : onClick}
      disabled={disabled}
      aria-disabled={held || undefined}
      aria-describedby={describedBy}
      className={`rounded-xl px-3.5 py-2.5 text-[15px] font-medium disabled:opacity-40 aria-disabled:opacity-40 ${styles} ${className}`}
    >
      {children}
    </button>
  );
}
