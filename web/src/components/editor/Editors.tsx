import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../i18n/index.ts";
import { Button, Spinner } from "../ui.tsx";
import { CHANGE_MS, indentOf, takesFocus, type EditorHandle, type EditorProps, type Move } from "./handle.ts";
import { NO_AUTOFILL } from "../../fields.ts";

// CodeMirror, whose code comes the first time an editor shows. The text is the editor's own once it is made; the page
// reads it through the handle.
export function CodeEditor(p: EditorProps) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(p);
  latest.current = p;
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [round, setRound] = useState(0);
  const made = useRef<EditorHandle>(undefined);

  useEffect(() => {
    let live = true;
    let ed: (EditorHandle & { destroy(): void }) | undefined;
    setState("loading");
    import("./cm.ts").then(
      ({ codeEditor }) => {
        if (!live || !box.current) return;
        const q = latest.current;
        ed = codeEditor(box.current, {
          text: q.text,
          name: q.name,
          label: q.label,
          onChange: () => latest.current.onChange(),
          onHistory: (u, r) => latest.current.onHistory?.(u, r),
          onSave: () => latest.current.onSave(),
        });
        made.current = ed;
        setState("ready");
        latest.current.handle?.(ed, true);
      },
      () => live && setState("failed"),
    );
    return () => {
      live = false;
      made.current = undefined;
      if (!ed) return;
      latest.current.handle?.(ed, false);
      ed.destroy();
    };
  }, [round]);
  // Once shown: a hidden editor takes no focus.
  useEffect(() => {
    if (state === "ready" && takesFocus()) made.current?.focus();
  }, [state]);

  return (
    <>
      {state === "loading" && (
        <div className="flex flex-1 items-center justify-center py-10 text-muted" data-editor-loading>
          <Spinner className="size-6" />
        </div>
      )}
      {state === "failed" && (
        <div className="m-4 rounded-xl bg-surface-2 px-3 py-3 text-sm" data-editor-failed>
          <div className="text-danger">{t("편집기를 불러오지 못했습니다. 네트워크를 확인하고 다시 시도하세요.")}</div>
          <Button className="mt-2" onClick={() => setRound((n) => n + 1)}>
            {t("다시 시도")}
          </Button>
        </div>
      )}
      <div ref={box} hidden={state !== "ready"} className="flex flex-1 flex-col" data-editor="code" />
    </>
  );
}

const put = (el: HTMLTextAreaElement, s: string) => {
  el.focus();
  if (document.execCommand("insertText", false, s)) return;
  el.setRangeText(s, el.selectionStart, el.selectionEnd, "end");
  el.dispatchEvent(new Event("input", { bubbles: true }));
};

const low = (c: number) => c >= 0xdc00 && c <= 0xdfff;

// The caret a key of the strip moves to, by characters and by the text's own lines.
function moved(v: string, from: number, to: number, dir: Move): number {
  if (dir === "left") return from !== to ? from : Math.max(0, from - (low(v.charCodeAt(from - 1)) ? 2 : 1));
  if (dir === "right") return from !== to ? to : Math.min(v.length, to + (low(v.charCodeAt(to + 1)) ? 2 : 1));
  const start = v.lastIndexOf("\n", from - 1) + 1;
  const col = from - start;
  if (dir === "up") {
    if (start === 0) return 0;
    const prev = v.lastIndexOf("\n", start - 2) + 1;
    return prev + Math.min(col, start - 1 - prev);
  }
  const next = v.indexOf("\n", from);
  if (next < 0) return v.length;
  const end = v.indexOf("\n", next + 1);
  return next + 1 + Math.min(col, (end < 0 ? v.length : end) - next - 1);
}

// The plain text box: no colours and no lines of its own, the phone's own text input whole. It grows with its text, so
// the tab's scroll box scrolls it as it does CodeMirror.
export function PlainEditor(p: EditorProps) {
  const area = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(p);
  latest.current = p;
  const timer = useRef<number>(undefined);

  const grow = (fresh: boolean) => {
    const el = area.current;
    if (!el) return;
    const scroller = el.closest("[data-tool-scroll]");
    const top = scroller?.scrollTop ?? 0;
    if (fresh) el.style.minHeight = "";
    if (el.scrollHeight > el.clientHeight) el.style.minHeight = `${el.scrollHeight}px`;
    if (scroller) scroller.scrollTop = top;
  };

  useLayoutEffect(() => {
    const el = area.current!;
    el.value = latest.current.text;
    grow(true);
    const unit = indentOf(el.value);
    const h: EditorHandle = {
      text: () => el.value,
      reset: (text) => {
        el.value = text;
        grow(true);
      },
      insert: (s) => put(el, s),
      indent: () => put(el, unit),
      move: (dir) => {
        const at = moved(el.value, el.selectionStart, el.selectionEnd, dir);
        el.setSelectionRange(at, at);
      },
      undo: () => void document.execCommand("undo"),
      redo: () => void document.execCommand("redo"),
      focus: () => el.focus(),
    };
    latest.current.handle?.(h, true);
    if (takesFocus()) el.focus();
    return () => {
      window.clearTimeout(timer.current);
      latest.current.handle?.(h, false);
    };
  }, []);

  return (
    <textarea
      {...NO_AUTOFILL}
      ref={area}
      onInput={() => {
        grow(false);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => latest.current.onChange(), CHANGE_MS);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
          e.preventDefault();
          latest.current.onSave();
        } else if (e.key === "Escape") e.preventDefault();
        else if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          put(e.currentTarget, indentOf(e.currentTarget.value));
        }
      }}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      aria-label={p.label}
      className="block w-full flex-1 resize-none overflow-hidden bg-transparent py-2 pr-3 pl-5 font-mono text-[13px] leading-[1.55] outline-none"
      data-editor="plain"
    />
  );
}
