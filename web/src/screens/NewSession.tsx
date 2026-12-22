import { Fragment, useEffect, useMemo, useState } from "react";
import { commandName } from "../../../broker/src/dialog-commands.ts";
import type { EffortName, ModelOption, StartSettings } from "../../../broker/src/protocol.ts";
import { Composer, loadDraft, saveDraft } from "../components/Composer.tsx";
import { commandSheet } from "../components/commandSheets.ts";
import { NEW_SESSION_SCOPE, takeAttachments } from "../components/composer/attachments.ts";
import { ScrollArea } from "../components/ScrollArea.tsx";
import { UsageSheet } from "../components/sheets/Usage.tsx";
import { TempOptions, TempSwitch } from "../components/TempOption.tsx";
import { Icon, Sheet, Spinner } from "../components/ui.tsx";
import { WorktreeOption, worktreeBlocked, worktreeChoice, type FolderGit, type WorktreeDraft } from "../components/WorktreeOption.tsx";
import { k, t, tc, type Placed } from "../i18n/index.ts";
import { brokerSessionsBlocked, errorText, shortPath } from "../labels.ts";
import { nav } from "../nav.ts";
import { rememberSent } from "../sentPreviews.ts";
import { NO_TEMP, chipName, draftErase, draftProblem, eraseName, tempRequest, type TempDraft } from "../temp.ts";
import { offeredFolder, placeLabel } from "../worktree.ts";
import { callFolder, onDraftFailed, onDraftStarted, openSettingsFrom, refreshAll, startNewSession, toast, useApp } from "../state.ts";
import { NO_AUTOFILL } from "../fields.ts";

const EFFORTS: EffortName[] = ["low", "medium", "high", "xhigh", "max"];
const NO_MODELS: ModelOption[] = [];
// Commands whose screen needs a running session, and what to say about them before it starts.
const AFTER_START: Record<string, string> = {
  context: k("Context는 세션이 시작되면 표시됩니다."),
  mcp: k("MCP 서버는 세션이 시작된 후 확인하고 켜고 끌 수 있습니다."),
  outputStyle: k("출력 스타일은 세션이 시작된 후 선택할 수 있습니다."),
};

// The folder and start settings chosen here last a visit to the settings page and a reload, like the message the
// composer keeps.
const KEPT_KEY = "ccrc.newSession";
type Kept = { cwd: string | null; start: StartSettings; worktree?: WorktreeDraft; temp?: TempDraft };
const NO_WORKTREE: WorktreeDraft = { on: false, base: "fresh" };
// The folder last picked by hand on this device, where new sessions start until another is picked.
const FOLDER_KEY = "ccrc.newSession.folder";
// The rules of the last temporary session started with "Use these rules next time" on, which the next new session
// starts from; never what it said.
const TEMP_KEY = "ccrc.newSession.temp";

function tempDraft(v: unknown): TempDraft | undefined {
  if (!v || typeof v !== "object") return undefined;
  const d = { ...NO_TEMP, ...(v as Partial<TempDraft>) };
  const strings = (a: unknown) => Array.isArray(a) && a.every((s) => typeof s === "string");
  const ok =
    ["isolated", "memory", "tryout", "custom"].includes(d.chip) &&
    strings(d.folders) &&
    strings(d.tried) &&
    strings(d.block) &&
    ["temp", "allow"].includes(d.read) &&
    ["none", "copy"].includes(d.memory) &&
    ["end", "reboot"].includes(d.erase) &&
    ["memory", "disk"].includes(d.place) &&
    [d.on, d.mcp, d.net, d.handoff, d.memoryDirs].every((b) => typeof b === "boolean");
  return ok ? d : undefined;
}

function savedTemp(): TempDraft | undefined {
  try {
    return tempDraft(JSON.parse(localStorage.getItem(TEMP_KEY) ?? "null"));
  } catch {
    return undefined;
  }
}

function saveTemp(d: TempDraft | undefined): void {
  try {
    if (d) localStorage.setItem(TEMP_KEY, JSON.stringify({ ...d, on: true }));
    else localStorage.removeItem(TEMP_KEY);
  } catch {}
}

function pickedFolder(): string | null {
  try {
    return localStorage.getItem(FOLDER_KEY);
  } catch {
    return null;
  }
}

function pickFolder(cwd: string): void {
  try {
    localStorage.setItem(FOLDER_KEY, cwd);
  } catch {}
}

function loadKept(): Kept {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEPT_KEY) ?? "null") as Partial<Kept> | null;
    if (v && typeof v === "object") {
      const w = v.worktree;
      const worktree = w && typeof w === "object" && (w.base === "fresh" || w.base === "head") ? { on: w.on === true, base: w.base, ...(typeof w.name === "string" ? { name: w.name } : {}) } : undefined;
      const temp = tempDraft(v.temp);
      return { cwd: typeof v.cwd === "string" ? v.cwd : null, start: v.start && typeof v.start === "object" ? v.start : {}, ...(worktree ? { worktree } : {}), ...(temp ? { temp } : {}) };
    }
  } catch {}
  return { cwd: null, start: {} };
}

function saveKept(k: Kept | null): void {
  try {
    if (k && (k.cwd || Object.keys(k.start).length || k.worktree?.on || k.temp?.on)) sessionStorage.setItem(KEPT_KEY, JSON.stringify(k));
    else sessionStorage.removeItem(KEPT_KEY);
  } catch {}
}

let kept = loadKept();

onDraftStarted((sessionId, text) => {
  rememberSent(sessionId, text, takeAttachments(NEW_SESSION_SCOPE));
  saveDraft(NEW_SESSION_SCOPE, "");
  kept = { cwd: null, start: {} };
  saveKept(null);
});

// Opens the new-session screen on a folder with a message to start with, as a fork from a conversation's first message
// stands in for a copy that would hold nothing. What was being written there stays under the message.
export function openNewSession(cwd: string, text: string, start: StartSettings = {}, worktree?: WorktreeDraft): void {
  kept = { cwd, start, ...(worktree ? { worktree } : {}) };
  saveKept(kept);
  const had = loadDraft(NEW_SESSION_SCOPE);
  const has = !text || had === text || had.startsWith(`${text}\n\n`);
  saveDraft(NEW_SESSION_SCOPE, !had.trim() ? text : has ? had : `${text}\n\n${had}`);
  showAgain?.();
  nav.open({ name: "new" });
}

// Draws the screen on show anew from what is kept of it.
let showAgain: (() => void) | undefined;

export function NewSession() {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    showAgain = () => setShown((n) => n + 1);
    return () => {
      showAgain = undefined;
    };
  }, []);
  return <NewSessionScreen key={shown} />;
}

function modelNamed(models: ModelOption[], name: string): ModelOption | undefined {
  const n = name.toLowerCase();
  return models.find((m) => [m.value, m.resolved, m.label].some((v) => v?.toLowerCase() === n));
}

function FolderRow({ folder, current, disabled, onPick }: { folder: string; current: boolean; disabled: boolean; onPick: () => void }) {
  return (
    <button
      onClick={onPick}
      disabled={disabled}
      data-folder={folder}
      className={`flex w-full items-center gap-3 px-3 py-2.5 text-left ${current ? "bg-accent-soft" : "border-b border-line last:border-0"}`}
    >
      <Icon.folder className="size-4 shrink-0 text-muted" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px]">{placeLabel(folder)}</span>
        <span className="block truncate text-xs text-muted">{shortPath(folder)}</span>
      </span>
      {current && <Icon.check className="size-4 text-accent" />}
    </button>
  );
}

function FolderSearch({ query, onChange }: { query: string; onChange: (q: string) => void }) {
  return (
    <div className="mb-2 flex items-center gap-2 rounded-xl border border-line bg-surface px-3">
      <Icon.search className="size-4 text-muted" />
      <input {...NO_AUTOFILL} value={query} onChange={(e) => onChange(e.target.value)} placeholder={t("폴더 찾기")} className="w-full bg-transparent py-2.5 text-[16px] outline-none" />
    </div>
  );
}

function NewSessionScreen() {
  const options = useApp((s) => s.options);
  const sessions = useApp((s) => s.sessions);
  const starting = useApp((s) => Boolean(s.starting));
  const models = options?.models ?? NO_MODELS;
  const brokerOff = brokerSessionsBlocked(options?.brokerSessions);
  const [chosen, setChosen] = useState<string | null>(kept.cwd);
  const [query, setQuery] = useState("");
  const [start, setStart] = useState<StartSettings>(kept.start);
  const [composerSheet, setComposerSheet] = useState<{ name: "model" | "effort"; at: number }>();
  const [usage, setUsage] = useState(false);
  const [later, setLater] = useState<{ title: string | Placed; text: string } | null>(null);
  const conn = useApp((s) => s.conn);
  const [worktree, setWorktree] = useState<WorktreeDraft>(kept.worktree ?? NO_WORKTREE);
  const [gits, setGits] = useState<Record<string, FolderGit>>({});
  const [worktreeError, setWorktreeError] = useState<string>();
  const [temp, setTemp] = useState<TempDraft>(() => kept.temp ?? savedTemp() ?? NO_TEMP);
  const [again, setAgain] = useState(() => Boolean(savedTemp()));
  const [tempError, setTempError] = useState<string>();
  // Temporary sessions show only where the broker has them; a broker without them leaves the switch out.
  const available = options?.temp;
  const tempOn = Boolean(available && temp.on);

  // The broker's folders and the sessions', a worktree under its repository when that is offered too, latest first. A
  // temporary session's folder is its own and never offered.
  const all = useMemo(() => {
    const offered = new Set(options?.folders ?? []);
    const place = (cwd: string) => offeredFolder(cwd, offered);
    const last = new Map<string, number>();
    for (const s of sessions ?? []) if (!s.temp) last.set(place(s.cwd), Math.max(last.get(place(s.cwd)) ?? 0, s.lastModified));
    return [...new Set([...offered].map(place).concat([...last.keys()]))].filter(Boolean).sort((a, b) => (last.get(b) ?? 0) - (last.get(a) ?? 0));
  }, [options, sessions]);
  // A temporary session reads or tries out these: the folders new sessions start in and those the file viewer opens.
  const tempFolders = useMemo(() => [...new Set([...all, ...(options?.fileRoots ?? [])])], [all, options?.fileRoots]);
  const folders = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((f) => !q || f.toLowerCase().includes(q));
  }, [all, query]);
  // The default is the folder last picked here while it is listed, else the most recent one once the sessions are known,
  // which stays it while the screen is open.
  const [lastPicked] = useState(pickedFolder);
  const [fallback, setFallback] = useState<string | null>(null);
  useEffect(() => {
    if (!fallback && sessions && all[0]) setFallback(all[0]);
  }, [fallback, sessions, all]);
  const listed = lastPicked && (!options || !sessions || all.includes(lastPicked)) ? lastPicked : null;
  const cwd = chosen ?? listed ?? fallback ?? all[0] ?? null;
  const choose = (f: string) => {
    setChosen(f);
    pickFolder(f);
  };

  useEffect(() => {
    kept = { cwd: chosen, start, ...(worktree.on || worktree.base !== "fresh" || worktree.name !== undefined ? { worktree } : {}), ...(temp.on ? { temp } : {}) };
    saveKept(kept);
  }, [chosen, start, worktree, temp]);
  useEffect(() => setTempError(undefined), [temp]);

  // Whether the chosen folder can have a worktree of its own, asked once per folder while the screen is open.
  const git: FolderGit = (cwd && gits[cwd]) || "loading";
  const unknown = git === "loading" || "failed" in git;
  useEffect(() => {
    if (!cwd || conn !== "ready" || !unknown) return;
    let live = true;
    callFolder(cwd, "git").then(
      (info) => live && setGits((g) => ({ ...g, [cwd]: info })),
      (e: Error) => live && setGits((g) => ({ ...g, [cwd]: { failed: e.message } })),
    );
    return () => {
      live = false;
    };
  }, [cwd, conn, unknown]);
  useEffect(() => setWorktreeError(undefined), [cwd, worktree]);

  // A start in a worktree that failed says why under the switch, and the folder is asked about again; a temporary one
  // says why under its rules.
  useEffect(() => {
    onDraftFailed((message, failed) => {
      if (failed.temp) {
        setTempError(errorText(message));
        return true;
      }
      if (!failed.worktree) return false;
      setWorktreeError(errorText(message));
      setGits((g) => {
        const next = { ...g };
        delete next[failed.cwd];
        return next;
      });
      return true;
    });
    return () => onDraftFailed(undefined);
  }, []);
  const worktreeOn = worktree.on && !worktreeBlocked(git);
  const picked = worktreeOn ? worktreeChoice(git as Exclude<FolderGit, "loading" | { failed: string }>, worktree) : undefined;
  const worktreeHold = worktree.on && git === "loading" ? t("worktree를 사용할 수 있는지 확인하는 중입니다") : picked && "problem" in picked ? picked.problem : undefined;

  const change = (p: StartSettings) => setStart((s) => ({ ...s, ...p }));
  const reset = (key: keyof StartSettings) =>
    setStart((s) => {
      const next = { ...s };
      delete next[key];
      return next;
    });

  // "/model x" and "/effort x" become start settings; another command with a screen of its own opens it or says it
  // waits for the session. Any other command goes as the first message.
  const openCommand = (name: string, args?: string): boolean | "kept" => {
    const n = commandName(name);
    const target = commandSheet(name);
    if (args) {
      const v = args.trim();
      if (n === "model") {
        const m = v.toLowerCase() === "default" ? undefined : modelNamed(models, v);
        if (!m && v.toLowerCase() !== "default") {
          toast(t("목록에 없는 모델입니다"));
          return "kept";
        }
        if (m) change({ model: m.value });
        else reset("model");
      } else if (n === "effort") {
        const e = v.toLowerCase();
        if (e === "ultracode") change({ ultracode: true });
        else if (e === "auto") reset("effort");
        else if (EFFORTS.includes(e as EffortName)) change({ effort: e as EffortName });
        else {
          toast(t("알 수 없는 Effort입니다"));
          return "kept";
        }
      } else if (target) {
        toast(t("이 명령은 세션이 시작된 후 보내세요"));
        return "kept";
      } else return false;
      toast(t("시작 설정을 변경했습니다"));
      return true;
    }
    if (!target) return false;
    switch (target.sheet) {
      case "model":
      case "effort":
        setComposerSheet({ name: target.sheet, at: Date.now() });
        return true;
      case "usage":
        setUsage(true);
        return true;
      case "config":
        openSettingsFrom("claude");
        return true;
      case "permissions":
        openSettingsFrom("claude", "permissions");
        return true;
      case "context":
      case "mcp":
      case "outputStyle":
        setLater({ title: target.title, text: AFTER_START[target.sheet] });
        return true;
      default:
        toast(t("세션이 시작된 후 사용할 수 있습니다"));
        return "kept";
    }
  };

  // A temporary session starts in a folder of its own, so it names none and never goes into a worktree.
  const send = (text: string, attachments: string[]) => {
    if (!tempOn && !cwd) return false;
    const asked = startNewSession({
      t: "new_session",
      cwd: tempOn ? "" : cwd!,
      text,
      model: start.model,
      mode: start.mode,
      effort: start.effort,
      ...(start.ultracode ? { ultracode: true } : {}),
      ...(start.fast ? { fast: true } : {}),
      ...(start.thinking === false ? { thinking: false } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(tempOn ? { temp: tempRequest(temp) } : picked && "choice" in picked ? { worktree: picked.choice } : {}),
    });
    if (asked && tempOn) saveTemp(again ? temp : undefined);
    return asked;
  };

  // A worktree asked for and not yet possible holds the start; the composer keeps the message.
  const sendOrHold = (text: string, attachments: string[]) => {
    if (tempOn || !worktreeHold) return send(text, attachments);
    toast(worktreeHold);
    return true;
  };
  const tempHold = tempOn ? draftProblem(temp, available) : undefined;

  // With the keyboard up the screen fills what is left in view, so the header keeps the folder there over the composer.
  return (
    <div className="keyboard-screen flex h-dvh flex-col keyboard:fixed keyboard:inset-x-0 keyboard:top-(--vv-top) keyboard:h-(--vv-height)">
      <header className="screen-header pt-safe border-b border-line bg-bg">
        <div className="flex items-center gap-1 px-safe-2 py-2 short:py-0.5">
          <button onClick={nav.back} aria-label={t("뒤로")} className="-m-1 rounded-lg p-3">
            <Icon.back />
          </button>
          <div className="min-w-0 flex-1 short:flex short:items-baseline short:gap-2">
            <div className="shrink-0 text-[15px] font-semibold">{tempOn ? t("새 임시 세션") : t("새 세션")}</div>
            <div className="truncate text-xs text-muted" data-new-folder>
              {tempOn
                ? t("임시 폴더 · {chip} · {erase}", { chip: chipName(temp.chip), erase: eraseName(draftErase(temp)) })
                : cwd
                  ? `${placeLabel(cwd)} · ${shortPath(cwd)}`
                  : t("폴더를 선택하세요")}
            </div>
            {starting && (
              <div className="flex items-center gap-1.5 text-xs text-accent" data-start-note>
                <Spinner className="size-3" /> {!tempOn && picked && "choice" in picked ? t("worktree를 만드는 중…") : t("시작하는 중…")}
              </div>
            )}
          </div>
        </div>
      </header>

      <ScrollArea
        className="px-safe-0"
        onRefresh={() => {
          setGits({});
          return refreshAll();
        }}
      >
        <div className="mx-auto max-w-2xl px-4 py-4 short:py-2">
          {available && <TempSwitch draft={temp} available={available} disabled={starting} onChange={setTemp} />}
          {tempOn && available ? (
            <TempOptions
              draft={temp}
              available={available}
              candidates={tempFolders}
              error={tempError}
              disabled={starting}
              again={again}
              onAgain={(on) => {
                setAgain(on);
                if (!on) saveTemp(undefined);
              }}
              onChange={setTemp}
            />
          ) : (
            <>
              <div className="mb-2 text-sm font-semibold text-muted">{t("폴더")}</div>
              <FolderSearch query={query} onChange={setQuery} />
              <div className="overflow-hidden rounded-xl border border-line bg-surface">
                {folders.map((f) => (
                  <Fragment key={f}>
                    <FolderRow folder={f} current={cwd === f} disabled={starting} onPick={() => choose(f)} />
                    {cwd === f && <WorktreeOption info={git} draft={worktree} onChange={setWorktree} error={worktreeError} disabled={starting} />}
                  </Fragment>
                ))}
                {folders.length === 0 && <div className="px-3 py-4 text-center text-sm text-muted">{tc("folder list", "폴더가 없습니다")}</div>}
              </div>
            </>
          )}
        </div>
      </ScrollArea>

      <Composer
        draft={{ cwd: tempOn ? undefined : (cwd ?? undefined), start }}
        models={models}
        controllable={false}
        starting={starting}
        temp={tempOn}
        disabledReason={brokerOff ?? (tempOn ? tempHold : cwd ? undefined : t("폴더를 선택하세요"))}
        placeholder={tempOn ? t("임시 세션에서 무엇을 하시겠습니까?") : t("무엇을 하시겠습니까?")}
        onSend={sendOrHold}
        onStop={() => {}}
        onMode={(mode) => change({ mode })}
        onModel={(model) => change({ model })}
        onEffort={(effort) => change({ effort })}
        onUltracode={(on) => (on ? change({ ultracode: true }) : reset("ultracode"))}
        onFast={(on) => (on ? change({ fast: true }) : reset("fast"))}
        onThinking={(on) => (on ? reset("thinking") : change({ thinking: false }))}
        onReset={reset}
        onCommand={openCommand}
        openSheet={composerSheet}
      />

      {usage && cwd && <UsageSheet cwd={cwd} onClose={() => setUsage(false)} />}
      {later && (
        <Sheet title={t(later.title)} onClose={() => setLater(null)}>
          <p className="px-1 text-sm text-muted" data-after-start>
            {t(later.text)}
          </p>
        </Sheet>
      )}
    </div>
  );
}
