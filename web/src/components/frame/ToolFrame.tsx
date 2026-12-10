import { Suspense, createContext, lazy, memo, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { t, tc } from "../../i18n/index.ts";
import { dismissTop, layered, useLayer, useLayerState } from "../../nav.ts";
import { reloadApp, useApp, type AppState } from "../../state.ts";
import { glideTop, useToTop } from "../../topTap.ts";
import { useFits } from "../../viewport.ts";
import { Boundary } from "../Boundary.tsx";
import { Button, Icon, Spinner } from "../ui.tsx";
import { EmptyState } from "./Frame.tsx";
import { onOpenTool, useToolTabs, type ToolBodyProps, type ToolPlace, type ToolTab } from "./toolTabs.ts";

// A window this wide shows the tools beside the screen, a narrower one over it as a layer of the history.
const WIDE = "(min-width: 64rem)";
// What this browser keeps of the panel beside the screen: whether it is open, its tab and its width.
const PANEL_KEY = "ccrc.tools";
const PANEL_WIDTH = 480;
const PANEL_MIN = 320;
// The screen keeps at least this much of the window beside the panel.
const SCREEN_MIN = 400;
const PANEL_STEP = 24;
// The panel's width, which the screen beside it leaves free on its right.
const PANE_VAR = "--tool-pane";

interface Panel {
  open: boolean;
  tab?: string;
  width: number;
}

function readPanel(): Panel {
  try {
    const v = JSON.parse(localStorage.getItem(PANEL_KEY) ?? "{}") as Partial<Panel>;
    const width = typeof v.width === "number" && Number.isFinite(v.width) ? Math.max(PANEL_MIN, Math.round(v.width)) : PANEL_WIDTH;
    return { open: v.open === true, ...(typeof v.tab === "string" ? { tab: v.tab } : {}), width };
  } catch {
    return { open: false, width: PANEL_WIDTH };
  }
}

let panel = readPanel();
const panelListeners = new Set<() => void>();

function setPanel(patch: Partial<Panel>): void {
  panel = { ...panel, ...patch };
  try {
    localStorage.setItem(PANEL_KEY, JSON.stringify(panel));
  } catch {}
  for (const l of panelListeners) l();
}

function usePanel(): Panel {
  return useSyncExternalStore(
    (l) => (panelListeners.add(l), () => panelListeners.delete(l)),
    () => panel,
  );
}

let wideList: MediaQueryList | undefined;
const wideQuery = () => (wideList ??= matchMedia(WIDE));

function useWide(): boolean {
  return useSyncExternalStore(
    (l) => {
      wideQuery().addEventListener("change", l);
      return () => wideQuery().removeEventListener("change", l);
    },
    () => wideQuery().matches,
  );
}

const paneWidth = (w: number) => `min(${w}px, calc(100vw - ${SCREEN_MIN}px))`;
const widthFor = (w: number) => Math.round(Math.max(PANEL_MIN, Math.min(w, window.innerWidth - SCREEN_MIN)));

// The tabs available at place with their counts and whether they have a header button, as one string the app's store
// compares from one state to the next.
function availableKey(tabs: readonly ToolTab[], place: ToolPlace, app: AppState): string {
  const shown: [string, number, boolean][] = [];
  for (const tab of tabs) {
    try {
      if (!tab.available(place, app)) continue;
      const only = typeof tab.tabOnly === "function" ? tab.tabOnly(place) : tab.tabOnly === true;
      shown.push([tab.id, Math.max(0, Math.floor(tab.count?.(place, app) ?? 0)) || 0, !only]);
    } catch {}
  }
  return JSON.stringify(shown);
}

export interface Tools {
  place: ToolPlace;
  // button: the tab's button shows in the screen's header.
  tabs: { tab: ToolTab; count: number; button: boolean }[];
  // Beside the screen, in a wide window; else over it.
  wide: boolean;
  // The tab on show, null while the tools are closed.
  shown: string | null;
  // The layer over the screen holds an entry of the history.
  layer: boolean;
  // A header button: shows its tab, or in a wide window closes the panel showing it.
  pick: (id: string) => void;
  // Another tab while the tools show; no entry in the history.
  turn: (id: string) => void;
  // Closes the panel beside the screen.
  close: () => void;
  // The layer has left the history.
  closed: () => void;
  width: number;
}

// The tools of a screen: the tabs available there and which one shows, over the screen on a phone, beside it in a wide
// window. One screen at a time has them.
export function useTools(place: ToolPlace): Tools {
  const registered = useToolTabs();
  const key = useApp((s) => availableKey(registered, place, s));
  const tabs = useMemo(() => {
    const list = (JSON.parse(key) as [string, number, boolean][]).flatMap(([id, count, button]) => {
      const tab = registered.find((x) => x.id === id);
      return tab ? [{ tab, count, button }] : [];
    });
    if (list[0] && !list.some((x) => x.button)) list[0] = { ...list[0], button: true };
    return list;
  }, [registered, key]);
  const wide = useWide();
  const mem = usePanel();
  const [layer, setLayer, renameLayer] = useLayerState<string>("tools");
  const has = (id: string | null | undefined) => tabs.some((x) => x.tab.id === id);
  const first = tabs[0]?.tab.id ?? null;
  const shown = wide ? (mem.open && first !== null ? (has(mem.tab) ? mem.tab! : first) : null) : layer !== null && first !== null ? (has(layer) ? layer : first) : null;

  // A wide window shows the layer's tab beside the screen instead: once grown wide, or when a step forward opens it again.
  useEffect(() => {
    if (!wide || layer === null) return;
    setPanel({ open: true, tab: layer });
    setLayer(null);
  }, [wide, layer]);
  // The layer's entry names the tab it shows, which a step forward to it opens again.
  useEffect(() => {
    if (!wide && layer !== null && shown !== null && shown !== layer) renameLayer(shown);
  }, [wide, layer, shown]);

  const open = (id: string) => {
    if (wide) setPanel({ open: true, tab: id });
    else if (layer === null) setLayer(id);
    else renameLayer(id);
  };
  const latest = useRef({ has, open });
  useLayoutEffect(() => {
    latest.current = { has, open };
  });
  useEffect(
    () =>
      onOpenTool((id) => {
        if (!latest.current.has(id)) return false;
        latest.current.open(id);
        return true;
      }),
    [],
  );

  return {
    place,
    tabs,
    wide,
    shown,
    layer: !wide && layer !== null,
    pick: (id) => (wide && shown === id ? setPanel({ open: false }) : open(id)),
    turn: (id) => (wide ? setPanel({ tab: id }) : renameLayer(id)),
    close: () => setPanel({ open: false }),
    closed: () => setLayer(null),
    width: mem.width,
  };
}

// The room the screen leaves on its right for the panel beside it.
export const paneRoom = (tools: Tools) => (tools.wide && tools.shown !== null ? { marginRight: `var(${PANE_VAR})` } : undefined);

// The header's buttons of the tools available on the screen, nothing when none is. button: each button's own classes.
export function ToolEntry({ tools, className = "", button }: { tools: Tools; className?: string; button: string }) {
  const entries = tools.tabs.filter((x) => x.button);
  if (!entries.length) return null;
  return (
    <span className={`flex shrink-0 items-center gap-1 ${className}`} data-tool-entries>
      {entries.map(({ tab, count }) => {
        const on = tools.wide && tools.shown === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => tools.pick(tab.id)}
            aria-label={tab.name()}
            aria-pressed={tools.wide ? on : undefined}
            className={`relative shrink-0 rounded-lg ${on ? "bg-surface-2 text-fg" : "text-muted"} ${button}`}
            data-tool-entry={tab.id}
          >
            {tab.icon({ className: "size-5" })}
            {count > 0 && (
              <span className="absolute top-1 right-1 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-white" data-tool-count>
                {count}
              </span>
            )}
          </button>
        );
      })}
    </span>
  );
}

interface Slot {
  id: string;
  shown: boolean;
  bar: HTMLElement | null;
  actions: HTMLElement | null;
}

const Slots = createContext<Slot | null>(null);

// The second line of the tools' header while the tab shows: its path, its list of terminals. It hides while the iOS
// keyboard is up, so what must stay reachable then goes in ToolActions.
export function ToolBar({ children }: { children: ReactNode }) {
  const s = useContext(Slots);
  if (!s?.bar) return null;
  return createPortal(
    <div hidden={!s.shown} className="flex min-w-0 items-center gap-2 px-safe-3 pb-2 short:pb-1.5" data-tool-bar={s.id}>
      {children}
    </div>,
    s.bar,
  );
}

// Buttons at the end of the header's first line while the tab shows.
export function ToolActions({ children }: { children: ReactNode }) {
  const s = useContext(Slots);
  if (!s?.actions) return null;
  return createPortal(
    <div hidden={!s.shown} className="flex items-center gap-1" data-tool-actions={s.id}>
      {children}
    </div>,
    s.actions,
  );
}

// A tab's scrolling body: its scroll stays its own, and it carries data-fits while all of its content shows, which the
// keyboard rules of styles.css read. ref: the box, for a tab that reads or moves its scroll.
export function ToolScroll({ children, className = "", ref }: { children: ReactNode; className?: string; ref?: RefObject<HTMLDivElement | null> }) {
  const own = useRef<HTMLDivElement>(null);
  const box = ref ?? own;
  useFits(box);
  return (
    <div ref={box} className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${className}`} data-tool-scroll>
      {children}
    </div>
  );
}

const parts = new WeakMap<ToolTab, ComponentType<ToolBodyProps>>();

function partOf(tab: ToolTab): ComponentType<ToolBodyProps> {
  let part = parts.get(tab);
  if (!part) {
    part = lazy(tab.load);
    parts.set(tab, part);
  }
  return part;
}

// A tab's body: a spinner while its code comes, and if it does not come or cannot be drawn, why, with a way to try again.
// It draws again for its own props and state only, not each time the screen it is on draws (a conversation streaming).
const TabBody = memo(function TabBody({ tab, ...props }: ToolBodyProps & { tab: ToolTab }) {
  const [tries, setTries] = useState(0);
  const newBuild = useApp((s) => s.newBuild);
  const Part = partOf(tab);
  const reload = Boolean(newBuild) || tries > 0;
  return (
    <Boundary
      resetKey={String(tries)}
      onCatch={() => parts.delete(tab)}
      fallback={() => (
        <div className="flex flex-1 items-center justify-center" data-tool-failed>
          <EmptyState
            icon={<Icon.refresh className="size-6" />}
            title={t("열지 못했습니다")}
            detail={newBuild ? t("새 버전이 설치되었습니다. 새로고침하면 열립니다.") : tries > 0 ? t("다시 시도해도 열리지 않으면 앱을 새로고침하세요.") : t("네트워크를 확인하고 다시 시도하세요.")}
            action={
              <Button kind="primary" onClick={reload ? reloadApp : () => setTries((n) => n + 1)}>
                {reload ? t("새로고침") : t("다시 시도")}
              </Button>
            }
          />
        </div>
      )}
    >
      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center text-muted" data-tool-loading>
            <Spinner className="size-6" />
          </div>
        }
      >
        <Part {...props} />
      </Suspense>
    </Boundary>
  );
});

// The tabs, shaped as home's list tabs; moving between them makes no entry in the history.
function TabStrip({ tools, ids, center }: { tools: Tools; ids: string; center?: boolean }) {
  return (
    <div className={`flex min-w-0 flex-1 ${center ? "justify-center" : ""}`}>
      <div role="tablist" aria-label={tc("tools", "도구")} className="flex min-w-0 gap-1">
        {tools.tabs.map(({ tab, count }) => {
          const on = tab.id === tools.shown;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`${ids}t-${tab.id}`}
              aria-selected={on}
              aria-controls={on ? `${ids}p-${tab.id}` : undefined}
              onClick={() => tools.turn(tab.id)}
              className={`relative flex min-w-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm after:absolute after:inset-x-0 after:-inset-y-1.5 ${on ? "bg-surface-2 font-semibold" : "text-muted"}`}
              data-tool-tab={tab.id}
            >
              <span className="truncate">{tab.name()}</span>
              {count > 0 && <span className={`shrink-0 rounded-full px-1.5 text-xs leading-5 font-semibold ${on ? "bg-surface text-fg" : "bg-surface-2"}`}>{count}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// The tabs shown since the tools opened stay on the page, the others hidden, so each keeps its place and state.
function Bodies({ tools, ids, bar, actions }: { tools: Tools; ids: string; bar: HTMLElement | null; actions: HTMLElement | null }) {
  const [seen, setSeen] = useState<string[]>([]);
  const shown = tools.shown;
  if (shown !== null && !seen.includes(shown)) setSeen([...seen, shown]);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {seen.map((id) => {
        const tab = tools.tabs.find((x) => x.tab.id === id)?.tab;
        if (!tab) return null;
        const on = id === shown;
        return (
          <div key={id} role="tabpanel" id={`${ids}p-${id}`} aria-labelledby={`${ids}t-${id}`} hidden={!on} className="flex min-h-0 flex-1 flex-col" data-tool-body={id}>
            <Slots.Provider value={{ id, shown: on, bar, actions }}>
              <TabBody tab={tab} place={tools.place} shown={on} beside={tools.wide} />
            </Slots.Provider>
          </div>
        );
      })}
    </div>
  );
}

// On a phone: a layer over the screen, a screen of its own in the history, closed by the back and the edge swipe. Its
// back button steps back as the swipe does, so a layer a tab opened over it (a folder) closes first. A tap on the
// status bar takes the tab on show to its top. On a low screen the header folds away while the keyboard is up, leaving
// the room to the tab.
function ToolLayer({ tools }: { tools: Tools }) {
  const dismiss = useLayer(tools.closed);
  const ids = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const none = !tools.tabs.length;
  useEffect(() => {
    if (none) dismiss();
  }, [none]);
  useToTop(() => glideTop(ref.current?.querySelector<HTMLElement>("[data-tool-body]:not([hidden]) [data-tool-scroll]") ?? null));
  return (
    <div
      ref={ref}
      className="keyboard-screen fixed inset-0 z-30 flex flex-col bg-bg keyboard:bottom-auto keyboard:top-(--vv-top) keyboard:h-(--vv-height)"
      role="dialog"
      aria-label={tc("tools", "도구")}
      data-tool-layer
      data-to-top
    >
      <header className="screen-header pt-safe border-b border-line bg-bg short:keyboard:hidden">
        <div className="flex items-center gap-1 px-safe-2 py-2 short:py-0.5">
          <button type="button" onClick={dismissTop} aria-label={t("뒤로")} className="-m-1 shrink-0 rounded-lg p-3" data-tool-back>
            <Icon.back />
          </button>
          <TabStrip tools={tools} ids={ids} center />
          <div ref={setActions} className="flex min-w-9 shrink-0 items-center justify-end" />
        </div>
        <div ref={setBar} className="keyboard:hidden" />
      </header>
      <Bodies tools={tools} ids={ids} bar={bar} actions={actions} />
    </div>
  );
}

// The panel's left edge: a drag or the arrow keys change its width, which this browser keeps.
function Resizer({ width }: { width: number }) {
  const from = useRef<{ x: number; w: number; to: number } | undefined>(undefined);
  const end = () => {
    const f = from.current;
    from.current = undefined;
    if (f && f.to !== f.w) setPanel({ width: f.to });
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("도구 판 너비")}
      aria-valuenow={width}
      aria-valuemin={PANEL_MIN}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const w = widthFor(e.currentTarget.parentElement?.getBoundingClientRect().width ?? width);
        from.current = { x: e.clientX, w, to: w };
      }}
      onPointerMove={(e) => {
        const f = from.current;
        if (!f) return;
        f.to = widthFor(f.w + f.x - e.clientX);
        document.documentElement.style.setProperty(PANE_VAR, paneWidth(f.to));
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={(e) => {
        const by = e.key === "ArrowLeft" ? PANEL_STEP : e.key === "ArrowRight" ? -PANEL_STEP : 0;
        if (!by) return;
        e.preventDefault();
        setPanel({ width: widthFor(width + by) });
      }}
      className="absolute inset-y-0 -left-1.5 z-10 w-3 cursor-col-resize touch-none outline-none hover:bg-accent/25 focus-visible:bg-accent/25"
      data-tool-resize
    />
  );
}

// In a wide window: a panel beside the screen, opened and closed by the header's buttons, out of the history. Escape
// pressed in it while no layer is open is the panel's, never the screen's back (nav.ts).
function ToolPanel({ tools }: { tools: Tools }) {
  const ids = useId();
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty(PANE_VAR, paneWidth(tools.width));
  }, [tools.width]);
  useLayoutEffect(
    () => () => {
      document.documentElement.style.removeProperty(PANE_VAR);
    },
    [],
  );
  return (
    <aside
      className="keyboard-screen fixed inset-y-0 right-0 z-30 flex w-(--tool-pane) flex-col border-l border-line bg-bg keyboard:bottom-auto keyboard:top-(--vv-top) keyboard:h-(--vv-height)"
      aria-label={tc("tools", "도구")}
      data-tool-panel
      onKeyDown={(e) => {
        if (e.key === "Escape" && !layered()) e.stopPropagation();
      }}
    >
      <Resizer width={tools.width} />
      <header className="pt-safe border-b border-line bg-bg">
        <div className="flex items-center gap-1 px-2 py-2 short:py-0.5">
          <TabStrip tools={tools} ids={ids} />
          <div ref={setActions} className="flex shrink-0 items-center" />
          <button type="button" onClick={tools.close} aria-label={t("닫기")} className="-m-1 shrink-0 rounded-lg p-3 text-muted" data-tool-close>
            <Icon.x />
          </button>
        </div>
        <div ref={setBar} className="keyboard:hidden" />
      </header>
      <Bodies tools={tools} ids={ids} bar={bar} actions={actions} />
    </aside>
  );
}

// The screen's tools on show: nothing while closed or with no tab available.
export function ToolFrame({ tools }: { tools: Tools }) {
  if (tools.wide) return tools.shown !== null ? <ToolPanel tools={tools} /> : null;
  return tools.layer ? <ToolLayer tools={tools} /> : null;
}
