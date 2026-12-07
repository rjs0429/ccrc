import { useEffect, useState, type RefObject } from "react";
import type { DisplayItem } from "../../../broker/src/protocol.ts";
import { t } from "../i18n/index.ts";

// A drag that starts on the bar does not scroll the list, so a list shorter than ROOM_PX pins nothing, nor one shorter
// than TYPING_ROOM_PX while a field has focus, as with a phone's keyboard up.
const ROOM_PX = 160;
const TYPING_ROOM_PX = 320;

// The user's message the first item in view follows, when it lies wholly above the list's top: the message a reply in
// view answers. A turn a scheduled task or a /loop started answers none. The list holds one row per item, in order.
function answered(list: HTMLElement, content: HTMLElement, items: DisplayItem[]): string | undefined {
  const top = list.getBoundingClientRect().top;
  const rows = content.querySelectorAll<HTMLElement>(":scope > [data-item]");
  let lo = 0;
  let hi = rows.length - 1;
  let first = rows.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].getBoundingClientRect().bottom > top) {
      first = mid;
      hi = mid - 1;
    } else lo = mid + 1;
  }
  const at = first < rows.length ? items.findIndex((i) => i.id === rows[first].dataset.item) : items.length;
  if (at < 0 || items[at]?.kind === "user") return undefined;
  for (let i = at - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === "user") return item.text.trim() ? item.id : undefined;
    if (item.kind === "note" && (item.code === "scheduled" || item.code === "loop")) return undefined;
  }
  return undefined;
}

// Holds the message a reply in view answers above the conversation while the message itself is scrolled out of view,
// as VS Code's claudeCode.pinPrompt does. It sits outside the list and only reads the list's layout, in an animation
// frame after a scroll or a resize; a tap inside the safe area shows the message.
export function PinnedPrompt({
  bar,
  list,
  content,
  items,
  onOpen,
}: {
  bar: RefObject<HTMLDivElement | null>;
  list: RefObject<HTMLElement | null>;
  content: RefObject<HTMLElement | null>;
  items: DisplayItem[];
  onOpen: (id: string) => void;
}) {
  const [id, setId] = useState<string>();
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    let frame = 0;
    const look = () => {
      frame = 0;
      const room = document.activeElement?.matches("textarea, input") ? TYPING_ROOM_PX : ROOM_PX;
      setId(content.current && el.clientHeight >= room ? answered(el, content.current, items) : undefined);
    };
    const soon = () => {
      frame ||= requestAnimationFrame(look);
    };
    el.addEventListener("scroll", soon, { passive: true });
    const resized = new ResizeObserver(soon);
    resized.observe(el);
    if (content.current) resized.observe(content.current);
    soon();
    return () => {
      el.removeEventListener("scroll", soon);
      resized.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [items]);
  const item = id ? items.find((i) => i.id === id) : undefined;
  if (item?.kind !== "user") return null;
  return (
    <div className="relative z-10 h-0">
      <div ref={bar} className="absolute inset-x-0 top-0 border-b border-line bg-bg px-safe-0 shadow-sm">
        <button
          onClick={() => onOpen(item.id)}
          aria-label={t("내 메시지 보기: {text}", { text: item.text })}
          className="block w-full px-4 py-1.5"
          data-pinned-prompt={item.id}
        >
          <span className="mx-auto flex max-w-3xl justify-end">
            <span className="max-w-[88%] truncate rounded-2xl rounded-br-md bg-surface-2 px-3.5 py-1 text-[15px] leading-relaxed">{item.text}</span>
          </span>
        </button>
      </div>
    </div>
  );
}
