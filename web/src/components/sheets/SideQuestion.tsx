import { useEffect, useRef, useState } from "react";
import { QUESTION_MAX } from "../../../../broker/src/protocol.ts";
import { num } from "../../i18n/format.ts";
import { k, t } from "../../i18n/index.ts";
import { brokerSessionsBlocked, clock, hostLabel } from "../../labels.ts";
import { askInstead, askSide, cancelSide, clearSide, useSideThread, type SideEntry, type SidePending } from "../../sideQuestions.ts";
import { toast, useApp } from "../../state.ts";
import { Markdown } from "../Markdown.tsx";
import { Button, Sheet, Spinner } from "../ui.tsx";
import { SmallButton } from "./parts.tsx";
import type { SheetProps } from "./types.ts";
import { NO_AUTOFILL } from "../../fields.ts";

const OLD_WRAPPER = k("VS Code의 래퍼가 곁질문을 전달하지 못합니다. VS Code에서 Claude Code를 다시 실행하면 사용할 수 있습니다.");

function Question({ text, at }: { text: string; at?: number }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="selectable max-w-[88%] rounded-2xl rounded-br-md bg-surface-2 px-3.5 py-2.5 text-[15px] leading-relaxed break-words whitespace-pre-wrap">{text}</div>
      {at !== undefined && <span className="text-[11px] text-muted">{clock(new Date(at))}</span>}
    </div>
  );
}

// onInstead: gives up the earlier question that kept this one from being asked, and asks this one.
function Entry({ e, onInstead }: { e: SideEntry; onInstead?: () => void }) {
  return (
    <div className="space-y-2" data-side-entry={e.kind}>
      <Question text={e.question} at={e.at} />
      {e.kind === "answer" && (
        <div>
          <Markdown text={e.text} className="text-[15px]" />
          {e.notice && <p className="mt-1 text-xs text-muted">{t("다른 모델이 대신 답했습니다. {notice}", { notice: e.notice })}</p>}
        </div>
      )}
      {e.kind === "notice" && <p className="text-sm text-muted">{e.text}</p>}
      {e.kind === "none" && <p className="text-sm text-muted">{t("답이 없습니다. 다시 묻거나 대화에서 질문하세요.")}</p>}
      {e.kind === "error" && <p className="selectable text-sm text-danger">{e.text}</p>}
      {onInstead && (
        <SmallButton tall onClick={onInstead}>
          {t("이전 곁질문 취소 후 다시 묻기")}
        </SmallButton>
      )}
      {e.kind === "cancelled" && <p className="text-sm text-muted">{t("질문을 취소했습니다.")}</p>}
    </div>
  );
}

function waitingText(p: SidePending): string {
  if (p.status === "starting") return t("세션을 계속 실행하는 중…");
  if (p.status === "offline") return t("연결이 끊겨 다시 연결되기를 기다리는 중…");
  if (p.status === "sent") return t("보내는 중…");
  if (p.status === "retry") return t("API 오류로 다시 시도하는 중{tries}…", { tries: p.attempt && p.maxRetries ? ` (${p.attempt}/${p.maxRetries})` : "" });
  return t("답을 작성하는 중…");
}

function Waiting({ pending, onCancel }: { pending: SidePending; onCancel: () => void }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const seconds = Math.max(0, Math.floor((Date.now() - pending.since) / 1000));
  return (
    <div className="space-y-2" data-side-pending={pending.status}>
      <Question text={pending.question} />
      <div className="flex items-center gap-2 text-sm text-muted">
        <Spinner className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">
          {waitingText(pending)} {t("{s}초", { s: seconds })}
        </span>
        <SmallButton tall onClick={onCancel}>
          {t("취소")}
        </SmallButton>
      </div>
    </div>
  );
}

// Questions beside the conversation (/btw): Claude Code answers from the conversation without interrupting a turn, and
// neither the question nor the answer enters it. A session without a process is started first, at the user's word.
// question: one typed after /btw, asked at once (ask) where nothing needs starting.
export function SideQuestionSheet({ sessionId, question, ask, onAsked, onClose }: SheetProps & { question?: string; ask?: boolean; onAsked?: () => void }) {
  const st = useApp((s) => (s.chat?.sessionId === sessionId ? s.chat.state : undefined));
  const summary = useApp((s) => s.sessions?.find((x) => x.id === sessionId));
  const brokerOff = brokerSessionsBlocked(useApp((s) => s.options?.brokerSessions));
  const { entries, pending } = useSideThread(sessionId);
  const [text, setText] = useState(question ?? "");
  const endRef = useRef<HTMLDivElement>(null);
  const kind = st?.state ?? summary?.state ?? "inactive";
  const start = kind === "inactive";
  const folderMissing = start && Boolean(st ? st.folderMissing : summary?.folderMissing);
  const blocked =
    kind === "live"
      ? t("{host}에서 열려 있어 여기서는 곁질문을 할 수 없습니다.", { host: hostLabel(st?.host ?? summary?.host) })
      : folderMissing
        ? t("작업 폴더가 없어 곁질문을 할 수 없습니다.")
        : start && brokerOff
          ? brokerOff
          : kind === "attached" && st?.sideUnknown
            ? t(OLD_WRAPPER)
            : undefined;
  const q = text.trim();

  const submit = () => {
    if (!q || pending || blocked) return;
    if (q.length > QUESTION_MAX) return toast(t("입력한 내용이 너무 깁니다 ({n}자까지)", { n: num(QUESTION_MAX) }));
    setText("");
    onAsked?.();
    void askSide(sessionId, q, start);
  };

  useEffect(() => {
    if (ask && question?.trim() && !start && !blocked && !pending) submit();
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [entries.length, Boolean(pending)]);

  return (
    <Sheet title={t("곁질문")} onClose={onClose}>
      <p className="px-1 text-xs text-muted" data-side-about>
        <span className="block">{t("진행 중인 작업을 끊지 않고 묻습니다. 질문과 답은 대화에 기록되지 않고 이 화면에만 최근 20개까지 보존됩니다.")}</span>
        <span className="block">{t("곁질문도 모델을 호출해 사용량이 듭니다.")}</span>
      </p>
      {(entries.length > 0 || pending) && (
        <div className="mt-3 space-y-4" data-side-thread>
          {entries.map((e, i) => (
            <Entry
              key={`${e.at}-${i}`}
              e={e}
              onInstead={e.kind === "error" && e.busy && i === entries.length - 1 && !pending && !blocked ? () => void askInstead(sessionId, e, start) : undefined}
            />
          ))}
          {pending && <Waiting pending={pending} onCancel={() => cancelSide(sessionId)} />}
        </div>
      )}
      {blocked ? (
        <p className="mt-3 rounded-xl bg-surface-2 px-3 py-2.5 text-sm text-muted" data-side-blocked>
          {blocked}
        </p>
      ) : (
        <div className="sticky bottom-0 -mx-4 mt-3 border-t border-line bg-surface px-4 pt-2.5">
          {start && (
            <p className="mb-2 px-1 text-xs text-muted" data-side-start>
              {t("꺼진 세션이라 이 노트북에서 세션을 계속 실행한 후 묻습니다. 대화에는 아무것도 보내지 않습니다. 대화가 길면 첫 질문에 사용량이 더 듭니다.")}
            </p>
          )}
          <textarea
            {...NO_AUTOFILL}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            maxLength={QUESTION_MAX}
            aria-label={t("곁질문")}
            placeholder={t("무엇이 궁금하십니까?")}
            className="block max-h-[30vh] w-full resize-none rounded-xl border border-line bg-bg px-3 py-2 text-[16px] leading-snug outline-none placeholder:text-muted focus:border-accent"
            data-side-input
          />
          <div className="mt-2 flex items-center gap-2">
            {entries.length > 0 && !pending && (
              <Button kind="ghost" onClick={() => clearSide(sessionId)}>
                {t("기록 삭제")}
              </Button>
            )}
            <Button kind="primary" className="flex-1" disabled={!q || Boolean(pending)} onClick={submit}>
              {start ? t("계속 실행 후 묻기") : t("묻기")}
            </Button>
          </div>
        </div>
      )}
      <div ref={endRef} />
    </Sheet>
  );
}
