import { useEffect, useRef, useState } from "react";
import type { SentRef } from "../../../../broker/src/protocol.ts";
import { ApiError, request } from "../../api.ts";

// The page to view: by its path, or a file Claude sent by its call. `within`: the file Claude sent that a link to the
// page was followed from, whose folder it may also read in.
export type ViewDoc = ({ path: string } | { sent: SentRef }) & { within?: SentRef; external?: boolean };

export type FrameMessage = { ccrc: "link"; path?: unknown; hash?: unknown; web?: unknown } | { ccrc: "blocked"; n?: unknown; hosts?: unknown };

const RENEW_MS = 4 * 60_000;
export const SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

// The page's view URL, which needs no cookie. Kept alive while the viewer shows it and renewed when the app comes back;
// one that ran out is replaced, which loads the page again. error: the broker's code, or "offline".
export function useViewUrl(sessionId: string, doc: ViewDoc | undefined): { url?: string; error?: string } {
  const [state, setState] = useState<{ url?: string; error?: string }>({});
  const body = doc ? JSON.stringify(doc) : "";
  useEffect(() => {
    setState({});
    if (!body) return;
    let live = true;
    let key: string | undefined;
    let timer: number | undefined;
    const route = `/api/sessions/${encodeURIComponent(sessionId)}/file/view`;
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(renew, RENEW_MS);
    };
    const mint = () =>
      request<{ url: string; key: string }>("POST", route, JSON.parse(body)).then(
        (r) => {
          if (!live) return;
          key = r.key;
          setState({ url: r.url });
          later();
        },
        (e: unknown) => {
          if (live) setState({ error: e instanceof ApiError ? (typeof e.body.error === "string" ? e.body.error : "failed") : "offline" });
        },
      );
    const renew = () => {
      window.clearTimeout(timer);
      if (!live || !key) return;
      request("POST", route, { renew: key }).then(later, (e: unknown) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) void mint();
        else later();
      });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") renew();
    };
    void mint();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sessionId, body]);
  return state;
}

// An HTML page in a sandboxed frame of its own origin ("null"): a new frame for each URL, so the app's history never
// gains the frame's steps. Only its own messages are taken. A touch inside the frame never reaches the app, so a strip
// along the left edge keeps the swipe back.
export function HtmlFrame({ url, title, onMessage }: { url: string; title: string; onMessage: (m: FrameMessage) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const handler = useRef(onMessage);
  handler.current = onMessage;
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const m = e.data as Partial<FrameMessage> | null;
      if (m && typeof m === "object" && (m.ccrc === "link" || m.ccrc === "blocked")) handler.current(m as FrameMessage);
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, []);
  return (
    <div className="pb-safe relative flex min-h-0 flex-1 flex-col bg-white" data-html-view>
      <iframe
        key={url}
        ref={frame}
        src={url}
        title={title}
        sandbox={SANDBOX}
        referrerPolicy="no-referrer"
        className="min-h-0 w-full flex-1 border-0 bg-white [color-scheme:light]"
      />
      <div className="absolute inset-y-0 left-0 w-4" aria-hidden data-edge />
    </div>
  );
}
