import "@xterm/xterm/css/xterm.css";
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from "react";
import type { TermInfo } from "../../../../broker/src/term/protocol.ts";
import { ApiError } from "../../api.ts";
import { t } from "../../i18n/index.ts";
import { baseName, shortPath } from "../../labels.ts";
import { useLayer } from "../../nav.ts";
import { toast } from "../../state.ts";
import { shownName } from "../../temp.ts";
import { copyText } from "../clipboard.ts";
import { FileLinks } from "../fileLinks.ts";
import { EmptyState } from "../frame/Frame.tsx";
import { ToolActions, ToolBar, ToolScroll } from "../frame/ToolFrame.tsx";
import type { ToolBodyProps, ToolPlace } from "../frame/toolTabs.ts";
import { KeyStrip, type StripKey } from "../KeyStrip.tsx";
import { useStepUp } from "../StepUp.tsx";
import { Button, Choice, Icon, Sheet, Spinner } from "../ui.tsx";
import { ofSession } from "./count.ts";
import { keyData, linePaste, lineText, tapMod, withMods, type BarKey } from "./model.ts";
import {
  FONT_MAX,
  FONT_MIN,
  closeTerminal,
  createTerminal,
  dropClip,
  drafts,
  lastOutput,
  mountScreen,
  noteSent,
  paste,
  placeOrder,
  readHistory,
  readyAgain,
  refreshView,
  restartTerminal,
  screenTerm,
  select,
  send,
  sentLines,
  setDirect,
  setMods,
  setOpener,
  setPrefs,
  showing,
  takesPaste,
  termState,
  type,
  useLooksDark,
  usePrefs,
  useTerm,
} from "./store.ts";
import { StaleBand } from "./Stale.tsx";
import { termTheme } from "./theme.ts";
import { NO_AUTOFILL } from "../../fields.ts";

const coarseQuery = matchMedia("(pointer: coarse)");
function useCoarse(): boolean {
  return useSyncExternalStore(
    (l) => (coarseQuery.addEventListener("change", l), () => coarseQuery.removeEventListener("change", l)),
    () => coarseQuery.matches,
  );
}

// What a refused request says to the user.
function failText(e: unknown): string {
  const code = e instanceof ApiError ? e.body.error : undefined;
  switch (code) {
    case "too_many":
      return t("터미널 {n}개가 모두 실행 중입니다", { n: termState().max });
    case "host_unavailable":
      return t("터미널 프로그램이 아직 준비되지 않았습니다. 잠시 후 다시 시도하세요.");
    case "bad_cwd":
      return t("이 폴더에서 열 수 없습니다");
    case "folder_slow":
      return t("폴더가 응답하지 않습니다");
    case "spawn_failed":
      return t("셸을 시작하지 못했습니다");
    case "terminal_off":
      return t("터미널이 꺼져 있습니다");
    case "terminal_device":
      return t("이 기기는 터미널을 사용할 수 없습니다");
    case "not_window":
      return t("다른 창에서 사용하고 있습니다");
    case "not_found":
      return t("해당 터미널은 더 이상 없습니다");
    default:
      return t("하지 못했습니다");
  }
}

// A terminal's name as it shows: the name given, else the title its program set, else the program in front.
const termName = (x: TermInfo): string => shownName(x.name || x.title || baseName(x.program || x.shell).replace(/^-/, "") || t("터미널"));
// Its folder from the home folder (~), as its last two folders when deeper.
function termFolder(x: TermInfo): string {
  const p = shortPath(x.cwd);
  const parts = p.split("/");
  return shownName(parts.length > 3 ? `…/${parts.slice(-2).join("/")}` : p);
}
const endedText = (x: TermInfo): string => (x.exit?.signal ? t("종료됨(신호 {n})", { n: x.exit.signal }) : t("종료됨(코드 {n})", { n: x.exit?.code ?? 0 }));

export default function TerminalTab({ place, shown, beside }: ToolBodyProps) {
  const phase = useTerm((s) => s.phase);
  const terminals = useTerm((s) => s.terminals);
  const selected = useTerm((s) => s.selected);
  const listed = useTerm((s) => s.listed);
  const direct = useTerm((s) => s.direct || s.altScreen);
  const hostGone = useTerm((s) => s.hostGone);
  const clip = useTerm((s) => s.clip);
  const dark = useLooksDark();
  const coarse = useCoarse();
  const pc = beside && !coarse;
  const stepUp = useStepUp();
  const openFile = useContext(FileLinks);
  const input = useRef<HTMLInputElement>(null);
  const [sheet, setSheet] = useState<"list" | "more" | null>(null);
  const [history, setHistory] = useState(false);
  const asked = useRef(false);
  const sel = terminals.find((x) => x.id === selected);

  useEffect(() => {
    setOpener(openFile);
    return () => setOpener(null);
  }, [openFile]);
  useEffect(() => (shown ? showing(place) : undefined), [shown, place]);

  // Doing what asks for a passkey confirmation first (StepUp.tsx); a refusal shows as a toast.
  const act = async <T,>(fn: () => Promise<T>, what?: ReactNode): Promise<T | undefined> => {
    try {
      return await stepUp.run(fn, what);
    } catch (e) {
      toast(failText(e));
    }
  };
  const create = () => void act(() => createTerminal(place), t("새 터미널을 엽니다"));
  const restart = (id: string) => void act(() => restartTerminal(id), t("터미널을 다시 시작합니다"));
  const connectAgain = () => void act(readyAgain, t("터미널에 연결합니다"));

  // A confirmation due as the tab opens is asked at once, once each time it opens.
  useEffect(() => {
    if (!shown) asked.current = false;
    else if (phase === "step_up" && !asked.current) {
      asked.current = true;
      connectAgain();
    }
  }, [shown, phase]);

  // The input line has the keyboard while typing goes there; a tap on the screen gives it to the line too.
  useEffect(() => {
    const ta = screenTerm()?.textarea;
    if (!ta || pc) return;
    const toLine = () => {
      if (!termState().direct && !termState().altScreen) input.current?.focus();
    };
    ta.addEventListener("focus", toLine);
    return () => ta.removeEventListener("focus", toLine);
  }, [pc, sel?.id, phase]);
  useEffect(() => {
    if (!shown || !sel || sel.exit) return;
    if (pc || direct) {
      if (document.activeElement === input.current || pc) screenTerm()?.focus();
    } else if (document.activeElement === screenTerm()?.textarea) input.current?.focus();
  }, [direct, pc, shown, sel?.id]);

  const blocked: ReactNode =
    phase === "off" ? (
      <EmptyState icon={<Icon.terminal className="size-6" />} title={t("터미널이 꺼져 있습니다")} detail={t("노트북에서 ccrc config set terminal on 으로 켭니다.")} />
    ) : phase === "device" ? (
      <EmptyState icon={<Icon.terminal className="size-6" />} title={t("이 기기는 터미널을 사용할 수 없습니다")} detail={t("노트북의 terminalDevices 설정에 이 기기가 없습니다.")} />
    ) : phase === "elsewhere" ? (
      <EmptyState icon={<Icon.terminal className="size-6" />} title={t("다른 창에서 사용하고 있습니다")} detail={t("이 창이 다시 사용 중인 창이 되면 계속됩니다.")} />
    ) : phase === "login" ? (
      <EmptyState icon={<Icon.terminal className="size-6" />} title={t("로그인이 종료되었습니다")} detail={t("다시 로그인하면 계속됩니다.")} />
    ) : phase === "passkey" ? (
      <EmptyState icon={<Icon.shield className="size-6" />} title={t("다시 확인해야 합니다")} detail={t("로그인을 계속하려면 이 기기의 패스키(Face ID)로 확인하세요.")} />
    ) : phase === "step_up" ? (
      <EmptyState
        icon={<Icon.shield className="size-6" />}
        title={t("다시 확인해야 합니다")}
        detail={t("터미널에 연결하려면 이 기기의 로그인을 다시 확인하세요.")}
        action={
          <Button kind="primary" onClick={connectAgain}>
            {t("확인하고 연결")}
          </Button>
        }
      />
    ) : null;

  const here = placeOrder(terminals, place).filter((x) => place.kind === "home" || ofSession(x, place.sessionId, place.cwd));
  const others = terminals.length - here.length;
  const empty: ReactNode =
    phase !== "ready" && (!listed || !sel) ? (
      <div className="flex h-full items-center justify-center text-muted" data-term-connecting>
        <Spinner className="size-6" />
      </div>
    ) : !sel ? (
      <EmptyState
        icon={<Icon.terminal className="size-6" />}
        title={hostGone ? t("터미널 프로그램이 종료되었습니다") : place.kind === "chat" ? t("이 세션 폴더의 터미널이 없습니다") : t("열린 터미널이 없습니다")}
        detail={place.kind === "chat" ? t("세션 폴더에서 새 터미널을 엽니다.") : t("홈 폴더에서 새 터미널을 엽니다.")}
        action={
          <div className="flex flex-col items-center gap-2">
            <Button kind="primary" onClick={create}>
              {t("새 터미널")}
            </Button>
            {others > 0 && (
              <Button kind="ghost" onClick={() => setSheet("list")}>
                {t("다른 터미널 {n}개", { n: others })}
              </Button>
            )}
          </div>
        }
      />
    ) : null;

  const theme = termTheme(dark);
  return (
    <>
      {sel && !blocked && (pc ? <PcTabs list={placeOrder(terminals, place)} selected={sel.id} onNew={create} onHistory={() => setHistory(true)} /> : <PhoneBar sel={sel} count={terminals.length} onList={() => setSheet("list")} onHistory={() => setHistory(true)} />)}
      <ToolActions>
        {!blocked && !pc && (
          <button type="button" onClick={create} aria-label={t("새 터미널")} className="rounded-lg p-2.5 text-muted" data-term-new>
            <Icon.plus className="size-5" />
          </button>
        )}
        <button type="button" onClick={() => setSheet("more")} aria-label={t("터미널 메뉴")} className="rounded-lg p-2.5 text-muted" data-term-more>
          <Icon.dots className="size-5" />
        </button>
      </ToolActions>
      <div className="relative flex min-h-0 flex-1 flex-col" data-terminal data-term-dark={dark || undefined}>
        {blocked ?? (
          <>
            {(phase === "again" || phase === "down") && <Band text={t("다시 연결하는 중…")} />}
            {clip !== undefined && (
              <Band
                text={t("복사할 글을 받았습니다")}
                action={t("복사")}
                onAction={() => {
                  copyText(clip, t("복사했습니다"));
                  dropClip();
                }}
                onClose={dropClip}
              />
            )}
            <div className="relative min-h-0 flex-1" style={{ background: theme.background }}>
              <Screen gutter={!pc} />
              {empty && (
                <div className="absolute inset-0 overflow-y-auto bg-bg" data-term-empty>
                  {empty}
                </div>
              )}
            </div>
            {sel?.exit ? (
              <Ended term={sel} onRestart={() => restart(sel.id)} onClose={() => void act(() => closeTerminal(sel.id))} />
            ) : (
              sel &&
              !pc && (
                <>
                  {!direct && <InputLine key={sel.id} id={sel.id} inputRef={input} />}
                  <KeyBar inputRef={input} direct={direct} />
                </>
              )
            )}
          </>
        )}
      </div>
      {history && sel && (
        <HistoryView
          term={sel}
          pc={pc}
          onClose={() => {
            setHistory(false);
            if (pc) screenTerm()?.focus();
          }}
        />
      )}
      {sheet === "list" && <ListSheet place={place} onClose={() => setSheet(null)} onNew={create} onRestart={restart} act={act} />}
      {sheet === "more" && <MoreSheet sel={sel} pc={pc} onClose={() => setSheet(null)} onNew={create} onList={() => setSheet("list")} onHistory={() => setHistory(true)} act={act} />}
      {stepUp.sheet}
    </>
  );
}

function Screen({ gutter }: { gutter: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => mountScreen(ref.current!), []);
  // The left edge of a phone's screen stays clear for the back swipe.
  return <div ref={ref} className={`absolute inset-0 overflow-hidden py-1 pr-1 ${gutter ? "pl-5" : "pl-2"}`} data-term-screen />;
}

function Band({ text, action, onAction, onClose }: { text: string; action?: string; onAction?: () => void; onClose?: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-2 bg-surface-2 px-safe-3 py-1.5 text-[13px]" role="status" data-term-band>
      <span className="min-w-0 flex-1 break-keep">{text}</span>
      {action && (
        <button type="button" onClick={onAction} className="shrink-0 rounded-lg px-2 py-1 font-semibold text-accent">
          {action}
        </button>
      )}
      {onClose && (
        <button type="button" onClick={onClose} aria-label={t("닫기")} className="-m-1 shrink-0 rounded-lg p-2 text-muted">
          <Icon.x className="size-4" />
        </button>
      )}
    </div>
  );
}

function Ended({ term, onRestart, onClose }: { term: TermInfo; onRestart: () => void; onClose: () => void }) {
  return (
    <div className="pb-safe flex shrink-0 items-center gap-2 border-t border-line bg-bg px-safe-3 pt-2" data-term-ended>
      <span className="min-w-0 flex-1 text-[13px] text-muted">{endedText(term)}</span>
      <Button kind="primary" onClick={onRestart}>
        {t("다시 시작")}
      </Button>
      <Button onClick={onClose}>{t("닫기")}</Button>
    </div>
  );
}

// The second line of the header on a phone: the terminal shown, its folder and how many there are, which opens the list.
function PhoneBar({ sel, count, onList, onHistory }: { sel: TermInfo; count: number; onList: () => void; onHistory: () => void }) {
  return (
    <ToolBar>
      <button type="button" onClick={onList} className="flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-surface-2 px-3 py-1.5 text-left text-[13px]" data-term-switch>
        <span className={`size-2 shrink-0 rounded-full ${sel.exit ? "bg-muted" : "bg-ok"}`} />
        <span className="min-w-0 truncate font-medium">{termName(sel)}</span>
        <span className="min-w-0 flex-1 truncate text-muted">{termFolder(sel)}</span>
        <span className="shrink-0 rounded-full bg-surface px-1.5 text-xs leading-5 font-semibold" data-term-count>
          {count}
        </span>
      </button>
      <button type="button" onClick={onHistory} aria-label={t("출력 기록 보기")} className="-m-1 shrink-0 rounded-lg p-2.5 text-muted" data-term-history>
        <Icon.history className="size-5" />
      </button>
    </ToolBar>
  );
}

// The same on a computer: the terminals as tabs.
function PcTabs({ list, selected, onNew, onHistory }: { list: TermInfo[]; selected: string; onNew: () => void; onHistory: () => void }) {
  return (
    <ToolBar>
      <div role="tablist" aria-label={t("터미널")} className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none]" data-term-tabs>
        {list.map((x) => (
          <button
            key={x.id}
            type="button"
            role="tab"
            aria-selected={x.id === selected}
            onClick={() => select(x.id)}
            className={`flex max-w-48 shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-[13px] ${x.id === selected ? "bg-surface-2 font-semibold" : "text-muted"}`}
            title={shownName(shortPath(x.cwd))}
            data-term-tab={x.id}
          >
            <span className={`size-1.5 shrink-0 rounded-full ${x.exit ? "bg-muted" : "bg-ok"}`} />
            <span className="truncate">{termName(x)}</span>
          </button>
        ))}
      </div>
      <button type="button" onClick={onNew} aria-label={t("새 터미널")} className="shrink-0 rounded-lg p-1.5 text-muted" data-term-new>
        <Icon.plus className="size-4" />
      </button>
      <button type="button" onClick={onHistory} aria-label={t("출력 기록 보기")} className="shrink-0 rounded-lg p-1.5 text-muted" data-term-history>
        <Icon.history className="size-4" />
      </button>
    </ToolBar>
  );
}

// Puts text over what is selected in the input line, or where the cursor is, as typing does.
function intoLine(el: HTMLInputElement, s: string, from = el.selectionStart ?? el.value.length, to = el.selectionEnd ?? el.value.length): void {
  el.setRangeText(s, from, to, "end");
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

// Several lines go to the program together with the line's own text around them.
function pasteIntoLine(el: HTMLInputElement, text: string): void {
  const to = linePaste(text, takesPaste());
  if (to === "nowhere") toast(t("여러 줄은 '직접'을 켜고 붙여넣으세요"));
  else if (to !== "program") intoLine(el, to.line);
  else if (paste(el.value.slice(0, el.selectionStart ?? undefined) + text + el.value.slice(el.selectionEnd ?? el.value.length))) intoLine(el, "", 0, el.value.length);
}

function InputLine({ id, inputRef }: { id: string; inputRef: RefObject<HTMLInputElement | null> }) {
  const [text, setText] = useState(() => drafts.get(id) ?? "");
  const secret = useTerm((s) => s.secret);
  const at = useRef(sentLines.length);
  const change = (raw: string) => {
    const v = lineText(raw);
    setText(v);
    drafts.set(id, v);
  };
  const recall = (to: number) => {
    at.current = Math.max(0, Math.min(sentLines.length, to));
    change(sentLines[at.current] ?? "");
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!send(`${text}\r`)) return;
        if (!secret) noteSent(text);
        at.current = sentLines.length;
        change("");
      }}
      className="flex shrink-0 items-center gap-2 border-t border-line bg-bg px-safe-3 pt-2 pb-1 short:keyboard:pt-1"
      data-term-line
    >
      <input
        {...NO_AUTOFILL}
        ref={inputRef}
        value={text}
        onChange={(e) => change(e.target.value)}
        onPaste={(e) => {
          const pasted = e.clipboardData.getData("text/plain");
          if (!/[\r\n]/.test(pasted)) return;
          e.preventDefault();
          pasteIntoLine(e.currentTarget, pasted);
        }}
        onBeforeInput={(e) => {
          const s = termState();
          if ((s.ctrl === "off" && s.altKey === "off") || !e.data || e.nativeEvent.isComposing) return;
          e.preventDefault();
          type(e.data);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") {
            e.preventDefault();
            send("\x1b");
          } else if (e.key === "Tab") {
            e.preventDefault();
            if (send(`${text}\t`)) change("");
          } else if (e.key === "Backspace" && !text) {
            e.preventDefault();
            send("\x7f");
          } else if (e.key === "ArrowUp" && sentLines.length && !secret) {
            e.preventDefault();
            recall(at.current - 1);
          } else if (e.key === "ArrowDown" && at.current < sentLines.length) {
            e.preventDefault();
            recall(at.current + 1);
          } else if (e.ctrlKey && !e.metaKey && e.key.length === 1) {
            e.preventDefault();
            send(withMods(e.key, true, e.altKey));
          }
        }}
        type={secret ? "password" : "text"}
        enterKeyHint="send"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        aria-label={secret ? t("암호") : t("터미널에 보낼 줄")}
        placeholder={secret ? t("암호 · 기록되지 않음") : t("명령")}
        className="min-w-0 flex-1 rounded-xl bg-surface-2 px-3 py-2 font-mono text-base outline-none short:keyboard:py-1"
        data-term-input
        data-secret={secret || undefined}
      />
      <button type="submit" onMouseDown={(e) => e.preventDefault()} aria-label={t("보내기")} className="shrink-0 rounded-full bg-accent p-2 text-white" data-term-send>
        <Icon.send className="size-4" />
      </button>
    </form>
  );
}

const KEYS: { key: BarKey | "ctrl" | "alt" | "text" | "paste" | "hide"; label: string; text?: string; aria?: () => string }[] = [
  { key: "esc", label: "esc" },
  { key: "tab", label: "tab" },
  { key: "ctrl", label: "ctrl" },
  { key: "alt", label: "alt" },
  { key: "left", label: "←", aria: () => t("왼쪽") },
  { key: "up", label: "↑", aria: () => t("위") },
  { key: "down", label: "↓", aria: () => t("아래") },
  { key: "right", label: "→", aria: () => t("오른쪽") },
  { key: "text", label: "|", text: "|" },
  { key: "text", label: "~", text: "~" },
  { key: "text", label: "/", text: "/" },
  { key: "text", label: "-", text: "-" },
  { key: "pgup", label: "PgUp" },
  { key: "pgdn", label: "PgDn" },
  { key: "home", label: "Home" },
  { key: "end", label: "End" },
  { key: "paste", label: "", aria: () => t("붙여넣기") },
  { key: "hide", label: "", aria: () => t("키보드 내리기") },
];

// The terminal's keys over the phone's keyboard: in the input line a character goes into the line, elsewhere to the
// terminal.
function KeyBar({ inputRef, direct }: { inputRef: RefObject<HTMLInputElement | null>; direct: boolean }) {
  const ctrl = useTerm((s) => s.ctrl);
  const altKey = useTerm((s) => s.altKey);
  const press = async (k: (typeof KEYS)[number]) => {
    const s = termState();
    if (k.key === "ctrl") return setMods({ ctrl: tapMod(s.ctrl) });
    if (k.key === "alt") return setMods({ altKey: tapMod(s.altKey) });
    if (k.key === "hide") return (document.activeElement as HTMLElement | null)?.blur();
    if (k.key === "paste") {
      const text = await navigator.clipboard?.readText().catch(() => undefined);
      if (!text) return;
      const line = inputRef.current;
      if (direct || !line) paste(text);
      else pasteIntoLine(line, text);
      return;
    }
    const el = inputRef.current;
    if (k.key === "text") {
      if (s.ctrl !== "off" || s.altKey !== "off" || direct || !el) type(k.text!);
      else intoLine(el, k.text!);
      return;
    }
    if (k.key === "tab" && !direct && el?.value) {
      if (send(`${el.value}\t`)) intoLine(el, "", 0, el.value.length);
      return;
    }
    send(keyData(k.key, { ctrl: s.ctrl !== "off", alt: s.altKey !== "off", appCursor: screenTerm()?.modes.applicationCursorKeysMode }));
    if (s.ctrl === "once" || s.altKey === "once") setMods({ ctrl: s.ctrl === "once" ? "off" : s.ctrl, altKey: s.altKey === "once" ? "off" : s.altKey });
  };
  const keys: StripKey[] = [
    {
      id: "direct",
      label: (
        <>
          <Icon.keyboard className="size-4" />
          {t("직접")}
        </>
      ),
      wide: true,
      pressed: direct,
      run: () => {
        const next = !termState().direct;
        setDirect(next);
        if (next) screenTerm()?.focus();
        else inputRef.current?.focus();
      },
    },
    ...KEYS.map((k): StripKey => {
      const held = k.key === "ctrl" ? ctrl : k.key === "alt" ? altKey : "off";
      return {
        id: k.key === "text" ? k.text! : k.key,
        label: k.key === "paste" ? <Icon.copy className="size-4" /> : k.key === "hide" ? <Icon.chevronDown className="size-4" /> : k.label,
        aria: k.aria?.(),
        pressed: k.key === "ctrl" || k.key === "alt" ? held !== "off" : undefined,
        held: held !== "off" ? held : undefined,
        run: () => void press(k),
      };
    }),
  ];
  return <KeyStrip name="term" keys={keys} />;
}

function copyLast(): void {
  const { text, whole } = lastOutput();
  copyText(text, whole ? t("마지막 출력을 복사했습니다") : t("화면에 보이는 부분을 복사했습니다"));
}

// The terminal's past output kept on the laptop as text: scrolled, selected and copied as the phone does any text. On a
// computer it takes the keyboard: the arrow and page keys scroll it, Escape closes it.
function HistoryView({ term, pc, onClose }: { term: TermInfo; pc: boolean; onClose: () => void }) {
  const dismiss = useLayer(onClose);
  const [got, setGot] = useState<{ html: string; more: boolean } | "failed">();
  const [tries, setTries] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLPreElement>(null);
  const theme = termTheme(useLooksDark());
  useEffect(() => {
    setGot(undefined);
    readHistory().then(setGot, () => setGot("failed"));
  }, [term.id, tries]);
  useLayoutEffect(() => {
    if (got && got !== "failed" && box.current) box.current.scrollTop = box.current.scrollHeight;
    if (pc) text.current?.focus({ preventScroll: true });
  }, [got]);
  return (
    <div
      className="absolute inset-0 z-10 flex flex-col bg-bg"
      onKeyDown={(e) => {
        if (!pc || e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      }}
      data-term-history-view
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-safe-3 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{t("출력 기록 · {name}", { name: termName(term) })}</span>
        <button type="button" onClick={copyLast} className="shrink-0 rounded-lg px-2 py-1 text-[13px] font-semibold text-accent" data-term-copy-last>
          {t("마지막 출력 복사")}
        </button>
        <button type="button" onClick={dismiss} aria-label={t("닫기")} className="-m-1 shrink-0 rounded-lg p-2 text-muted" data-term-history-close>
          <Icon.x className="size-4" />
        </button>
      </div>
      <ToolScroll ref={box} className="px-safe-3 py-2">
        {got === undefined ? (
          <div className="flex justify-center py-8 text-muted">
            <Spinner className="size-6" />
          </div>
        ) : got === "failed" ? (
          <EmptyState
            icon={<Icon.history className="size-6" />}
            title={t("기록을 읽지 못했습니다")}
            action={
              <Button onClick={() => setTries((n) => n + 1)}>{t("다시 시도")}</Button>
            }
          />
        ) : (
          <pre
            ref={text}
            tabIndex={-1}
            className="selectable pb-safe font-mono text-[12.5px] leading-snug break-all whitespace-pre-wrap outline-none"
            style={{ "--term-fg": theme.foreground, "--term-bg": theme.background, color: "var(--term-fg)" } as CSSProperties}
            dangerouslySetInnerHTML={{ __html: got.html }}
            data-term-history-text
          />
        )}
      </ToolScroll>
    </div>
  );
}

// The terminals, those that belong where the tools show first: switch, open a new one, start an ended one again, close.
function ListSheet({
  place,
  onClose,
  onNew,
  onRestart,
  act,
}: {
  place: ToolPlace;
  onClose: () => void;
  onNew: () => void;
  onRestart: (id: string) => void;
  act: (fn: () => Promise<unknown>) => Promise<unknown>;
}) {
  const terminals = useTerm((s) => s.terminals);
  const selected = useTerm((s) => s.selected);
  const host = useTerm((s) => s.host);
  const max = useTerm((s) => s.max);
  const [closing, setClosing] = useState<string>();
  useEffect(() => void refreshView(), []);
  const list = placeOrder(terminals, place);
  const full = terminals.length >= max && terminals.every((x) => !x.exit);
  return (
    <Sheet title={t("터미널")} onClose={onClose}>
      {host?.stale && <StaleBand version={host.version} onDone={() => void refreshView()} className="mb-3" />}
      <div className="flex flex-col" data-term-list>
        {list.map((x) => (
          <div key={x.id} className="flex min-h-12 items-center gap-2 rounded-xl px-1" data-term-row={x.id} data-selected={x.id === selected || undefined}>
            <button
              type="button"
              onClick={() => {
                select(x.id);
                onClose();
              }}
              className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-2 text-left enabled:hover:bg-surface-2"
            >
              <span className={`size-2.5 shrink-0 rounded-full ${x.exit ? "bg-muted" : "bg-ok"}`} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px]">{termName(x)}</span>
                <span className="block truncate text-xs text-muted">{x.exit ? `${endedText(x)} · ${termFolder(x)}` : termFolder(x)}</span>
              </span>
              {x.id === selected && <Icon.check className="size-4 shrink-0 text-accent" />}
            </button>
            {x.exit && (
              <Button kind="secondary" onClick={() => onRestart(x.id)}>
                {t("다시 시작")}
              </Button>
            )}
            {closing === x.id ? (
              <Button kind="danger" onClick={() => void act(() => closeTerminal(x.id)).then(() => setClosing(undefined))}>
                {x.exit ? t("닫기") : t("종료 후 닫기")}
              </Button>
            ) : (
              <button type="button" onClick={() => (x.exit ? void act(() => closeTerminal(x.id)) : setClosing(x.id))} aria-label={t("닫기")} className="shrink-0 rounded-lg p-2.5 text-muted" data-term-close={x.id}>
                <Icon.x className="size-4" />
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-col gap-1">
        <Button
          kind="primary"
          disabled={full}
          onClick={() => {
            onClose();
            onNew();
          }}
        >
          {t("새 터미널")}
        </Button>
        {full && <p className="text-center text-xs text-muted">{t("터미널 {n}개가 모두 실행 중입니다", { n: max })}</p>}
      </div>
    </Sheet>
  );
}

function MoreSheet({
  sel,
  pc,
  onClose,
  onNew,
  onList,
  onHistory,
  act,
}: {
  sel?: TermInfo;
  pc: boolean;
  onClose: () => void;
  onNew: () => void;
  onList: () => void;
  onHistory: () => void;
  act: (fn: () => Promise<unknown>) => Promise<unknown>;
}) {
  const prefs = usePrefs();
  const direct = useTerm((s) => s.direct);
  const [closing, setClosing] = useState(false);
  const then = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return (
    <Sheet title={t("터미널")} onClose={onClose}>
      <div className="flex flex-col">
        <Choice label={t("새 터미널")} onClick={then(onNew)} />
        {!pc && <Choice label={t("터미널 목록")} next onClick={then(onList)} />}
        {sel && <Choice label={t("출력 기록 보기")} onClick={then(onHistory)} />}
        {sel && <Choice label={t("마지막 출력 복사")} onClick={then(copyLast)} />}
        {sel && !pc && <Choice label={t("직접 입력")} hint={t("글자를 즉시 터미널에 보냅니다. vim·less 를 열면 자동으로 켜집니다.")} selected={direct} onClick={then(() => setDirect(!direct))} />}
        <div className="flex min-h-11 items-center justify-between gap-3 px-3 py-1.5">
          <span className="text-[15px]">{t("글자 크기")}</span>
          <span className="flex items-center gap-1">
            <Button onClick={() => setPrefs({ font: Math.max(FONT_MIN, prefs.font - 1) })} disabled={prefs.font <= FONT_MIN}>
              A−
            </Button>
            <span className="w-10 text-center font-mono text-[13px]" data-term-font>
              {prefs.font}
            </span>
            <Button onClick={() => setPrefs({ font: Math.min(FONT_MAX, prefs.font + 1) })} disabled={prefs.font >= FONT_MAX}>
              A+
            </Button>
          </span>
        </div>
        <Choice label={t("터미널 다크 고정")} selected={prefs.dark} onClick={() => setPrefs({ dark: !prefs.dark })} />
        {sel &&
          (closing ? (
            <Button kind="danger" className="mt-2" onClick={() => void act(() => closeTerminal(sel.id)).then(onClose)}>
              {sel.exit ? t("이 터미널 닫기") : t("실행 중인 프로그램을 종료하고 닫기")}
            </Button>
          ) : (
            <Choice label={t("이 터미널 닫기")} onClick={() => setClosing(true)} />
          ))}
      </div>
    </Sheet>
  );
}
