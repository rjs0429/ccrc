import { useEffect, useState } from "react";
import { AppBoundary } from "./components/Boundary.tsx";
import { Notice, Skeleton, SkeletonBlock, SkeletonBubbles, SkeletonCircle, SkeletonLine, SkeletonRows, screenRows } from "./components/ui.tsx";
import { t } from "./i18n/index.ts";
import { useLangKey } from "./i18n/react.ts";
import { errorText } from "./labels.ts";
import { Chat } from "./screens/Chat.tsx";
import { Home, HomeLoading } from "./screens/Home.tsx";
import { Login } from "./screens/Login.tsx";
import { NewSession } from "./screens/NewSession.tsx";
import { OfflineChat, OfflineHome } from "./screens/Offline.tsx";
import { Settings } from "./screens/Settings.tsx";
import { Verify } from "./screens/Verify.tsx";
import { reloadApp, takeWindow, useApp, type Route } from "./state.ts";

const TOAST_MS = 4000;
// A toast with a button stays long enough to reach for it.
const ACTION_TOAST_MS = 7000;

function Toast() {
  const toast = useApp((s) => s.toast);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (!toast) return;
    setHidden(false);
    const t = setTimeout(() => setHidden(true), toast.action ? ACTION_TOAST_MS : TOAST_MS);
    return () => clearTimeout(t);
  }, [toast]);
  const shown = hidden ? undefined : toast;
  const action = shown?.action;
  // The region stays on the page, so a screen reader reads out each toast that appears in it.
  return (
    <div role="status" aria-live="polite">
      {shown && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(6rem+var(--sab))] z-50 flex justify-center px-safe-6">
          <div className="flex items-center rounded-xl bg-fg text-sm text-bg shadow-lg" data-toast>
            <span className="px-4 py-2.5">{errorText(shown.text)}</span>
            {action && (
              <button
                onClick={() => {
                  setHidden(true);
                  action.run();
                }}
                className="pointer-events-auto -my-0.5 mr-1 min-h-11 shrink-0 border-l border-bg/25 px-4 font-semibold"
                data-toast-action
              >
                {action.label}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const routeKey = (r: Route): string => (r.name === "chat" ? `chat/${r.sessionId}` : r.name === "settings" ? `settings/${r.page ?? ""}/${r.part ?? ""}` : r.name);

// A new language or locale draws every screen again from the start; a screen that cannot be drawn leaves the rest of the
// app to go to.
export function App() {
  const shown = useApp((s) => routeKey(s.route));
  return (
    <AppBoundary resetKey={shown}>
      <Screens key={useLangKey()} />
    </AppBoundary>
  );
}

// A new build to load, across the top of every screen and layer, which move down by its height.
function BuildBand() {
  useEffect(() => {
    document.documentElement.setAttribute("data-band", "");
    return () => document.documentElement.removeAttribute("data-band");
  }, []);
  return (
    <button
      onClick={reloadApp}
      className="fixed inset-x-0 top-0 z-[60] flex flex-col bg-accent pt-[env(safe-area-inset-top,0px)] text-white"
      data-new-build
    >
      <span className="flex h-9 w-full items-center justify-center gap-2 px-safe-4 text-[13px]">
        <span className="truncate">{t("새 버전이 설치되었습니다")}</span>
        <span className="shrink-0 font-semibold">{t("새로고침")}</span>
      </span>
    </button>
  );
}

const SCREEN_HEAD = "flex items-center gap-1 px-safe-2 py-2 short:py-0.5";
// A turn of the conversation outline: a bubble and an answer of three or four lines, with their times.
const TURN_PX = 200;
const SETTING_ROW_PX = 48;

function HeadButton() {
  return (
    <span className="-m-1 p-3">
      <SkeletonBlock className="size-5 rounded-md" />
    </span>
  );
}

// A conversation in outline until the app knows the login: its header, the last turns down at the input as the chat
// opens at its end, and the input with its chips, on two lines below the sm width as the composer mostly has them.
function ChatLoading() {
  return (
    <Skeleton className="flex h-dvh flex-col">
      <header className="screen-header pt-safe border-b border-line bg-bg">
        <div className={SCREEN_HEAD}>
          <HeadButton />
          <span className="min-w-0 flex-1 short:flex short:items-baseline short:gap-2">
            <SkeletonLine className="text-[15px] short:w-1/2" width="55%" />
            <SkeletonLine className="text-xs short:w-1/3" width="40%" />
          </span>
          <HeadButton />
        </div>
      </header>
      <main className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-safe-0">
        <div className="mx-auto w-full max-w-3xl px-4 py-4 short:pt-3">
          <SkeletonBubbles count={screenRows(TURN_PX)} />
        </div>
      </main>
      <div className="pb-safe border-t border-line bg-bg px-safe-3 pt-2 short:pt-1">
        <div className="mx-auto max-w-3xl rounded-2xl border border-line bg-surface px-3 pt-2.5 pb-1.5 short:pt-1.5 short:pb-1">
          <SkeletonLine className="text-[16px] leading-relaxed short:leading-snug" width="40%" />
          <div className="mt-1 flex items-center justify-between sm:hidden">
            <SkeletonBlock className="h-8 w-24 rounded-lg" />
            <SkeletonBlock className="h-8 w-20 rounded-lg" />
          </div>
          <div className="mt-1 flex items-center gap-1 short:mt-0.5">
            <SkeletonBlock className="size-8 rounded-lg" />
            <SkeletonBlock className="h-8 w-24 rounded-lg" />
            <span className="flex-1" />
            <SkeletonCircle className="size-8" />
          </div>
        </div>
      </div>
    </Skeleton>
  );
}

// Settings or a new session in outline: a header with its title, then rows.
function PageLoading() {
  return (
    <Skeleton className="flex h-dvh flex-col">
      <header className="screen-header pt-safe border-b border-line bg-bg">
        <div className={SCREEN_HEAD}>
          <HeadButton />
          <span className="flex-1">
            <SkeletonLine width="35%" />
          </span>
        </div>
      </header>
      <main className="min-h-0 flex-1 overflow-hidden px-safe-0">
        <div className="mx-auto max-w-md px-4 py-5">
          <SkeletonRows count={screenRows(SETTING_ROW_PX)} row="flex items-center gap-3 border-b border-line px-1 py-3" meta={null} trail={<SkeletonBlock className="size-4 shrink-0 rounded" />} />
        </div>
      </main>
    </Skeleton>
  );
}

function Screens() {
  const me = useApp((s) => s.me);
  const offline = useApp((s) => s.offline);
  const route = useApp((s) => s.route);
  const conn = useApp((s) => s.conn);
  const newBuild = useApp((s) => s.newBuild);
  const shown = useApp((s) => s.route.name === "chat" && s.chat?.sessionId === s.route.sessionId && s.chat.loaded);

  if (!me) {
    if (offline) {
      return (
        <>
          {route.name === "chat" ? <OfflineChat key={route.sessionId} sessionId={route.sessionId} /> : <OfflineHome reason={offline} />}
          <Toast />
        </>
      );
    }
    return route.name === "home" ? <HomeLoading /> : route.name === "chat" ? <ChatLoading /> : <PageLoading />;
  }
  if (!me.loggedIn) return <Login />;
  if (me.passkey === "due") return <Verify />;

  // A chat the page has not got while the connection is down shows from the phone's copy until it comes.
  return (
    <>
      {route.name === "chat" ? (
        shown || conn !== "offline" ? (
          <Chat key={route.sessionId} sessionId={route.sessionId} />
        ) : (
          <OfflineChat key={route.sessionId} sessionId={route.sessionId} />
        )
      ) : route.name === "new" ? (
        <NewSession />
      ) : route.name === "settings" ? (
        <Settings key={`${route.page ?? ""}/${route.part ?? ""}`} page={route.page} part={route.part} />
      ) : (
        <Home />
      )}
      {conn === "offline" && (
        <div className="pt-safe fixed inset-x-0 top-0 z-30 bg-warn/90 px-safe-4 py-1.5 text-center text-xs text-white">{t("연결이 끊겼습니다. 다시 연결하는 중…")}</div>
      )}
      {conn !== "offline" && newBuild && <BuildBand />}
      {conn === "conflict" && (
        <Notice title={t("다른 창에서 사용 중입니다")} body={t("이 창에서 계속하면 다른 창의 연결은 끊깁니다.")} action={t("이 창에서 계속")} onAction={takeWindow} />
      )}
      {conn === "taken" && <Notice title={t("다른 창에서 사용을 시작했습니다")} body={t("이 창의 연결은 끊겼습니다.")} action={t("이 창에서 다시 사용")} onAction={takeWindow} />}
      <Toast />
    </>
  );
}
