import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { fieldProblem, type FieldProblem } from "../../../broker/src/elicit.ts";
import type { Answer, DialogInfo, ElicitField, ElicitInfo, ElicitValue, OutsideWait, PendingRequest } from "../../../broker/src/protocol.ts";
import { k, t, tc } from "../i18n/index.ts";
import { allowAlwaysLabel, creditsText, dialogLabel, modelLabel, outsideWaitText, peerHoldText, refusalText } from "../labels.ts";
import { getState, holdReload, onSessions, useApp } from "../state.ts";
import { innerHost, shownName } from "../temp.ts";
import { hasUnseen, shownText, shownUrl } from "../unseen.ts";
import { Switch } from "../screens/settings/common.tsx";
import { openTool, useToolTabs } from "./frame/toolTabs.ts";
import { LineMarks, Markdown } from "./Markdown.tsx";
import { CardInputs, NO_CHOICE, answerOf, pickOption, typeAnswer, typedCounts, type Choice } from "./cardInput.ts";
import { lineSpan, planFeedback, planQuote, type PlanComment } from "./planComments.ts";
import { pickTerminal } from "./terminal/pick.ts";
import { ToolInput } from "./ToolInput.tsx";
import { Chip, WholeInput, shownNode, str } from "./tools/parts.tsx";
import { Preview } from "./tools/Question.tsx";
import { Button, Icon } from "./ui.tsx";
import { AnswerHold, type Edges } from "./answerHold.ts";
import { NO_AUTOFILL } from "../fields.ts";

type Reply = (answer: Answer) => void;

// held: the cards' answers are held now, as last drawn.
const Held = createContext<{ held: boolean }>({ held: false });

const inputs = new CardInputs();
let sweepTimer: number | undefined;

// The chat on screen says which of its requests wait; of another session the list knows whether any does.
function waits(sessionId: string, requestId: string): boolean | undefined {
  const { chat, sessions } = getState();
  if (chat?.sessionId === sessionId && chat.loaded) return chat.pending.some((p) => p.id === requestId);
  return sessions && Boolean(sessions.find((s) => s.id === sessionId)?.pendingCount);
}

function sweepInputs(): void {
  clearTimeout(sweepTimer);
  const next = inputs.sweep(waits, Date.now());
  if (next !== undefined) sweepTimer = window.setTimeout(sweepInputs, next);
}

onSessions(sweepInputs);
holdReload(() => {
  sweepInputs();
  return inputs.size > 0;
});

const Owner = createContext<{ sessionId?: string; requestId: string }>({ requestId: "" });

// A part of a card's state that a card drawn again for the same request starts from.
function useCardInput<T>(part: string, init: () => T): [T, (change: (now: T) => T) => void] {
  const { sessionId, requestId } = useContext(Owner);
  const [value, setValue] = useState<T>(() => (sessionId === undefined ? undefined : (inputs.get(sessionId, requestId, part) as T | undefined)) ?? init());
  const now = useRef(value);
  const update = (change: (now: T) => T) => {
    const next = change(now.current);
    now.current = next;
    if (sessionId !== undefined) inputs.set(sessionId, requestId, part, JSON.stringify(next) === JSON.stringify(init()) ? undefined : next);
    setValue(() => next);
  };
  return [value, update];
}

export interface PendingHold {
  holding: () => boolean;
  listen: (fn: (held: boolean) => void) => () => void;
}

// Measured in the visual viewport, which iOS moves over the page with no scroll of it.
const edgesIn = (list: HTMLElement | null): Edges => {
  const y = window.visualViewport?.offsetTop ?? 0;
  return new Map(
    [...(list?.querySelectorAll<HTMLElement>("[data-pending]") ?? [])].map((e) => {
      const r = e.getBoundingClientRect();
      return [e.dataset.pending ?? "", [r.top - y, r.bottom - y]] as const;
    }),
  );
};

// Holds the answers of the cards in a list as they come, go and move, and as the page shows again (answerHold.ts),
// looking where they stand after each render of its screen, as anything scrolls or the list resizes, and as the user
// types or taps in a card. scrolling: whether the user's own scroll moves the list now.
export function usePendingHold(list: RefObject<HTMLElement | null>, content: RefObject<HTMLElement | null>, scrolling: () => boolean): PendingHold {
  const own = useRef(scrolling);
  own.current = scrolling;
  const [hold] = useState(() => {
    const h = new AnswerHold();
    const fns = new Set<(held: boolean) => void>();
    let timer: number | undefined;
    const tell = (held: boolean) => fns.forEach((fn) => fn(held));
    const end = () => {
      const left = h.ends - performance.now();
      timer = left > 0 ? window.setTimeout(end, left) : undefined;
      if (timer === undefined) tell(false);
    };
    const start = (now: number) => {
      if (timer !== undefined) return;
      timer = window.setTimeout(end, h.ends - now);
      tell(true);
    };
    let editing: string | undefined;
    let editFrame = 0;
    let pressed: string | undefined;
    const see = (mine = false): boolean => {
      const now = performance.now();
      if (h.see(edgesIn(list.current), now, mine, pressed ?? editing)) start(now);
      return h.held(now);
    };
    const again = () => {
      see();
      const now = performance.now();
      if (h.again(now)) start(now);
    };
    // A scroll is looked at in the next frame, not in its event, as WebKit does not anchor what changes in a layout made
    // inside a scroll event; a press first looks at a scroll still waiting. mine: all of it was the user's own scroll.
    let frame = 0;
    let mine = true;
    const flush = () => {
      const m = mine;
      frame = 0;
      mine = true;
      see(m);
    };
    const scrolled = (own: boolean) => {
      mine &&= own;
      frame ||= requestAnimationFrame(flush);
    };
    const holding = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        flush();
      }
      return see();
    };
    // The user types or taps in a card: what moved before counts first, then that card is the one being edited until
    // the frame after next, which takes in the render of what they did and the resize it makes.
    const edit = (card: string) => {
      holding();
      editing = card;
      cancelAnimationFrame(editFrame);
      editFrame = requestAnimationFrame(() => {
        editFrame = requestAnimationFrame(() => {
          editFrame = 0;
          editing = undefined;
        });
      });
    };
    // The user presses a card's text field, whose corner a mouse may drag: what moved before counts first, then that card
    // is the one being edited until the press ends (card: none).
    const press = (card?: string) => {
      if (card === pressed) return;
      holding();
      pressed = card;
    };
    return {
      see,
      again,
      scrolled,
      edit,
      press,
      stop: () => {
        clearTimeout(timer);
        timer = undefined;
        tell(false);
        cancelAnimationFrame(frame);
        frame = 0;
        cancelAnimationFrame(editFrame);
        editFrame = 0;
        editing = undefined;
        pressed = undefined;
      },
      holding,
      listen: (fn: (held: boolean) => void) => {
        fns.add(fn);
        fn(timer !== undefined);
        return () => {
          fns.delete(fn);
        };
      },
    };
  });
  useLayoutEffect(() => {
    hold.see();
  });
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const scrolled = (e: Event) => hold.scrolled(e.target === el && own.current());
    const viewScrolled = () => hold.scrolled(false);
    const moved = () => hold.see();
    const cardOf = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLElement>("[data-pending]")?.dataset.pending : undefined);
    const edited = (e: Event) => {
      const card = cardOf(e);
      if (card !== undefined) hold.edit(card);
    };
    const pressed = (e: PointerEvent) => hold.press(e.button === 0 && e.target instanceof HTMLTextAreaElement ? cardOf(e) : undefined);
    const released = () => hold.press();
    const shown = () => {
      if (document.visibilityState === "visible") hold.again();
    };
    const resized = new ResizeObserver(moved);
    resized.observe(el);
    if (content.current) resized.observe(content.current);
    const vv = window.visualViewport;
    window.addEventListener("scroll", scrolled, { capture: true, passive: true });
    el.addEventListener("input", edited, true);
    el.addEventListener("click", edited, true);
    el.addEventListener("pointerdown", pressed, true);
    window.addEventListener("pointerup", released, true);
    window.addEventListener("pointercancel", released, true);
    vv?.addEventListener("resize", moved);
    vv?.addEventListener("scroll", viewScrolled);
    document.addEventListener("visibilitychange", shown);
    window.addEventListener("pageshow", shown);
    return () => {
      resized.disconnect();
      window.removeEventListener("scroll", scrolled, { capture: true });
      el.removeEventListener("input", edited, true);
      el.removeEventListener("click", edited, true);
      el.removeEventListener("pointerdown", pressed, true);
      window.removeEventListener("pointerup", released, true);
      window.removeEventListener("pointercancel", released, true);
      vv?.removeEventListener("resize", moved);
      vv?.removeEventListener("scroll", viewScrolled);
      document.removeEventListener("visibilitychange", shown);
      window.removeEventListener("pageshow", shown);
      hold.stop();
    };
  }, [hold, list, content]);
  return hold;
}

const COMMAND_TOOLS = new Set(["Bash", "PowerShell"]);

interface QuestionInput {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options?: { label: string; description?: string; preview?: unknown }[];
}

function Card({ title, sub, children, ...rest }: { title: string; sub?: string; children: React.ReactNode; "data-elicitation"?: string; "data-dialog"?: string; "data-outside-wait"?: string }) {
  return (
    <div className="rounded-2xl border border-accent/40 bg-surface p-3.5 shadow-sm" {...rest}>
      <div className="text-xs font-semibold tracking-wide text-accent">{title}</div>
      {sub && <div className="mt-0.5 text-[15px] font-medium">{shownText(sub)}</div>}
      <div className="mt-2.5 space-y-3">{children}</div>
    </div>
  );
}

// Warns that a request holds characters shownText names; a plan is drawn as Markdown, which does not name them.
function UnseenNote({ plan }: { plan?: boolean }) {
  return (
    <p className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm font-medium text-warn" data-unseen>
      {plan
        ? t("계획에 보이지 않거나 글 순서를 변경하는 문자가 있습니다. 표시된 내용이 실제와 다를 수 있습니다.")
        : t("보이지 않거나 글 순서를 변경하는 문자가 있습니다. ⟨U+202E⟩ 같은 표시를 확인하세요.")}
    </p>
  );
}

function DenyBox({ placeholder, label, held, onSend }: { placeholder: string; label: string; held?: boolean; onSend: (text: string) => void }) {
  const [text, setText] = useCardInput("deny", () => "");
  return (
    <div className="flex gap-2">
      <input
        {...NO_AUTOFILL}
        value={text}
        onChange={(e) => setText(() => e.target.value)}
        placeholder={placeholder}
        className="min-w-0 flex-1 rounded-xl border border-line bg-bg px-3 py-2.5 text-[16px] outline-none focus:border-accent"
      />
      <Button kind="danger" held={held} onClick={() => onSend(text)}>
        {label}
      </Button>
    </div>
  );
}

// A request that must not be approved by a stray tap puts deny first and offers allow without emphasis. A sandboxed
// command asking for a host on the user's own network, or one given by number, is such a request, and so is any with
// characters that reorder or hide text.
function PermissionCard({ request, reply, agent }: { request: PendingRequest; reply: Reply; agent?: string }) {
  const { held } = useContext(Held);
  const attached = useApp((s) => s.chat?.state?.state === "attached");
  const deny = <DenyBox placeholder={t("Claude에게 대신 할 일 (선택)")} label={t("거부")} held={held} onSend={(message) => reply({ kind: "permission", decision: "deny", message })} />;
  const host = request.toolName === "SandboxNetworkAccess" && typeof request.input.host === "string" ? request.input.host : undefined;
  const inner = host !== undefined && innerHost(host);
  const unseen = hasUnseen(request) || hasUnseen(agent);
  const cautious = request.defaultToNo || inner || unseen;
  const what = host !== undefined ? t("인터넷 접속") : `${request.toolName}${request.description ? ` · ${request.description}` : ""}`;
  const flag = request.input.dangerouslyDisableSandbox;
  const unsandboxed = COMMAND_TOOLS.has(request.toolName) && (flag === true || flag === "true");
  // Claude Code gives the flag's own name as the reason for such a command; the warning below says it in words.
  const reason = unsandboxed && request.decisionReason === "dangerouslyDisableSandbox" ? undefined : request.decisionReason;
  return (
    <Card title={t("권한 요청")} sub={`${agent ? `${agent} · ` : ""}${what}`}>
      {request.title && <div className="text-sm">{shownText(request.title)}</div>}
      {reason && <div className="text-xs text-muted">{shownText(reason)}</div>}
      {unsandboxed && (
        <p className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm font-medium text-warn" data-unsandboxed>
          {t("이 명령은 샌드박스 밖에서 실행됩니다.")}
        </p>
      )}
      {unseen && <UnseenNote />}
      {host !== undefined ? (
        <div className="space-y-2" data-net-host={host}>
          <div className="selectable rounded-xl bg-surface-2 px-3 py-2.5 font-mono text-[13px] break-all">{shownName(host)}</div>
          <p className="text-xs text-muted">{t("샌드박스 안의 명령이 이 호스트에 접속하려 합니다.")}</p>
          {inner && (
            <p className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm text-warn" data-net-inner>
              {t("내 네트워크의 기기이거나 숫자 주소입니다. 허용하면 명령이 노트북이 닿는 다른 기기에 접속할 수 있습니다.")}
            </p>
          )}
        </div>
      ) : (
        <div className="selectable">
          <WholeInput.Provider value={!request.commandClipped}>
            <ToolInput name={request.toolName} input={request.input} />
          </WholeInput.Provider>
        </div>
      )}
      {request.personOnly && <div className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm text-muted">{t("자동 모드가 차단한 동작입니다. 직접 정하세요.")}</div>}
      {request.localOnly ? (
        <div className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm text-muted">{t("이 요청은 VS Code에서만 응답할 수 있습니다.")}</div>
      ) : request.commandClipped ? (
        <div className="grid gap-2">
          <p className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm text-warn" data-command-clipped>
            {attached
              ? t("내용이 너무 길어 휴대폰에서 전체를 표시할 수 없습니다. 허용하려면 VS Code에서 답하세요.")
              : t("내용이 너무 길어 휴대폰에서 전체를 표시할 수 없습니다. 거부만 할 수 있습니다.")}
          </p>
          {deny}
        </div>
      ) : (
        <div className="grid gap-2">
          {cautious && deny}
          <Button kind={cautious ? undefined : "primary"} held={held} onClick={() => reply({ kind: "permission", decision: "allow" })}>
            {t("허용")}
          </Button>
          {request.allowAlways && (
            <Button held={held} onClick={() => reply({ kind: "permission", decision: "allow_always" })}>{shownText(allowAlwaysLabel(request.suggestions))}</Button>
          )}
          {!cautious && deny}
        </div>
      )}
    </Card>
  );
}

function QuestionCard({ request, reply }: { request: PendingRequest; reply: Reply }) {
  const { held } = useContext(Held);
  const questions = (Array.isArray(request.input.questions) ? request.input.questions : []) as QuestionInput[];
  const [choices, setChoices] = useCardInput<Record<number, Choice>>("question", () => ({}));
  const choiceOf = (n: number) => choices[n] ?? NO_CHOICE;
  const change = (n: number, to: (c: Choice) => Choice) =>
    setChoices(({ [n]: c = NO_CHOICE, ...rest }) => {
      const next = to(c);
      return next.picked.length || next.text ? { ...rest, [n]: next } : rest;
    });
  const answers = questions.map((q, n) => answerOf(choiceOf(n), q.multiSelect === true));
  const complete = answers.every(Boolean);
  return (
    <Card title={t("질문")}>
      {hasUnseen(request) && <UnseenNote />}
      {questions.map((q, n) => {
        const multi = q.multiSelect === true;
        const c = choiceOf(n);
        const typed = typedCounts(c, multi);
        return (
          <div key={q.question} className="space-y-1.5">
            {(q.header || multi) && (
              <div className="flex items-center gap-2">
                {q.header && <Chip>{q.header}</Chip>}
                {multi && <span className="text-xs text-muted">{t("여러 개 선택")}</span>}
              </div>
            )}
            <div className="text-[15px] font-medium">{shownNode(q.question)}</div>
            {(q.options ?? []).map((o) => {
              const on = c.picked.includes(o.label);
              return (
                <div key={o.label}>
                  <button
                    role={multi ? "checkbox" : "radio"}
                    aria-checked={on}
                    onClick={() => change(n, (c) => pickOption(c, o.label, multi))}
                    className={`block w-full rounded-xl border px-3 py-2 text-left ${on ? "border-accent bg-accent-soft" : "border-line"}`}
                  >
                    <span className="block text-[15px]">{shownNode(o.label)}</span>
                    {o.description && <span className="block text-xs text-muted">{shownNode(o.description)}</span>}
                  </button>
                  {str(o.preview) && (
                    <div className="px-3 pb-1.5">
                      <Preview text={str(o.preview)} />
                    </div>
                  )}
                </div>
              );
            })}
            <input
              {...NO_AUTOFILL}
              value={c.text}
              onChange={(e) => change(n, (c) => typeAnswer(c, e.target.value, multi))}
              onClick={() => change(n, (c) => typeAnswer(c, c.text, multi))}
              placeholder={t("직접 입력")}
              data-typed={typed}
              className={`w-full rounded-xl border px-3 py-2 text-[16px] outline-none focus:border-accent ${typed ? "border-accent bg-accent-soft" : `border-line bg-bg ${c.text ? "text-muted" : ""}`}`}
            />
          </div>
        );
      })}
      <Button
        kind="primary"
        disabled={!complete}
        held={held}
        className="w-full"
        onClick={() => reply({ kind: "question", answers: Object.fromEntries(questions.map((q, n) => [q.question, answers[n]])) })}
      >
        {t("답변 보내기")}
      </Button>
    </Card>
  );
}

function PlanCard({ request, reply }: { request: PendingRequest; reply: Reply }) {
  const { held } = useContext(Held);
  const plan = typeof request.input.plan === "string" ? request.input.plan : "";
  const lines = useMemo(() => plan.split("\n"), [plan]);
  const [comments, setComments] = useCardInput<PlanComment[]>("comments", () => []);
  const [editing, setEditing] = useCardInput<{ line: number; end: number; draft: string } | undefined>("comment", () => undefined);
  const picked = useMemo(() => editing && { line: editing.line, end: editing.end }, [editing?.line, editing?.end]);
  const draft = editing?.draft ?? "";
  const tapped = useRef(false);
  const marks = useMemo(() => ({ picked: picked?.line, marked: new Set(comments.map((c) => c.line)) }), [picked, comments]);
  const open = (at: { line: number; end: number }) => {
    tapped.current = true;
    setEditing(() => ({ line: at.line, end: at.end, draft: comments.find((c) => c.line === at.line)?.text ?? "" }));
  };
  // A tap on a block of the plan comments on the lines it was drawn from; links, and text being selected, stay as they are.
  const tap = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("a, button, input, textarea") || window.getSelection()?.toString()) return;
    const block = target.closest<HTMLElement>("[data-line]");
    const line = Number(block?.dataset.line);
    if (!block || !Number.isInteger(line) || line < 1) return;
    const end = Number(block.dataset.end);
    open({ line, end: Number.isInteger(end) && end >= line ? end : line });
  };
  const save = () => {
    if (!picked) return;
    const text = draft.trim();
    setComments((cs) => [...cs.filter((c) => c.line !== picked.line), ...(text ? [{ ...picked, quote: planQuote(lines, picked.line, picked.end), text }] : [])].sort((a, b) => a.line - b.line));
    setEditing(() => undefined);
  };
  const had = picked && comments.some((c) => c.line === picked.line);
  const pickedQuote = picked && planQuote(lines, picked.line, picked.end);
  return (
    <Card title={t("계획 승인")}>
      {hasUnseen(request) && <UnseenNote plan />}
      <div className="max-h-[45dvh] overflow-y-auto rounded-xl border border-line bg-bg p-3" onClick={tap} data-plan>
        <LineMarks.Provider value={marks}>
          <Markdown text={plan} className="text-[14px]" lines />
        </LineMarks.Provider>
      </div>
      {!picked && <div className="-mt-1 px-1 text-xs text-muted">{t("줄을 누르면 그 줄에 코멘트를 달 수 있습니다")}</div>}
      {picked && (
        <div className="space-y-2 rounded-xl border border-accent/40 bg-bg p-3" data-plan-editor={picked.line}>
          <div className="truncate text-xs text-muted">
            {lineSpan(picked)}
            {pickedQuote && ` · ${pickedQuote}`}
          </div>
          <textarea
            {...NO_AUTOFILL}
            value={draft}
            onChange={(e) => setEditing((at) => at && { ...at, draft: e.target.value })}
            rows={2}
            autoFocus={tapped.current}
            onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
            placeholder={t("이 줄에 대한 코멘트")}
            className="block w-full resize-none rounded-xl border border-line bg-surface px-3 py-2 text-[16px] outline-none focus:border-accent"
          />
          <div className="grid grid-cols-2 gap-2">
            <Button onClick={() => setEditing(() => undefined)}>{t("취소")}</Button>
            <Button kind="primary" disabled={!draft.trim() && !had} onClick={save}>
              {!draft.trim() && had ? t("코멘트 삭제") : had ? t("코멘트 수정") : t("코멘트 추가")}
            </Button>
          </div>
        </div>
      )}
      {comments.length > 0 && (
        <div className="space-y-1.5" data-plan-comments={comments.length}>
          <div className="px-1 text-xs font-medium text-muted">{t("코멘트 {n}개 · 계속 계획하기를 누르면 함께 보냅니다", { n: comments.length })}</div>
          {comments.map((c) => (
            <div key={c.line} className="flex items-start gap-1 rounded-xl bg-surface-2 pl-3" data-plan-comment={c.line}>
              <button onClick={() => open(c)} className="min-w-0 flex-1 py-2 text-left">
                <span className="block truncate text-xs text-muted">
                  {lineSpan(c)}
                  {c.quote && ` · ${c.quote}`}
                </span>
                <span className="block text-[14px] break-words whitespace-pre-wrap">{c.text}</span>
              </button>
              <button
                onClick={() => setComments((cs) => cs.filter((x) => x.line !== c.line))}
                aria-label={t("{line} 코멘트 삭제", { line: lineSpan(c) })}
                className="flex size-11 shrink-0 items-center justify-center text-muted"
              >
                <Icon.x className="size-4" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="grid gap-2">
        {comments.length > 0 && <div className="px-1 text-xs text-warn">{t("승인하면 작성한 코멘트는 보내지 않습니다")}</div>}
        <Button kind={comments.length ? undefined : "primary"} held={held} onClick={() => reply({ kind: "plan", decision: "auto" })}>
          {t("예, Auto 모드로 진행")}
        </Button>
        <Button held={held} onClick={() => reply({ kind: "plan", decision: "acceptEdits" })}>{t("예, 편집은 자동 허용")}</Button>
        <Button held={held} onClick={() => reply({ kind: "plan", decision: "default" })}>{t("예, 편집마다 직접 승인")}</Button>
        <DenyBox
          placeholder={t("수정할 점 (선택)")}
          label={comments.length ? t("코멘트 {n}개와 계속 계획하기", { n: comments.length }) : t("아니요, 계속 계획하기")}
          held={held}
          onSend={(feedback) => reply({ kind: "plan", decision: "keep_planning", feedback: planFeedback(feedback, comments) })}
        />
      </div>
    </Card>
  );
}

// A tap that lands as the card appears is not taken for an answer.
const SETTLE_MS = 500;

function useSettled(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), SETTLE_MS);
    return () => clearTimeout(t);
  }, []);
  return ready;
}

type Dialog<K extends DialogInfo["kind"]> = Extract<DialogInfo, { kind: K }>;

function RefusalCard({ info, reply }: { info: Dialog<"refusal_fallback_prompt">; reply: Reply }) {
  const models = useApp((s) => s.options?.models) ?? [];
  const { held } = useContext(Held);
  const ready = useSettled();
  const model = modelLabel(models, info.model);
  const fallback = modelLabel(models, info.fallback);
  const choose = (choice: string) => reply({ kind: "dialog", choice });
  return (
    <Card title={t("확인 요청")} sub={t("답변이 중지되었습니다")} data-dialog={info.kind}>
      <div className="text-[15px]">{refusalText(model, fallback, info.category)}</div>
      <div className="grid gap-2">
        <Button kind="primary" disabled={!ready} held={held} onClick={() => choose("retry_fallback")}>
          {t("{model} 모델로 계속", { model: fallback })}
        </Button>
        <Button disabled={!ready} held={held} onClick={() => choose("edit_prompt")}>
          {t("메시지 수정 후 {model} 모델로 재시도", { model })}
        </Button>
        <Button kind="ghost" disabled={!ready} held={held} onClick={() => choose("cancel")}>
          {t("닫기")}
        </Button>
      </div>
    </Card>
  );
}

function AutoFallbackCard({ info, reply }: { info: Dialog<"auto_mode_server_fallback">; reply: Reply }) {
  const { held } = useContext(Held);
  const ready = useSettled();
  const choose = (choice: string) => reply({ kind: "dialog", choice });
  return (
    <Card title={t("확인 요청")} sub={t("Auto 모드 분류기 과금")} data-dialog={info.kind}>
      <div className="text-[15px]">
        {t("이 세션의 Auto 모드가 Claude Code에 포함된 분류기를 사용하며, 해당 분류기 요청은 과금됩니다. 계속하면 Auto 모드로 진행하고, 중지하면 이번 턴을 종료합니다.")}
      </div>
      {(info.title || info.paragraphs.length > 0) && (
        <div className="space-y-1 rounded-xl bg-surface-2 px-3 py-2.5 text-xs text-muted" data-dialog-text>
          {info.title && <div className="font-medium">{info.title}</div>}
          {info.paragraphs.map((p, i) => (
            <p key={i} className="whitespace-pre-wrap">
              {p}
            </p>
          ))}
        </div>
      )}
      {info.helpUrl && (
        <a href={info.helpUrl} target="_blank" rel="noopener noreferrer" className="block text-sm font-medium text-accent">
          {t("자세히 보기")}
        </a>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Button kind="primary" disabled={!ready} held={held} onClick={() => choose("continue")}>
          {t("계속")}
        </Button>
        <Button disabled={!ready} held={held} onClick={() => choose("interrupt")}>
          {t("중지")}
        </Button>
      </div>
    </Card>
  );
}

// The sender's words are untrusted: they show as plain text, and Claude reads them only once delivered.
function PeerHoldCard({ info, reply }: { info: Dialog<"peer_message_hold">; reply: Reply }) {
  const { held } = useContext(Held);
  const ready = useSettled();
  const choose = (choice: string) => reply({ kind: "dialog", choice });
  return (
    <Card title={t("확인 요청")} sub={t("다른 세션에서 온 메시지")} data-dialog={info.kind}>
      <div className="text-[15px]">{shownText(peerHoldText(info))}</div>
      {hasUnseen(info) && <UnseenNote />}
      {info.preview && (
        <div className="space-y-1 rounded-xl bg-surface-2 px-3 py-2.5" data-dialog-text>
          <div className="selectable max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-sm">{shownText(info.preview.text)}</div>
          {!info.preview.whole && <div className="text-xs text-muted">{t("일부만 표시됩니다. 전달하면 Claude는 전체를 받습니다.")}</div>}
        </div>
      )}
      {info.always && info.bypass && (
        <div className="text-xs text-muted">{t("이 세션은 권한 확인 없이 명령을 실행합니다. 항상 전달하면 Claude가 내가 읽기 전에 메시지대로 실행할 수 있습니다.")}</div>
      )}
      <div className="grid gap-2">
        {info.canDeliver && (
          <Button kind="primary" disabled={!ready} held={held} onClick={() => choose("deliver")}>
            {t("전달")}
          </Button>
        )}
        {info.always && (
          <Button disabled={!ready} held={held} onClick={() => choose("deliver_always")}>
            {info.always === "mine" ? t("이 대화에서는 내 세션 메시지를 항상 전달") : t("이 대화에서는 모든 메시지를 항상 전달")}
          </Button>
        )}
        <Button kind="danger" disabled={!ready} held={held} onClick={() => choose("drop")}>
          {t("폐기")}
        </Button>
      </div>
    </Card>
  );
}

// Dialogs the phone does not answer: the usage credits consent, and any dialog of a VS Code session whose wrapper is too
// old to pass an answer on, or of a kind the phone does not know.
function DialogCard({ request, reply }: { request: PendingRequest; reply: Reply }) {
  const info = request.dialog;
  if (!request.localOnly && info?.kind === "refusal_fallback_prompt") return <RefusalCard info={info} reply={reply} />;
  if (!request.localOnly && info?.kind === "auto_mode_server_fallback") return <AutoFallbackCard info={info} reply={reply} />;
  if (!request.localOnly && info?.kind === "peer_message_hold") return <PeerHoldCard info={info} reply={reply} />;
  return (
    <Card title={t("확인 요청")} sub={dialogLabel(request.toolName)} data-dialog={request.toolName}>
      {info?.kind === "fable_overage_consent_prompt" && <div className="text-[15px]">{creditsText(info)}</div>}
      <div className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm text-muted">{t("VS Code에 확인 창이 열려 있습니다. VS Code에서 답하세요.")}</div>
      {info?.kind === "fable_overage_consent_prompt" && <div className="text-xs text-muted">{t("답하지 않으면 정해진 시간이 지나 취소되고 이번 턴은 종료됩니다.")}</div>}
    </Card>
  );
}

const PROBLEM: Record<FieldProblem, string> = {
  required: k("필수 항목입니다"),
  type: k("값의 형식이 맞지 않습니다"),
  short: k("너무 짧습니다"),
  long: k("너무 깁니다"),
  format: k("형식이 맞지 않습니다"),
  small: k("허용 범위보다 작습니다"),
  large: k("허용 범위보다 큽니다"),
  choice: k("목록에 있는 값을 선택하세요"),
  few: k("더 선택해야 합니다"),
  many: k("너무 많이 선택했습니다"),
};

const FORMAT_HINT = { email: k("이메일 주소"), uri: "URL", date: k("날짜"), "date-time": k("날짜와 시각") };

// A field's bounds by what they count: the value itself, a text's characters, or the choices picked.
const RANGE = {
  value: { both: "{lo}–{hi}", min: k("{n} 이상"), max: k("{n} 이하") },
  chars: { both: k("{lo}–{hi}자"), min: k("{n}자 이상"), max: k("{n}자 이하") },
  items: { both: k("{lo}–{hi}개"), min: k("{n}개 이상"), max: k("{n}개 이하") },
};

const INPUT = "w-full rounded-xl border border-line bg-bg px-3 py-2 text-[16px] outline-none focus:border-accent";

// Form inputs hold text; numbers and date-times become what the schema asks for when the form is sent.
type Draft = Record<string, string | boolean | string[]>;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function localDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function draftOf(fields: ElicitField[]): Draft {
  const d: Draft = {};
  for (const f of fields) {
    if (f.type === "boolean") d[f.key] = f.default ?? false;
    else if (f.type === "multi") d[f.key] = f.default ?? [];
    else if (f.type === "string" && f.format === "date-time" && f.default) d[f.key] = localDateTime(f.default);
    else if (f.default !== undefined) d[f.key] = String(f.default);
  }
  return d;
}

function valueOf(f: ElicitField, v: string | boolean | string[] | undefined): ElicitValue | undefined {
  if (Array.isArray(v) && !v.length) return undefined;
  if (typeof v !== "string") return v;
  if (v.trim() === "") return undefined;
  if (f.type === "number" || f.type === "integer") return Number(v);
  if (f.type === "string" && f.format === "date-time") {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? v : d.toISOString().replace(/\.000Z$/, "Z");
  }
  return v;
}

function range(lo: number | undefined, hi: number | undefined, counts: keyof typeof RANGE): string | undefined {
  const words = RANGE[counts];
  if (lo !== undefined && hi !== undefined) return t(words.both, { lo, hi });
  if (lo !== undefined) return t(words.min, { n: lo });
  return hi !== undefined ? t(words.max, { n: hi }) : undefined;
}

// The hint starts with a capital in English, whichever part comes first.
function bounds(f: ElicitField): string | undefined {
  const parts =
    f.type === "number" || f.type === "integer"
      ? [f.type === "integer" ? t("정수") : undefined, range(f.minimum, f.maximum, "value")]
      : f.type === "string"
        ? [f.format ? t(FORMAT_HINT[f.format]) : undefined, range(f.minLength, f.maxLength, "chars")]
        : f.type === "multi"
          ? [range(f.minItems, f.maxItems, "items")]
          : [];
  const hint = parts.filter(Boolean).join(", ");
  return hint ? hint[0].toUpperCase() + hint.slice(1) : undefined;
}

function FieldInput({ field: f, value, onChange }: { field: ElicitField; value: Draft[string] | undefined; onChange: (v: Draft[string]) => void }) {
  if (f.type === "boolean") {
    return (
      <button role="switch" aria-checked={value === true} aria-label={f.title ?? f.key} onClick={() => onChange(value !== true)} className="flex">
        <Switch on={value === true} />
      </button>
    );
  }
  if (f.type === "choice" || f.type === "multi") {
    const picked = f.type === "multi" ? (Array.isArray(value) ? value : []) : typeof value === "string" ? [value] : [];
    const pick = (v: string) => {
      if (f.type === "multi") onChange(picked.includes(v) ? picked.filter((x) => x !== v) : [...picked, v]);
      else onChange(picked.includes(v) && !f.required ? "" : v);
    };
    return (
      <div className="space-y-1.5">
        {f.options.map((o) => {
          const on = picked.includes(o.value);
          return (
            <button
              key={o.value}
              role={f.type === "multi" ? "checkbox" : "radio"}
              aria-checked={on}
              onClick={() => pick(o.value)}
              className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-[15px] ${on ? "border-accent bg-accent-soft" : "border-line"}`}
            >
              <span className="min-w-0">{shownText(o.title)}</span>
              {on && <Icon.check className="size-4 shrink-0 text-accent" />}
            </button>
          );
        })}
      </div>
    );
  }
  const text = typeof value === "string" ? value : "";
  if (f.type === "number" || f.type === "integer") {
    return (
      // iOS number pads have no minus key, so a field that allows negatives keeps the full keyboard.
      <input
        type="number"
        inputMode={(f.minimum ?? -1) < 0 ? undefined : f.type === "integer" ? "numeric" : "decimal"}
        step={f.type === "integer" ? 1 : "any"}
        min={f.minimum}
        max={f.maximum}
        value={text}
        onChange={(e) => onChange(e.target.value)}
        className={INPUT}
      />
    );
  }
  if (f.type !== "string") return null;
  const type = f.format ? { email: "email", uri: "url", date: "date", "date-time": "datetime-local" }[f.format] : "text";
  if (type === "text" && (f.maxLength ?? Infinity) > 200) {
    return <textarea value={text} rows={2} maxLength={f.maxLength} onChange={(e) => onChange(e.target.value)} className={`${INPUT} resize-y`} />;
  }
  return (
    <input
      type={type}
      inputMode={type === "email" ? "email" : type === "url" ? "url" : undefined}
      autoCapitalize={type === "text" ? undefined : "off"}
      autoCorrect={type === "text" ? undefined : "off"}
      maxLength={f.maxLength}
      value={text}
      onChange={(e) => onChange(e.target.value)}
      className={INPUT}
    />
  );
}

function ElicitHead({ info }: { info: ElicitInfo }) {
  return (
    <>
      {hasUnseen(info) && <UnseenNote />}
      {info.title && <div className="text-sm font-medium">{shownText(info.title)}</div>}
      {info.description && <div className="text-xs text-muted">{shownText(info.description)}</div>}
      {info.message && <div className="selectable text-[15px] whitespace-pre-wrap">{shownText(info.message)}</div>}
    </>
  );
}

function ElicitationCard({ info, reply }: { info: ElicitInfo; reply: Reply }) {
  const { held } = useContext(Held);
  const fields = info.fields ?? [];
  const [draft, setDraft] = useCardInput<Draft>("form", () => draftOf(fields));
  const [errors, setErrors] = useState<Record<string, FieldProblem>>({});
  const answer = (action: "accept" | "decline" | "cancel", content?: Record<string, ElicitValue>) =>
    reply({ kind: "elicitation", action, ...(content ? { content } : {}) });
  const buttons = useRef<HTMLDivElement>(null);
  const submit = () => {
    const content: Record<string, ElicitValue> = {};
    const found: Record<string, FieldProblem> = {};
    for (const f of fields) {
      const v = valueOf(f, Object.hasOwn(draft, f.key) ? draft[f.key] : undefined);
      const problem = fieldProblem(f, v);
      if (problem) found[f.key] = problem;
      else if (v !== undefined) content[f.key] = v;
    }
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first === undefined) return answer("accept", content);
    // The first field to fix may be screens above the button.
    const field = buttons.current?.closest("[data-elicitation]")?.querySelector(`[data-field="${CSS.escape(first)}"]`);
    field?.scrollIntoView({ block: "center" });
    field?.querySelector<HTMLElement>("input, textarea, select, button")?.focus({ preventScroll: true });
  };
  const web = info.mode === "url" && info.url && /^https?:\/\//i.test(info.url) ? info.url : undefined;
  return (
    <Card title={t("입력 요청")} sub={`MCP · ${info.server}`} data-elicitation={info.mode}>
      <ElicitHead info={info} />
      {info.mode === "url" ? (
        <>
          {info.url && <div className="selectable rounded-xl bg-surface-2 px-3 py-2 font-mono text-xs break-all">{shownUrl(info.url)}</div>}
          {web ? (
            <a href={web} target="_blank" rel="noopener noreferrer" className="block rounded-xl bg-accent px-3.5 py-2.5 text-center text-[15px] font-medium text-white">
              {t("열기")}
            </a>
          ) : (
            <div className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm text-muted">{t("이 주소는 휴대폰에서 열 수 없습니다.")}</div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Button disabled={!web} held={held} onClick={() => answer("accept")}>
              {tc("url request", "완료")}
            </Button>
            <Button kind="danger" held={held} onClick={() => answer("cancel")}>
              {t("취소")}
            </Button>
          </div>
        </>
      ) : (
        <>
          {info.unsupported ? (
            <div className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm text-muted">{t("이 입력 양식은 휴대폰에서 채울 수 없습니다. 거절하거나 취소하세요.")}</div>
          ) : (
            fields.map((f) => {
              const hint = bounds(f);
              return (
                <div key={f.key} data-field={f.key} className="space-y-1.5">
                  <div className={f.type === "boolean" ? "flex items-center justify-between gap-3" : "space-y-1.5"}>
                    <div className="min-w-0">
                      <div className="text-[15px] font-medium">
                        {shownText(f.title ?? f.key)}
                        {f.required && <span className="ml-1 text-xs font-normal text-danger">{t("필수")}</span>}
                      </div>
                      {f.description && <div className="text-xs text-muted">{shownText(f.description)}</div>}
                      {hint && <div className="text-xs text-muted">{hint}</div>}
                    </div>
                    <FieldInput
                      field={f}
                      value={Object.hasOwn(draft, f.key) ? draft[f.key] : undefined}
                      onChange={(v) => {
                        setDraft((d) => ({ ...d, [f.key]: v }));
                        setErrors(({ [f.key]: _, ...rest }) => rest);
                      }}
                    />
                  </div>
                  {Object.hasOwn(errors, f.key) && <div className="text-xs text-danger">{t(PROBLEM[errors[f.key]])}</div>}
                </div>
              );
            })
          )}
          <div ref={buttons} className="grid grid-cols-3 gap-2">
            <Button kind="primary" disabled={info.unsupported} held={held} onClick={submit}>
              {t("보내기")}
            </Button>
            <Button held={held} onClick={() => answer("decline")}>{t("거절")}</Button>
            <Button kind="danger" held={held} onClick={() => answer("cancel")}>
              {t("취소")}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

// A session open in another program waits for an answer there; the phone only says so.
// terminal: the ccrc terminal the session runs in, which a button opens where this device has the terminal tab.
export function OutsideWaitCard({ wait, host, terminal }: { wait: OutsideWait; host?: string; terminal?: string }) {
  const text = outsideWaitText(wait, host);
  const terminals = useApp((s) => Boolean(s.terminals?.on && s.terminals.allowed));
  const tab = useToolTabs().some((x) => x.id === "terminal");
  return (
    <Card title={text.title} sub={text.where} data-outside-wait={wait}>
      <div className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm text-muted">{text.answer}</div>
      {terminal && terminals && tab && (
        <Button
          kind="primary"
          className="mt-2 w-full"
          onClick={() => {
            pickTerminal(terminal);
            openTool("terminal");
          }}
        >
          {t("해당 터미널 열기")}
        </Button>
      )}
    </Card>
  );
}

function RequestCard({ request, reply, agent }: { request: PendingRequest; reply: Reply; agent?: string }) {
  if (request.kind === "question") return <QuestionCard request={request} reply={reply} />;
  if (request.kind === "plan") return <PlanCard request={request} reply={reply} />;
  if (request.kind === "dialog") return <DialogCard request={request} reply={reply} />;
  if (request.kind === "elicitation" && request.elicitation) return <ElicitationCard info={request.elicitation} reply={reply} />;
  return <PermissionCard request={request} reply={reply} agent={agent} />;
}

// agent: names the subagent that asks, when one does. hold: the list's (usePendingHold); its answers wait while it holds.
export function PendingCard({ request, reply, agent, hold }: { request: PendingRequest; reply: Reply; agent?: string; hold?: PendingHold }) {
  const [held, setHeld] = useState(false);
  useLayoutEffect(() => hold?.listen(setHeld), [hold]);
  const value = useMemo(() => ({ held }), [held]);
  const [owner] = useState(() => ({ sessionId: getState().chat?.sessionId, requestId: request.id }));
  useEffect(() => sweepInputs, []);
  const answer: Reply = (a) => {
    // Looks again where the cards stand, as held is only as last drawn.
    if (hold?.holding()) return;
    if (owner.sessionId !== undefined && getState().conn === "ready") inputs.answered(owner.sessionId, owner.requestId);
    reply(a);
  };
  return (
    <Held.Provider value={value}>
      <Owner.Provider value={owner}>
        <RequestCard request={request} reply={answer} agent={agent} />
      </Owner.Provider>
    </Held.Provider>
  );
}
