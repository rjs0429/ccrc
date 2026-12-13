import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { UserAttachment } from "../../../broker/src/protocol.ts";
import { t } from "../i18n/index.ts";
import { sizeText } from "../labels.ts";
import { useLayer, useLayerState } from "../nav.ts";
import { onBound, sentImages } from "../sentPreviews.ts";
import { useApp } from "../state.ts";
import { SERVED_IMAGES, messageImageUrl } from "./composer/attachments.ts";
import { OfflineView } from "./offlineView.ts";
import { Icon, Spinner } from "./ui.tsx";
import { Zoomable } from "./Zoomable.tsx";

// Larger images wait for a tap before they are fetched.
export const BIG_IMAGE_BYTES = 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A message sent while Claude works reaches the transcript only when it is delivered, which can take
// minutes, so a thumbnail in view keeps retrying at the last interval.
const RETRY_MS = [2000, 5000, 15_000, 30_000, 60_000];
// Thumbnails load while within this distance of the visible part of the conversation and are let go beyond it.
const NEAR_MARGIN = "600px 0px";

// Images opened in the large view; their thumbnails show from then on, from the browser's cache.
const opened = new Set<string>();
export const openedLarge = (src: string): boolean => opened.has(src);

// local: the preview of an image sent from here, which may have been let go; the broker's copy stands in then.
// localThumb: the preview's small copy, which its thumbnail draws.
export interface Shown {
  local?: string;
  localThumb?: string;
  remote?: string;
  size: number;
}

const observers = new WeakMap<Element, IntersectionObserver>();
const callbacks = new WeakMap<Element, (near: boolean) => void>();

// One observer per scrolling list watches every thumbnail in it.
function observe(el: Element, cb: (near: boolean) => void): () => void {
  const root = el.closest("[data-scroll-root]");
  const key = root ?? document.documentElement;
  let o = observers.get(key);
  if (!o) {
    o = new IntersectionObserver((entries) => entries.forEach((e) => callbacks.get(e.target)?.(e.isIntersecting)), { root, rootMargin: NEAR_MARGIN });
    observers.set(key, o);
  }
  callbacks.set(el, cb);
  o.observe(el);
  return () => {
    o.unobserve(el);
    callbacks.delete(el);
  };
}

export function useNear(ref: React.RefObject<Element | null>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => (ref.current ? observe(ref.current, setNear) : undefined), []);
  return near;
}

function Thumb({ shown, index, onOpen }: { shown: Shown; index: number; onOpen: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const near = useNear(ref);
  const [failed, setFailed] = useState(0);
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [gone, setGone] = useState(false);
  const local = !gone && (shown.localThumb ?? shown.local);
  const src = local || shown.remote;
  const big = !local && shown.size > BIG_IMAGE_BYTES && !(src && opened.has(src));

  useEffect(() => {
    if (!failed) return;
    const t = setTimeout(() => setRetry(failed), RETRY_MS[Math.min(failed, RETRY_MS.length) - 1]);
    return () => clearTimeout(t);
  }, [failed]);

  const load = Boolean(near && src && !big && failed <= retry);
  useEffect(() => {
    if (!load) setLoaded(false);
  }, [load]);
  return (
    <button
      ref={ref}
      onClick={onOpen}
      aria-label={`${t("첨부 이미지 {n}", { n: index + 1 })}${shown.size ? ` · ${sizeText(shown.size)}` : ""}`}
      className="relative flex size-18 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-line bg-surface-2 text-muted"
      data-thumb={big ? "big" : load ? (loaded ? "loaded" : "loading") : "idle"}
    >
      {load ? (
        <img
          key={retry}
          src={src}
          alt=""
          decoding="async"
          className="size-full object-cover"
          onLoad={() => setLoaded(true)}
          onError={() => (local ? setGone(true) : setFailed(retry + 1))}
        />
      ) : big ? (
        <span className="flex flex-col items-center gap-0.5 text-[11px] leading-tight">
          <Icon.image className="size-5" />
          {sizeText(shown.size)}
        </span>
      ) : (
        <Icon.image className="size-5 opacity-60" />
      )}
    </button>
  );
}

function DocumentChip({ a }: { a: UserAttachment }) {
  const name = a.name || (a.mediaType === "application/pdf" ? t("PDF 문서") : t("문서"));
  return (
    <div className="flex max-w-full min-w-0 items-center gap-1.5 rounded-xl border border-line bg-surface-2 px-2.5 py-1.5 text-xs" data-doc>
      <Icon.file className="size-4 shrink-0 text-muted" />
      <span className="min-w-0 truncate">{name}</span>
      {a.size > 0 && <span className="shrink-0 text-muted">{sizeText(a.size)}</span>}
    </div>
  );
}

// One picture of the large view. A large one beside the picture shown waits until it is shown itself.
function Slide({ shown, current }: { shown: Shown; current: boolean }) {
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);
  const [gone, setGone] = useState(false);
  const local = !gone && shown.local;
  const src = local || shown.remote;
  const wait = !current && !local && shown.size > BIG_IMAGE_BYTES && !(src && opened.has(src));
  if (src && wait) {
    return (
      <span className="flex flex-col items-center gap-2 text-sm text-white/70">
        <Icon.image className="size-10 opacity-60" />
        {sizeText(shown.size)}
      </span>
    );
  }
  return (
    <>
      {src && state !== "failed" && (
        <img
          key={`${attempt}-${src}`}
          src={src}
          alt=""
          draggable={false}
          className={`max-h-full max-w-full object-contain [-webkit-touch-callout:default] ${state === "loaded" ? "" : "opacity-0"}`}
          onLoad={() => {
            setState("loaded");
            opened.add(src);
          }}
          onError={() => (local ? setGone(true) : setState("failed"))}
        />
      )}
      {src && state === "loading" && (
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-white/70">
          <Spinner className="size-6" />
          {shown.size > BIG_IMAGE_BYTES && sizeText(shown.size)}
        </span>
      )}
      {(!src || state === "failed") && (
        <div className="flex flex-col items-center gap-3 px-6 text-center text-sm text-white/80">
          <Icon.image className="size-10 opacity-60" />
          {src ? t("이미지를 불러오지 못했습니다.") : t("이 이미지는 미리 볼 수 없습니다.")}
          {src && (
            <button
              onClick={() => {
                setAttempt((n) => n + 1);
                setState("loading");
              }}
              className="rounded-xl bg-white/15 px-4 py-2 font-medium"
            >
              {t("다시 시도")}
            </button>
          )}
        </div>
      )}
    </>
  );
}

// The large view of pictures, a layer of the history: they zoom and turn on its stage, and a drag down closes it as the
// back does. label names the view (the message's attached images by default); onTurn hears of each picture it shows.
export function ImageViewer({ images, start, onClose, label, onTurn }: { images: Shown[]; start: number; onClose: () => void; label?: string; onTurn?: (index: number) => void }) {
  const [at, setAt] = useState(start);
  const backdrop = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLElement>(null);
  const arrows = useRef<HTMLDivElement>(null);
  const shown = images[at];
  const dismiss = useLayer(onClose);
  const go = (d: number) => setAt((n) => Math.min(images.length - 1, Math.max(0, n + d)));
  const turned = useRef(onTurn);
  turned.current = onTurn;
  useEffect(() => turned.current?.(at), [at]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col text-white" role="dialog" aria-label={label ?? t("첨부 이미지")}>
      <div ref={backdrop} className="absolute inset-0 -z-10 bg-black" aria-hidden />
      <header ref={header} className="screen-header pt-safe flex items-center gap-2 bg-black px-safe-2 py-2">
        <div className="min-w-0 flex-1 px-2 text-sm text-white/80">
          {images.length > 1 ? `${at + 1} / ${images.length}` : t("이미지")}
          {shown.size > 0 && ` · ${sizeText(shown.size)}`}
        </div>
        <button onClick={dismiss} aria-label={t("닫기")} className="rounded-lg p-2">
          <Icon.x />
        </button>
      </header>
      <div className="relative min-h-0 flex-1">
        <Zoomable
          className="absolute inset-0"
          pad="pb-safe px-safe-0"
          count={images.length}
          index={at}
          onIndex={setAt}
          onClose={dismiss}
          dim={[backdrop, header, arrows]}
          render={(i) => <Slide shown={images[i]} current={i === at} />}
        />
        <div ref={arrows} className="pointer-events-none absolute inset-0">
          {at > 0 && (
            <button onClick={() => go(-1)} aria-label={t("이전 이미지")} className="pointer-events-auto absolute top-1/2 left-1 -translate-y-1/2 rounded-full bg-white/15 p-2">
              <Icon.back />
            </button>
          )}
          {at < images.length - 1 && (
            <button onClick={() => go(1)} aria-label={t("다음 이미지")} className="pointer-events-auto absolute top-1/2 right-1 -translate-y-1/2 rounded-full bg-white/15 p-2">
              <Icon.chevronRight />
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// The images of a user message as thumbnails that open a large view, and its documents as chips. A waiting
// message is not in the transcript yet, so only the previews kept here show.
export function UserAttachments({ messageId, list, waiting }: { messageId: string; list: UserAttachment[]; waiting?: boolean }) {
  const sessionId = useApp((s) => s.chat?.sessionId);
  const offline = useContext(OfflineView);
  const sent = useSyncExternalStore(onBound, () => sentImages(messageId));
  const [opened, setOpened, turnTo] = useLayerState<string>(`photo.${messageId}`);
  const open = opened === null ? null : Number(opened);
  const servable = !waiting && !offline && Boolean(sessionId) && UUID.test(messageId);
  const entries = list.map((a, i) => ({ a, i }));
  const images: Shown[] = entries
    .filter((e) => e.a.kind === "image")
    .map(({ a, i }) => {
      const remote = servable && SERVED_IMAGES.has(a.mediaType) ? messageImageUrl(sessionId!, messageId, i) : undefined;
      return { local: sent?.[i]?.url, localThumb: sent?.[i]?.thumb, remote, size: a.size };
    });
  const docs = list.filter((a) => a.kind === "document");
  return (
    <div className={`flex flex-col items-end gap-1.5 ${waiting ? "" : "max-w-[88%]"}`} data-attachments>
      {images.length > 0 && (
        <div className="flex flex-wrap justify-end gap-1.5">
          {images.map((shown, n) => (
            <Thumb key={n} shown={shown} index={n} onOpen={() => setOpened(String(n))} />
          ))}
        </div>
      )}
      {docs.map((a, n) => (
        <DocumentChip key={n} a={a} />
      ))}
      {open !== null && images[open] && <ImageViewer images={images} start={open} onClose={() => setOpened(null)} onTurn={(i) => turnTo(String(i))} />}
    </div>
  );
}
