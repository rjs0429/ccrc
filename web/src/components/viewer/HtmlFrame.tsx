import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { VIEW_SANDBOX, type SentRef } from "../../../../broker/src/protocol.ts";
import { ApiError, request } from "../../api.ts";
import { t } from "../../i18n/index.ts";
import { Skeleton, SkeletonDoc, Spinner } from "../ui.tsx";

// The page to view: by its path, or a file Claude sent by its call. `within`: the file Claude sent that a link to the
// page was followed from, whose folder it may also read in.
export type ViewDoc = ({ path: string } | { sent: SentRef }) & { within?: SentRef; external?: boolean };

export type FrameMessage =
  | { ccrc: "link"; path?: unknown; hash?: unknown; web?: unknown }
  | { ccrc: "blocked"; n?: unknown; hosts?: unknown; out?: unknown }
  | { ccrc: "page"; path?: unknown }
  | { ccrc: "scroll"; y?: unknown }
  | { ccrc: "error"; code?: unknown };

const KINDS = new Set(["link", "blocked", "page", "scroll", "error"]);
const RENEW_MS = 4 * 60_000;
const RETRY_MS = 15_000;

// The page's view URL, which needs no cookie. Kept alive while the viewer shows it, renewed when the app comes back and
// given up when the viewer leaves it; one that ran out is replaced, which loads the page again, and one the laptop could
// not be reached for is asked for again. error: the broker's code, or "offline". again: a new URL for the same page.
// api: where the place's file routes are (/api/sessions/<id>, or /api/home).
export function useViewUrl(api: string, doc: ViewDoc | undefined): { url?: string; error?: string; again: () => void } {
  const [state, setState] = useState<{ url?: string; error?: string }>({});
  const again = useRef<() => void>(() => {});
  const body = doc ? JSON.stringify(doc) : "";
  useEffect(() => {
    setState({});
    again.current = () => {};
    if (!body) return;
    let live = true;
    let key: string | undefined;
    let timer: number | undefined;
    let offline = false;
    const route = `${api}/file/view`;
    const later = (fn: () => void, ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(fn, ms);
    };
    const revoke = (k: string) => void request("POST", route, { revoke: k }).catch(() => {});
    const mint = () => {
      window.clearTimeout(timer);
      offline = false;
      request<{ url: string; key: string }>("POST", route, JSON.parse(body)).then(
        (r) => {
          if (!live) return revoke(r.key);
          key = r.key;
          setState({ url: r.url });
          later(renew, RENEW_MS);
        },
        (e: unknown) => {
          if (!live) return;
          offline = !(e instanceof ApiError);
          setState({ error: e instanceof ApiError ? (typeof e.body.error === "string" ? e.body.error : "failed") : "offline" });
          if (offline) later(mint, RETRY_MS);
        },
      );
    };
    const renew = () => {
      window.clearTimeout(timer);
      if (!live || !key) return;
      request("POST", route, { renew: key }).then(
        () => later(renew, RENEW_MS),
        (e: unknown) => {
          if (!live) return;
          if (e instanceof ApiError && e.status === 404) {
            key = undefined;
            mint();
          } else later(renew, RENEW_MS);
        },
      );
    };
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (key) renew();
      else if (offline) mint();
    };
    again.current = () => {
      if (!live) return;
      if (key) revoke(key);
      key = undefined;
      mint();
    };
    mint();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      if (key) revoke(key);
    };
  }, [api, body]);
  return { ...state, again: () => again.current() };
}

// A page in outline, in the same place from the file's first read through the frame's loading.
export function PageOutline({ className = "" }: { className?: string }) {
  return (
    <Skeleton label={t("파일을 불러오는 중…")} className={`pb-safe overflow-hidden px-safe-0 ${className}`}>
      <div className="mx-auto max-w-3xl px-4 py-3">
        <SkeletonDoc />
      </div>
    </Skeleton>
  );
}

// A page that has said it came shows by then even while its pictures load; before its load it may still be waiting for a
// stylesheet with its frame blank.
const SHOW_BY_MS = 1000;

// An HTML page in a sandboxed frame of its own origin ("null"), shown once it has loaded, in outline till then or under
// a spinner when it loads `again`; only its own messages are taken. A touch inside the frame never reaches the app, so
// a strip along the left edge keeps the swipe back. Give each URL a frame of its own (key).
// notes: lines on the page above it. Those there when the page shows or the window's size changes keep their room; what
// comes later is drawn over the page's top, so a page once shown moves only with the window.
// at: where the page was scrolled when it was left, told to it once it says it came.
export function HtmlFrame({ url, title, again, notes, at, onMessage }: { url: string; title: string; again?: boolean; notes?: ReactNode; at?: number; onMessage: (m: FrameMessage) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const handler = useRef(onMessage);
  handler.current = onMessage;
  const goal = useRef(at);
  const [shown, setShown] = useState(false);
  const [ready, setReady] = useState(false);
  // The frame is drawn under its cover for two frames first: one in another process may not have painted while hidden.
  const show = () => {
    setShown(true);
    requestAnimationFrame(() => requestAnimationFrame(() => setReady(true)));
  };
  const noted = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<number>();
  useLayoutEffect(() => {
    if (ready && room === undefined) setRoom(noted.current?.getBoundingClientRect().height ?? 0);
  }, [ready, room]);
  useEffect(() => {
    const measure = () => flushSync(() => setRoom(undefined));
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  useEffect(() => {
    let timer: number | undefined;
    const on = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const m = e.data as Partial<FrameMessage> | null;
      if (!m || typeof m !== "object" || !KINDS.has(String(m.ccrc))) return;
      if (m.ccrc === "error") show();
      else if (m.ccrc === "page") {
        timer ??= window.setTimeout(show, SHOW_BY_MS);
        if (goal.current) frame.current.contentWindow?.postMessage({ ccrc: "at", y: goal.current }, "*");
        goal.current = undefined;
      }
      handler.current(m as FrameMessage);
    };
    window.addEventListener("message", on);
    return () => {
      window.removeEventListener("message", on);
      window.clearTimeout(timer);
    };
  }, []);
  return (
    <div className={`pb-safe relative flex min-h-0 flex-1 flex-col ${ready ? "bg-white" : ""}`} data-html-view>
      <div className="relative shrink-0" style={room === undefined ? undefined : { height: room }}>
        <div ref={noted} className={room === undefined ? "" : "absolute inset-x-0 top-0 z-10"} data-page-notes>
          {notes}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-safe-0">
        <iframe
          ref={frame}
          src={url}
          title={title}
          sandbox={VIEW_SANDBOX}
          referrerPolicy="no-referrer"
          onLoad={show}
          className={`min-h-0 w-full flex-1 border-0 bg-white [color-scheme:light] ${shown ? "" : "opacity-0"}`}
        />
      </div>
      {!ready &&
        (again ? (
          <div className="absolute inset-0 flex justify-center bg-bg py-10 text-muted" aria-busy="true" data-page-loading>
            <Spinner className="size-6" />
          </div>
        ) : (
          <div className="absolute inset-0 flex flex-col bg-bg" data-page-loading>
            <PageOutline className="min-h-0 flex-1" />
          </div>
        ))}
      <div className="absolute inset-y-0 left-0 w-4" aria-hidden data-edge />
    </div>
  );
}
