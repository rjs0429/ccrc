import type { ReactNode } from "react";
import { ApiError } from "../../api.ts";
import type { Line } from "../../components/frame/changes.ts";
import { ChangeLine, Shift, UndoPill, changedMark } from "../../components/frame/Frame.tsx";
import { t } from "../../i18n/index.ts";
import { dateTime as formatDateTime } from "../../i18n/format.ts";
import { errorText } from "../../labels.ts";
import { loggedOut, toast } from "../../state.ts";

export function SectionTitle({ children }: { children: ReactNode }) {
  return <div className="text-sm font-semibold text-muted">{children}</div>;
}

// A row of a list in a box: what it is, a line more, and its action at the end; a removal is danger. wrap: the title
// and the line wrap in place of being cut short. A change made to it on this screen (line) takes the place of the line
// more, and its undo that of the action. data-* attributes go on the row.
export function ListRow({
  lead,
  title,
  detail,
  action,
  onAction,
  danger,
  wrap,
  line,
  ...marks
}: {
  lead?: ReactNode;
  title: ReactNode;
  detail?: string;
  action: string;
  onAction: () => void;
  danger?: boolean;
  wrap?: boolean;
  line?: Line;
  [mark: `data-${string}`]: string | undefined;
}) {
  const cut = wrap ? " break-words" : " truncate";
  return (
    <div className="flex items-center gap-3 border-b border-line px-3.5 py-2.5 last:border-0" data-changed={changedMark(line)} {...marks}>
      {lead}
      <span className="min-w-0 flex-1">
        <span className={`block${cut} text-[15px] font-medium`}>{title}</span>
        {line ? <ChangeLine line={{ ...line, undo: undefined }} /> : detail && <span className={`block${cut} text-xs text-muted`}>{detail}</span>}
      </span>
      {line ? (
        line.undo && (line.state === "done" || line.state === "busy") && <UndoPill onClick={line.undo} busy={line.state === "busy"} />
      ) : (
        <button onClick={onAction} className={`min-h-11 shrink-0 rounded-lg px-3 text-sm font-medium active:bg-surface-2 ${danger ? "text-danger" : "text-accent"}`}>
          {action}
        </button>
      )}
    </div>
  );
}

// What a list in a box says when it has no rows.
export function ListEmpty({ children }: { children: ReactNode }) {
  return <div className="px-3.5 py-3 text-[15px] text-muted">{children}</div>;
}

// A failure in the app's words: a lost connection, an error code it knows, and the laptop's own failure (5xx, or an
// answer that is not the broker's, such as a proxy's error page) in place of the server's text.
export function failureText(e: unknown): string {
  if (e instanceof TypeError || (e instanceof ApiError && e.status === 0)) return t("노트북에 연결하지 못했습니다");
  const message = e instanceof Error ? e.message : String(e);
  const said = errorText(message);
  if (said !== message || !(e instanceof ApiError)) return said;
  return e.status >= 500 || /^HTTP \d+$/.test(message) ? t("노트북에서 요청을 처리하지 못했습니다") : message;
}

// Shows why a request failed; error codes listed in `known` get their own text.
export function showError(e: unknown, known: Record<string, string> = {}): void {
  if (e instanceof ApiError && e.status === 401) return loggedOut("expired");
  const code = e instanceof ApiError && typeof e.body.error === "string" ? e.body.error : "";
  toast(Object.hasOwn(known, code) ? known[code] : failureText(e));
}

// Why a section's first read failed, for the Failed box in its place, worded alike in every section; undefined when the
// login was lost, which logs out.
export function readError(e: unknown): string | undefined {
  if (e instanceof ApiError && e.status === 401) return void loggedOut("expired");
  return failureText(e);
}

export function dateTime(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : formatDateTime(d);
}

export const onOffText = (v: unknown): string => (v === true ? t("켬") : v === false ? t("끔") : t("기본값"));

// A switch in a card of its own; a change made on this screen shows under it, with its undo.
export function SwitchCard({ setting, title, detail, on, line, onToggle }: { setting: string; title: string; detail: string; on: boolean; line?: Line; onToggle: () => void }) {
  return (
    <div className="rounded-xl bg-surface" data-line-for={setting} data-changed={changedMark(line)}>
      <button role="switch" aria-checked={on} onClick={onToggle} className="flex w-full items-center gap-3 p-3.5 text-left" data-setting={setting}>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px]">{title}</span>
          <span className="block text-xs break-keep text-pretty text-muted">{detail}</span>
        </span>
        <Switch on={on} />
      </button>
      {line && (
        <div className="-mt-2 px-3.5 pb-3">
          <ChangeLine line={line} text={<Shift before={onOffText(line.before)} after={onOffText(line.after)} />} />
        </div>
      )}
    </div>
  );
}

export function Switch({ on }: { on: boolean }) {
  return (
    <span aria-hidden className={`relative inline-block h-7 w-12 shrink-0 rounded-full transition-colors ${on ? "bg-accent" : "bg-line"}`}>
      <span className={`absolute top-0.5 left-0.5 size-6 rounded-full bg-white shadow transition-transform ${on ? "translate-x-5" : ""}`} />
    </span>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="flex shrink-0 rounded-lg bg-surface-2 p-0.5">
      {options.map(([v, label]) => (
        <button
          key={v}
          onClick={() => onChange(v)}
          aria-pressed={value === v}
          className={`relative min-w-11 rounded-md px-2.5 py-1 text-[13px] after:absolute after:inset-x-0 after:-inset-y-2.5 ${value === v ? "bg-surface font-medium shadow-sm" : "text-muted"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
