import { useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import {
  CLAUDE_SETTING_FIELDS,
  LEGACY_EFFORT,
  MODEL_DEFAULT,
  canonicalModel,
  effortKeyModel,
  isAbsoluteDir,
  isPermissionRule,
  modelEffortKey,
  restorable,
  type ClaudeSettingsView,
  type SettingField,
} from "../../../../broker/src/admin-protocol.ts";
import type { ModelOption } from "../../../../broker/src/protocol.ts";
import { ApiError, api, request, type HistoryEntry } from "../../api.ts";
import { setLine, showBand, useLines, type Line } from "../../components/frame/changes.ts";
import { ChangeLine, Shift, changedMark } from "../../components/frame/Frame.tsx";
import { Failed } from "../../components/sheets/parts.tsx";
import { isStepUp, useStepUp } from "../../components/StepUp.tsx";
import { Button, Choice, Icon, Sheet, Skeleton, SkeletonBlock, SkeletonLine, SkeletonRows, Spinner, screenRows } from "../../components/ui.tsx";
import { k, t } from "../../i18n/index.ts";
import { EFFORT_LABEL, modeHints, shortPath } from "../../labels.ts";
import { useLayerState } from "../../nav.ts";
import { loggedOut, toast, useApp, type SettingsPart } from "../../state.ts";
import { ERRORS, PROBLEM, choiceLabels, effortModels, failureText, inheritedEffort, isDefaultModel, modelName, valueText } from "./claudeLabels.ts";
import { SettingsSaver, same, stored, type SaveResult } from "./claudeSaver.ts";
import { SectionTitle, Segmented, readError } from "./common.tsx";
import { REFUSED } from "./FileRoots.tsx";
import { NO_AUTOFILL } from "../../fields.ts";

type TextField = Extract<SettingField, { kind: "text" }>;

const NO_MODELS: ModelOption[] = [];
const DIRS = "permissions.additionalDirectories";
const LISTS = ["permissions.allow", "permissions.ask", "permissions.deny", DIRS];
const SETTING_PX = 60;
const MODEL_PATTERN = (CLAUDE_SETTING_FIELDS.find((f) => f.key === "model") as TextField).pattern;

const LABEL: Record<string, string> = {
  model: k("모델"),
  "permissions.defaultMode": k("기본 권한 모드"),
  "permissions.allow": k("허용 규칙"),
  "permissions.ask": k("묻기 규칙"),
  "permissions.deny": k("거부 규칙"),
  "permissions.additionalDirectories": k("추가 폴더"),
  [LEGACY_EFFORT]: k("Effort · 이전 모델 공통"),
  alwaysThinkingEnabled: "Thinking",
  showThinkingSummaries: k("Thinking 요약 표시"),
  language: k("응답 언어"),
  theme: k("터미널 테마"),
  autoCompactEnabled: "Auto-compact",
  includeGitInstructions: k("Git 작업 지침"),
  respectGitignore: k(".gitignore 적용"),
};

const HINT: Record<string, string> = {
  "permissions.allow": k("묻지 않고 허용합니다"),
  "permissions.ask": k("늘 묻습니다"),
  "permissions.deny": k("늘 거부합니다"),
  "permissions.additionalDirectories": k("작업 폴더 밖에서 다룰 수 있는 폴더입니다"),
  alwaysThinkingEnabled: k("끄면 thinking 없이 답합니다"),
  showThinkingSummaries: k("Thinking 요약을 대화에 표시합니다"),
  autoCompactEnabled: k("Context가 차면 이전 대화를 요약합니다"),
  includeGitInstructions: k("커밋·PR 작업 지침을 시스템 프롬프트에 추가합니다"),
  respectGitignore: k("파일 찾기에서 무시할 파일을 제외합니다"),
};

const NOTE: Record<string, string> = {
  command: k("명령을 실행하는 설정"),
  security: k("권한·보안 설정"),
};

const DEFAULT_HINT = k("이 설정을 삭제하고 Claude Code 기본값을 사용합니다");
const DEFAULT_MODEL_HINT = k("Claude Code가 모델 이름으로 읽어 모델별 Effort가 적용되지 않습니다. 기본값을 선택하면 삭제합니다");

const labelText = (key: string) => (Object.hasOwn(LABEL, key) ? t(LABEL[key]) : key);
const hintText = (key: string) => (Object.hasOwn(HINT, key) ? t(HINT[key]) : undefined);

export function labelOf(key: string): string {
  const model = effortKeyModel(key);
  return model ? `Effort · ${modelName(model)}` : labelText(key);
}

function errorText(e: unknown): string {
  if (e instanceof ApiError && e.body.error === "refused" && Object.hasOwn(REFUSED, String(e.body.reason))) return t(REFUSED[String(e.body.reason)]);
  if (e instanceof ApiError) return failureText(typeof e.body.error === "string" ? e.body.error : "", e.status);
  if (e instanceof TypeError) return failureText("", 0);
  return failureText(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
}

function failed(e: unknown): void {
  if (e instanceof ApiError && e.status === 401) return loggedOut("expired");
  toast(t("설정을 읽지 못했습니다: {error}", { error: errorText(e) }));
}

const lineId = (key: string) => `claude:${key}`;
// The last thing asked of each key, for a failed row's retry.
const asks = new Map<string, () => void>();

// A change in the row's words: a list by the items it gained and lost, any other key by its value before and after.
export function claudeShift(key: string, before: unknown, after: unknown, models: ModelOption[]): ReactNode {
  if (LISTS.includes(key)) return listShift(before, after);
  return <Shift before={valueText(key, before, models)} after={valueText(key, after, models)} />;
}

export function listShift(before: unknown, after: unknown): string {
  const b = Array.isArray(before) ? before.map(String) : [];
  const a = Array.isArray(after) ? after.map(String) : [];
  return [...a.filter((x) => !b.includes(x)).map((x) => `+ ${x}`), ...b.filter((x) => !a.includes(x)).map((x) => `− ${x}`)].join(" · ");
}

// A save shows in its row, with an undo unless the value before may not be written back; a failure there and in a
// toast, a value changed elsewhere meanwhile there and in the band.
function report(saver: SettingsSaver, r: SaveResult): void {
  const label = labelOf(r.key);
  if (r.t === "saved") {
    const undo = restorable(r.key, r.before) ? () => takeBack(saver, r) : undefined;
    return setLine(lineId(r.key), { state: "done", before: r.before, after: r.after, undo });
  }
  if (r.t === "changed") {
    setLine(lineId(r.key), { state: "conflict", error: t("그동안 다른 곳에서 변경된 값을 그대로 둡니다") });
    return showBand({ tone: "warn", text: t("그동안 노트북이나 다른 기기에서 변경되어 덮어쓰지 않았습니다 · {label}", { label }) });
  }
  if (r.error instanceof ApiError && r.error.status === 401) return loggedOut("expired");
  const error = errorText(r.error);
  setLine(lineId(r.key), { state: "failed", error: t("저장하지 못했습니다: {error}", { error }), retry: asks.get(r.key) });
  toast(t("저장하지 못했습니다 · {label}: {error}", { label, error }));
}

// Takes a saved change back through its history entry, or by writing the value from before it.
function takeBack(saver: SettingsSaver, r: Extract<SaveResult, { t: "saved" }>): void {
  const run = () => {
    if (!r.entry) return saver.set(r.key, r.before, true);
    setLine(lineId(r.key), { state: "busy", before: r.before, after: r.after });
    void saver.undo(r.key, r.entry.id, r.before);
  };
  asks.set(r.key, run);
  run();
}

// The passkey sheet of the screen while it shows; gone: the screen was left.
let asker: { run: ReturnType<typeof useStepUp>["run"]; gone: Promise<void> } | undefined;

// A write the broker holds for a recent passkey (a folder added from a remote device) goes again once the screen's
// sheet confirms the login; a sheet closed, or a screen left, fails it as the broker did.
async function stepped<T>(fn: () => Promise<T>, what?: ReactNode): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const a = asker;
    if (!a || !isStepUp(e)) throw e;
    const done = await Promise.race([a.run(fn, what), a.gone.then(() => undefined)]);
    if (done === undefined) throw e;
    return done;
  }
}

function adding(changes: Record<string, unknown>): ReactNode {
  const had = shared?.view.values[DIRS];
  const asked = changes[DIRS];
  const added = Array.isArray(asked) ? asked.map(String).filter((x) => !(Array.isArray(had) && had.includes(x))) : [];
  if (!added.length) return undefined;
  return (
    <>
      <div className="text-xs text-muted">{t("추가할 폴더")}</div>
      <div className="font-mono text-sm break-all">{added.join(", ")}</div>
    </>
  );
}

const io = {
  read: () => request<ClaudeSettingsView>("GET", "/api/claude-settings"),
  write: (changes: Record<string, unknown>, baseHash: string) =>
    stepped(() => request<ClaudeSettingsView & { entries?: HistoryEntry[] }>("PUT", "/api/claude-settings", { changes, baseHash }), adding(changes)),
  conflict: (e: unknown) => e instanceof ApiError && e.status === 409,
  undo: (id: string) => stepped(() => api.undoChange(id)),
};

export const claudeSaver = (): SettingsSaver | undefined => shared;

// Marks a key's row with a change made outside its own controls, such as going back to the first backup.
export function markClaude(r: { key: string; before: unknown; after: unknown; entry: HistoryEntry }): void {
  if (shared) report(shared, { t: "saved", undo: false, ...r });
}

// One for the app's whole run, so a save still going when the screen is left carries on and the next visit sees it.
let shared: SettingsSaver | undefined;

// Reads the settings file again for the screen on show, which keeps its fields and place.
export function reloadClaudeSettings(): Promise<void> {
  return shared ? shared.reload().catch(failed) : Promise.resolve();
}

// A setting's row; a change made on this screen shows in place of its hint.
function Row({
  setting,
  label,
  hint,
  busy,
  line,
  onClick,
  children,
}: {
  setting: string;
  label: string;
  hint?: string;
  busy?: boolean;
  line?: { line: Line; text: ReactNode };
  onClick?: () => void;
  children: ReactNode;
}) {
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px]">{label}</span>
        {line ? <ChangeLine line={line.line} text={line.text} /> : hint && <span className="block text-xs text-muted">{hint}</span>}
      </span>
      {busy && (
        <span className="shrink-0 text-muted" role="img" aria-label={t("저장하는 중")} data-saving>
          <Spinner />
        </span>
      )}
      {children}
    </>
  );
  const changed = changedMark(line?.line);
  // A row holding a change line has buttons of its own in it, so it opens as a button role instead of a button element.
  return onClick && !line ? (
    <button onClick={onClick} className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left" data-setting={setting}>
      {body}
    </button>
  ) : onClick ? (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onClick();
        }
      }}
      className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 text-left"
      data-setting={setting}
      data-changed={changed}
    >
      {body}
    </div>
  ) : (
    <div className="flex items-center gap-3 px-3.5 py-2.5" data-setting={setting} data-changed={changed}>
      {body}
    </div>
  );
}

// Saved on Enter or on leaving the field, never while typing; a value that does not fit goes back to the file's.
function TextInput({ field, label, value, onSave }: { field: TextField; label: string; value: unknown; onSave: (v: string) => void }) {
  const shown = typeof value === "string" ? value : "";
  const [text, setText] = useState(shown);
  const editing = useRef(false);
  const latest = useRef({ text, shown, onSave });
  latest.current = { text, shown, onSave };
  useEffect(() => {
    if (!editing.current) setText(shown);
  }, [shown]);
  const fits = (v: string) => v === "" || field.pattern.test(v);
  const commit = () => {
    const typed = text.trim();
    if (typed === shown) return setText(shown);
    if (!fits(typed)) {
      toast(t("저장하지 못했습니다 · {label}: {error}", { label, error: t(ERRORS.invalid) }));
      return setText(shown);
    }
    onSave(typed);
  };
  useEffect(
    () => () => {
      const { text, shown, onSave } = latest.current;
      if (editing.current && text.trim() !== shown && fits(text.trim())) onSave(text.trim());
    },
    [],
  );
  return (
    <input
      {...NO_AUTOFILL}
      value={text}
      onFocus={() => (editing.current = true)}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape") setText(shown);
        if (e.key !== "Enter") return;
        e.preventDefault();
        if (fits(text.trim())) e.currentTarget.blur();
        else toast(`${label}: ${t(ERRORS.invalid)}`);
      }}
      onBlur={() => {
        editing.current = false;
        commit();
      }}
      placeholder={t("기본값")}
      autoCapitalize="none"
      enterKeyHint="done"
      aria-label={label}
      className={`w-32 rounded-lg border bg-bg px-2.5 py-1.5 text-right text-[16px] outline-none ${fits(text.trim()) ? "border-line focus:border-accent" : "border-danger"}`}
    />
  );
}

function ListEditor({ field, items, busy, line, onChange }: { field: string; items: string[]; busy: boolean; line?: { line: Line; text: ReactNode }; onChange: (items: string[]) => void }) {
  const [text, setText] = useState("");
  const dirs = field === "permissions.additionalDirectories";
  const entry = text.trim();
  const ok = !entry || (dirs ? isAbsoluteDir(entry) : isPermissionRule(entry));
  const add = () => {
    if (!entry || !ok) return;
    if (!items.includes(entry)) onChange([...items, entry]);
    setText("");
  };
  return (
    <div className="rounded-xl bg-surface p-3.5" data-list={field} data-changed={changedMark(line?.line)}>
      <div className="flex items-center gap-2">
        <span className="flex-1 text-[15px]">{labelText(field)}</span>
        {busy && (
          <span className="text-muted" role="img" aria-label={t("저장하는 중")} data-saving>
            <Spinner />
          </span>
        )}
      </div>
      {line ? <ChangeLine line={line.line} text={line.text} /> : <div className="text-xs text-muted">{hintText(field)}</div>}
      {items.length > 0 && (
        <ul className="mt-2 divide-y divide-line border-y border-line">
          {items.map((item, i) => (
            <li key={i} className="flex items-center gap-2 py-2">
              <span className="min-w-0 flex-1 font-mono text-[13px] break-all">{item}</span>
              <button onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label={t("{item} 제거", { item })} className="-my-2 -mr-2 flex size-11 shrink-0 items-center justify-center rounded-lg text-muted">
                <Icon.x className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex gap-2">
        <input
          {...NO_AUTOFILL}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder={dirs ? "/home/me/other-project" : "Bash(npm run test:*)"}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-label={t("{label} 추가", { label: labelText(field) })}
          className={`min-w-0 flex-1 rounded-lg border bg-bg px-2.5 py-2 font-mono text-[16px] outline-none ${ok ? "border-line focus:border-accent" : "border-danger"}`}
        />
        <Button onClick={add} disabled={!entry || !ok}>
          {t("추가")}
        </Button>
      </div>
      {!ok && <div className="mt-1 text-xs text-danger">{dirs ? t("/로 시작하는 절대 경로로 입력하세요") : t("도구 이름이나 도구(내용) 형식으로 입력하세요")}</div>}
    </div>
  );
}

function ChoiceSheet(p: {
  title: string;
  values: string[];
  labels: Record<string, string>;
  hints?: Record<string, string>;
  defaultHint?: string;
  value: unknown;
  onPick: (v?: string) => void;
  onClose: () => void;
}) {
  return (
    <Sheet title={p.title} onClose={p.onClose}>
      <Choice label={t("기본값")} hint={p.defaultHint ?? t(DEFAULT_HINT)} selected={p.value === undefined} onClick={() => p.onPick(undefined)} />
      {p.values.map((v) => (
        <Choice key={v} label={p.labels[v] ?? v} hint={p.hints?.[v]} selected={p.value === v} onClick={() => p.onPick(v)} />
      ))}
    </Sheet>
  );
}

// Claude Code's own "default" entry is the 기본값 choice, which removes the key.
function ModelSheet({ value, models, onPick, onClose }: { value: unknown; models: ModelOption[]; onPick: (v?: string) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const typed = text.trim();
  const fallback = models.find((m) => m.value === MODEL_DEFAULT)?.resolved;
  const listed = models.filter((m) => m.value !== MODEL_DEFAULT);
  return (
    <Sheet title={t("모델")} onClose={onClose}>
      <Choice
        label={t("기본값")}
        hint={fallback ? t("이 설정을 삭제하고 Claude Code 기본값({model})을 사용합니다", { model: modelName(canonicalModel(fallback)) }) : t(DEFAULT_HINT)}
        selected={value === undefined}
        onClick={() => onPick(undefined)}
      />
      {typeof value === "string" && !listed.some((m) => m.value === value) && <Choice label={value} selected onClick={onClose} />}
      {listed.map((m) => (
        <Choice key={m.value} label={m.label} hint={m.value} selected={m.value === value} onClick={() => onPick(m.value)} />
      ))}
      <div className="mt-2 flex gap-2">
        <input
          {...NO_AUTOFILL}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && MODEL_PATTERN.test(typed)) onPick(typed);
          }}
          placeholder={t("직접 입력 (예: opus[1m])")}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-2.5 py-2 font-mono text-[16px] outline-none focus:border-accent"
        />
        <Button disabled={!MODEL_PATTERN.test(typed)} onClick={() => onPick(typed)}>
          {t("적용")}
        </Button>
      </div>
    </Sheet>
  );
}

function Rest({ view }: { view: ClaudeSettingsView }) {
  const notes = view.notes.filter((n) => n.reason !== "value");
  if (!Object.keys(view.rest).length) return null;
  return (
    <details className="rounded-xl bg-surface p-3.5">
      <summary className="cursor-pointer text-[15px]">{t("나머지 설정 (읽기 전용)")}</summary>
      {notes.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs">
          {notes.map((n) => (
            <li key={n.key}>
              <span className="font-mono">{n.key}</span>
              <span className="text-muted"> · {Object.hasOwn(NOTE, n.reason) && t(NOTE[n.reason])}</span>
            </li>
          ))}
        </ul>
      )}
      <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-code p-2.5 font-mono text-[12px] leading-relaxed">{JSON.stringify(view.rest, null, 2)}</pre>
      <p className="mt-2 text-xs text-muted">{t("이 설정들은 노트북에서 수정합니다. 환경 변수 값은 가려서 표시합니다.")}</p>
    </details>
  );
}

// Turning Thinking off does not reach a model that always thinks; the hint names one when Claude Code lists one.
function thinkingHint(models: ModelOption[]): string {
  const always = models.find((m) => m.thinkingOff === false && m.resolved);
  return always
    ? t("끄면 thinking 없이 답합니다. {model} 같은 늘 생각하는 모델에는 적용되지 않습니다", { model: modelName(canonicalModel(always.resolved!)) })
    : t(HINT.alwaysThinkingEnabled);
}

// A new `round` (the screen's pull) reads the file again while nothing shows; a shown file reads again through
// reloadClaudeSettings.
export function ClaudeSettingsSection({ part, round = 0 }: { part?: SettingsPart; round?: number }) {
  const models = useApp((s) => s.options?.models) ?? NO_MODELS;
  const [saver, setSaver] = useState(shared);
  const [readFailed, setReadFailed] = useState<string>();
  const [tries, setTries] = useState(0);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const lines = useLines("claude:");
  const [sheet, setSheet] = useLayerState<string>("claude-settings");
  const stepUp = useStepUp();

  useEffect(() => {
    let left!: () => void;
    const mine = { run: stepUp.run, gone: new Promise<void>((r) => (left = () => r())) };
    asker = mine;
    return () => {
      if (asker === mine) asker = undefined;
      left();
    };
  }, []);

  useEffect(() => {
    let live = true;
    // Shows `shared` whenever it is there: a read begun on an earlier visit may fill it after this visit began.
    if (shared) {
      setSaver(shared);
      void shared.reload().catch((e: unknown) => live && failed(e));
    } else {
      setReadFailed(undefined);
      io.read().then(
        (v) => {
          if (!shared) {
            const s: SettingsSaver = new SettingsSaver(v, io, (r) => report(s, r));
            shared = s;
          }
          if (live) setSaver(shared);
        },
        (e: unknown) => live && setReadFailed(readError(e)),
      );
    }
    return () => {
      live = false;
    };
  }, [tries]);

  useEffect(() => {
    if (round && !shared) setTries((n) => n + 1);
  }, [round]);

  useEffect(() => saver?.subscribe(rerender), [saver]);

  useEffect(() => {
    if (saver && part) document.getElementById(`claude-${part}`)?.scrollIntoView({ block: "start" });
  }, [Boolean(saver), part]);

  if (!saver) {
    return (
      <section className="space-y-2">
        <SectionTitle>{t("Claude Code 설정")}</SectionTitle>
        {readFailed ? (
          <Failed text={readFailed} onRetry={() => setTries((n) => n + 1)} />
        ) : (
          <Skeleton className="space-y-2">
            <SkeletonLine className="px-1 font-mono text-xs" width="55%" />
            <div className="divide-y divide-line rounded-xl bg-surface">
              <SkeletonRows count={screenRows(SETTING_PX)} row="flex items-center gap-3 px-3.5 py-2.5" trail={<SkeletonBlock className="h-7 w-24 shrink-0 rounded-lg" />} />
            </div>
          </Skeleton>
        )}
      </section>
    );
  }

  const view = saver.view;
  const value = (key: string) => saver.value(key);
  const set = (key: string, v: unknown) => {
    const run = () => saver.set(key, v);
    asks.set(key, run);
    run();
  };
  // A row keeps its line while the value is the one its change left; a change made elsewhere since takes it away.
  const lineOfKey = (key: string): { line: Line; text: ReactNode } | undefined => {
    const l = lines.get(key);
    if (!l || (l.state === "done" && !saver.busy(key) && !same(stored(value(key)), stored(l.after)))) return undefined;
    return { line: l, text: LISTS.includes(key) ? listShift(l.before, l.after) : claudeShift(key, l.before, l.after, models) };
  };
  const list = (key: string) => (Array.isArray(value(key)) ? (value(key) as unknown[]).map(String) : []);
  const odd = new Set(view.notes.filter((n) => n.reason === "value").map((n) => n.key));
  const hintOf = (key: string, base?: string) => (odd.has(key) && same(value(key), view.values[key]) ? t("여기서 선택할 수 없는 값입니다") : base);
  const efforts = effortModels(models, view.values);
  const legacy = value(LEGACY_EFFORT);
  // The top-level effortLevel's row stays after it is removed while its line shows, so the removal can be undone there.
  const legacyRow = legacy !== undefined || lineOfKey(LEGACY_EFFORT) !== undefined;
  const inheriting = efforts.filter(({ model }) => inheritedEffort(model, value(modelEffortKey(model)), legacy)).map(({ model }) => modelName(model));
  const legacyHint = inheriting.length
    ? t("모델별 값이 없는 {models}에 적용됩니다. 여기서는 삭제만 할 수 있습니다", { models: inheriting.join("·") })
    : t("모델별 값이 없는 이전 모델에 적용됩니다. 여기서는 삭제만 할 수 있습니다");
  const open = sheet ? CLAUDE_SETTING_FIELDS.find((f) => f.key === sheet) : undefined;
  const openEffort = sheet ? efforts.find((e) => modelEffortKey(e.model) === sheet) : undefined;
  const afterClear = openEffort && inheritedEffort(openEffort.model, undefined, legacy);
  const pick = (key: string) => (v?: string) => {
    set(key, v);
    setSheet(null);
  };

  return (
    <section className="space-y-2">
      <SectionTitle>{t("Claude Code 설정")}</SectionTitle>
      <div className="px-1 font-mono text-xs break-all text-muted">
        {shortPath(view.path)}
        {view.exists ? "" : ` ${t("(없음, 변경하면 만듭니다)")}`}
      </div>
      {view.problem ? (
        <div className="rounded-xl bg-surface p-3.5 text-sm">{t(PROBLEM[view.problem])}</div>
      ) : (
        <>
          <div className="divide-y divide-line rounded-xl bg-surface">
            {CLAUDE_SETTING_FIELDS.filter((f) => !LISTS.includes(f.key) && f.key !== LEGACY_EFFORT).map((f) => {
              const v = value(f.key);
              const busy = saver.busy(f.key);
              const hint = f.key === "model" && isDefaultModel(v) ? t(DEFAULT_MODEL_HINT) : hintOf(f.key, f.key === "alwaysThinkingEnabled" ? thinkingHint(models) : hintText(f.key));
              if (f.kind === "bool") {
                return (
                  <Row key={f.key} setting={f.key} label={labelText(f.key)} hint={hint} busy={busy} line={lineOfKey(f.key)}>
                    <Segmented
                      value={v === true ? "on" : v === false ? "off" : "default"}
                      options={[
                        ["default", t("기본")],
                        ["on", t("켬")],
                        ["off", t("끔")],
                      ]}
                      onChange={(x) => set(f.key, x === "default" ? undefined : x === "on")}
                    />
                  </Row>
                );
              }
              if (f.kind === "text" && f.key !== "model") {
                return (
                  <Row key={f.key} setting={f.key} label={labelText(f.key)} hint={hint} busy={busy} line={lineOfKey(f.key)}>
                    <TextInput field={f} label={labelText(f.key)} value={v} onSave={(text) => set(f.key, text)} />
                  </Row>
                );
              }
              return (
                <Row key={f.key} setting={f.key} label={labelText(f.key)} hint={hint} busy={busy} line={lineOfKey(f.key)} onClick={() => setSheet(f.key)}>
                  <span className="flex min-w-0 items-center gap-1 text-sm text-muted">
                    <span className="truncate">{valueText(f.key, v, models)}</span>
                    <Icon.chevronRight className="size-4 shrink-0" />
                  </span>
                </Row>
              );
            })}
          </div>
          {(efforts.length > 0 || legacyRow) && (
            <div id="claude-effort" className="space-y-1">
              <div className="px-1 text-xs text-muted">{t("Effort는 모델마다 따로 저장합니다. /effort로 선택한 값과 같습니다")}</div>
              <div className="divide-y divide-line rounded-xl bg-surface">
                {efforts.map(({ model }) => {
                  const key = modelEffortKey(model);
                  const inherited = inheritedEffort(model, value(key), legacy);
                  return (
                    <Row key={key} setting={key} label={`Effort · ${modelName(model)}`} hint={hintOf(key)} busy={saver.busy(key)} line={lineOfKey(key)} onClick={() => setSheet(key)}>
                      <span className="flex min-w-0 items-center gap-1 text-sm text-muted">
                        <span className="truncate">{inherited ? t("{level} (이전 모델 공통)", { level: EFFORT_LABEL[inherited] }) : valueText(key, value(key), models)}</span>
                        <Icon.chevronRight className="size-4 shrink-0" />
                      </span>
                    </Row>
                  );
                })}
                {legacyRow && (
                  <Row
                    setting={LEGACY_EFFORT}
                    label={labelText(LEGACY_EFFORT)}
                    hint={hintOf(LEGACY_EFFORT, legacyHint)}
                    busy={saver.busy(LEGACY_EFFORT)}
                    line={lineOfKey(LEGACY_EFFORT)}
                    onClick={() => setSheet(LEGACY_EFFORT)}
                  >
                    <span className="flex min-w-0 items-center gap-1 text-sm text-muted">
                      <span className="truncate">{valueText(LEGACY_EFFORT, legacy, models)}</span>
                      <Icon.chevronRight className="size-4 shrink-0" />
                    </span>
                  </Row>
                )}
              </div>
            </div>
          )}
          <div id="claude-permissions" className="scroll-mt-4 space-y-2">
            {LISTS.map((key) => (
              <ListEditor key={key} field={key} items={list(key)} busy={saver.busy(key)} line={lineOfKey(key)} onChange={(items) => set(key, items)} />
            ))}
          </div>
          <Rest view={view} />
          <p className="px-1 text-xs leading-relaxed text-muted" data-claude-note>
            {t(
              "변경하면 즉시 저장합니다. 변경한 행에서 즉시 되돌리고, 지난 변경 사항은 위의 기록 단추에서 되돌립니다. 처음 수정하기 전의 파일과 최근 10개를 같은 폴더에 백업합니다(10분 안에 연이어 변경한 것은 하나로). 새로 시작하는 세션부터 적용되고, 열려 있는 세션은 모델과 Effort를 그대로 사용합니다.",
            )}
          </p>
        </>
      )}
      {open?.key === "model" && <ModelSheet value={value("model")} models={models} onPick={pick("model")} onClose={() => setSheet(null)} />}
      {open?.kind === "choice" && open.key !== LEGACY_EFFORT && (
        <ChoiceSheet
          title={labelText(open.key)}
          values={open.values}
          labels={choiceLabels(open.key)}
          hints={open.key === "permissions.defaultMode" ? modeHints() : undefined}
          value={value(open.key)}
          onPick={pick(open.key)}
          onClose={() => setSheet(null)}
        />
      )}
      {openEffort && (
        <ChoiceSheet
          title={`Effort · ${modelName(openEffort.model)}`}
          values={openEffort.levels}
          labels={EFFORT_LABEL}
          defaultHint={afterClear ? t("이 설정을 삭제하고 이전 모델 공통 값({level})을 사용합니다", { level: EFFORT_LABEL[afterClear] }) : undefined}
          value={value(sheet!)}
          onPick={pick(sheet!)}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === LEGACY_EFFORT && (
        <ChoiceSheet
          title={labelText(LEGACY_EFFORT)}
          values={typeof legacy === "string" ? [legacy] : []}
          labels={EFFORT_LABEL}
          defaultHint={t("이 설정을 삭제합니다. 이전 모델도 모델별 값이나 Claude Code 기본값을 사용합니다")}
          value={legacy}
          onPick={pick(LEGACY_EFFORT)}
          onClose={() => setSheet(null)}
        />
      )}
      {stepUp.sheet}
    </section>
  );
}
