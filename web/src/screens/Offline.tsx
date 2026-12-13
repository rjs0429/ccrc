import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DateLine, ItemView, shownItems } from "../components/Items.tsx";
import { FileLinks, FileRoots } from "../components/fileLinks.ts";
import { LAPTOP_ONLY, OfflineView } from "../components/offlineView.ts";
import { Pull } from "../components/Pull.tsx";
import { ScrollArea } from "../components/ScrollArea.tsx";
import { ReplySheet, type Reply } from "../components/sheets/Reply.tsx";
import { dayLines } from "../components/stamps.ts";
import { TitleText } from "../components/TitleText.tsx";
import { Button, Icon, Spinner } from "../components/ui.tsx";
import { t } from "../i18n/index.ts";
import { dayClock, relTime, sessionTitle } from "../labels.ts";
import { nav } from "../nav.ts";
import { copyEnd, copyEnded, copyPinned, forgetCopies, onCopies, savedCopies, savedCopy } from "../offline.ts";
import type { SavedChat } from "../offlineCopy.ts";
import { getPrefs } from "../prefs.ts";
import { reconnect, refreshAll, toast, useApp } from "../state.ts";
import { glideTop, toTop, useToTop } from "../topTap.ts";
import { placeLabel } from "../worktree.ts";

const openNothing = () => toast(t(LAPTOP_ONLY));

// Asks the broker again at once, also while an attempt that may hang is under way.
function Retry() {
  const reaching = useApp((s) => s.reaching || s.conn === "connecting");
  return (
    <button onClick={reconnect} aria-busy={reaching} className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg bg-surface px-4 font-medium text-accent" data-retry>
      {reaching && <Spinner className="size-3.5" />}
      {t("다시 연결")}
    </button>
  );
}

function CopyRows({ chats, label, pinned = false }: { chats: SavedChat[]; label?: string; pinned?: boolean }) {
  return (
    <div className="space-y-1.5" data-copy-group={pinned ? "pinned" : "recent"}>
      {label && <div className="px-1 text-xs font-medium text-muted">{label}</div>}
      <div className="overflow-hidden rounded-xl border border-line bg-surface">
        {chats.map((c) => (
          <button
            key={c.sessionId}
            onClick={() => nav.open({ name: "chat", sessionId: c.sessionId })}
            className="flex w-full items-start gap-3 border-b border-line px-4 py-3 text-left last:border-b-0 active:bg-surface-2"
            data-copy-row={c.sessionId}
            data-copy-pinned={pinned || undefined}
          >
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-[15px] font-medium">
                {pinned && <Icon.pin className="size-4 shrink-0 text-accent" />}
                <span className="min-w-0 truncate">
                  <TitleText text={sessionTitle(c)} />
                </span>
              </span>
              <span className="mt-0.5 block truncate text-xs text-muted">{[placeLabel(c.cwd), t("{when} 저장", { when: relTime(c.savedAt) })].filter(Boolean).join(" · ")}</span>
            </span>
            <Icon.chevronRight className="mt-1 size-4 shrink-0 text-muted" />
          </button>
        ))}
      </div>
    </div>
  );
}

// While the broker cannot be reached, does not know the page's address yet, or does not let this device in: why, and
// unless it is the last, the conversations the phone kept, to read for as long as the copy lasts, the pinned first.
export function OfflineHome({ reason }: { reason: "unreachable" | "denied" | "host" }) {
  const [chats, setChats] = useState<SavedChat[]>();
  useEffect(() => {
    const read = () => void savedCopies().then(setChats);
    read();
    return onCopies(read);
  }, [reason]);
  const end = chats?.length ? copyEnd() : undefined;
  const pinned = chats?.filter((c) => copyPinned(c.sessionId)) ?? [];
  const recent = chats?.filter((c) => !copyPinned(c.sessionId)) ?? [];
  const forget = () =>
    void forgetCopies().then(() => {
      setChats([]);
      toast(t("휴대폰에 저장한 대화를 삭제했습니다"));
    });

  return (
    <div className="flex h-dvh flex-col">
      <header className="screen-header pt-safe border-b border-line bg-bg">
        <div className="flex items-center px-safe-3 pt-2.5 pb-2">
          <h1 className="flex-1 pl-1 text-xl font-semibold">
            <button onClick={toTop} title={t("맨 위로")} className="-my-1.5 py-1.5 pr-2 text-left">
              ccrc
              <span className="ml-2 inline-block size-2 rounded-full bg-warn align-middle" />
            </button>
          </h1>
        </div>
      </header>
      <ScrollArea className="pb-safe px-safe-0" onRefresh={refreshAll}>
        <div className="mx-auto max-w-3xl space-y-4 px-4 py-4">
          <div className="flex items-start gap-3 rounded-xl bg-surface-2 p-3.5 text-sm" data-offline={reason}>
            <p className="min-w-0 flex-1 break-keep text-pretty">
              <span className="block font-semibold">
                {reason === "denied" ? t("이 기기는 노트북에 접속할 수 없습니다") : reason === "host" ? t("노트북이 아직 이 주소를 확인하지 못했습니다") : t("노트북에 연결할 수 없습니다")}
              </span>
              <span className="mt-1 block text-muted">
                {reason === "denied"
                  ? t("노트북의 ccrc가 이 기기를 허용하지 않습니다(allowedDevices). 휴대폰에 저장한 대화는 삭제했습니다.")
                  : reason === "host"
                    ? t("노트북의 Tailscale 이름이 변경되었거나 아직 확인되지 않았을 수 있습니다. 확인되면 즉시 돌아갑니다.")
                    : t("노트북이 꺼져 있거나 잠자기 중이거나, 휴대폰의 Tailscale 연결이 끊겼을 수 있습니다. 연결되면 즉시 돌아갑니다.")}
              </span>
            </p>
            <Retry />
          </div>
          {reason !== "denied" && (
            <section className="space-y-2">
              <div className="px-1 text-sm font-semibold text-muted">{t("휴대폰에 저장한 대화 · 읽기 전용")}</div>
              {!chats && (
                <div className="flex justify-center py-8 text-muted">
                  <Spinner className="size-5" />
                </div>
              )}
              {chats?.length === 0 && (
                <p className="px-1 py-4 text-sm break-keep text-muted" data-copy-empty data-copy-ended={copyEnded() || undefined}>
                  {!getPrefs().keepCopies
                    ? t("대화를 휴대폰에 저장하지 않게 설정되어 있습니다.")
                    : copyEnded()
                      ? t("볼 수 있는 기한이 지나 휴대폰에 저장한 대화를 삭제했습니다.")
                      : t("저장한 대화가 없습니다. 노트북에 연결되어 있을 때 연 대화가 여기에 저장됩니다.")}
                </p>
              )}
              {pinned.length > 0 && <CopyRows chats={pinned} label={t("고정한 대화")} pinned />}
              {recent.length > 0 && <CopyRows chats={recent} label={pinned.length ? t("최근에 연 대화") : undefined} />}
              {end && <p className="px-1 text-xs text-muted">{t("{when}까지 볼 수 있습니다. 그때 로그인이 만료되어 휴대폰에서도 삭제합니다.", { when: dayClock(end) })}</p>}
              {chats && chats.length > 0 && (
                <Button kind="ghost" className="w-full" onClick={forget}>
                  {t("저장한 대화 삭제")}
                </Button>
              )}
            </section>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

// One conversation from the phone's copy, read only, where the chat would be.
export function OfflineChat({ sessionId }: { sessionId: string }) {
  const [chat, setChat] = useState<SavedChat | null>();
  const [reply, setReply] = useState<Reply | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const read = () => void savedCopy(sessionId).then((c) => setChat((was) => (c && was?.savedAt === c.savedAt ? was : (c ?? null))));
    read();
    return onCopies(read);
  }, [sessionId]);
  const items = useMemo(() => shownItems(chat?.items ?? []), [chat]);
  const days = useMemo(() => dayLines(items), [items]);
  const roots = useMemo(() => (chat?.cwd ? [chat.cwd] : []), [chat?.cwd]);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && chat) el.scrollTop = el.scrollHeight;
  }, [chat]);
  useToTop(() => glideTop(listRef.current));

  return (
    <div className="flex h-dvh flex-col">
      <header className="screen-header pt-safe border-b border-line bg-bg">
        <div className="flex items-center gap-1 px-safe-2 py-2 short:py-0.5">
          <button onClick={nav.back} aria-label={t("뒤로")} className="-m-1 rounded-lg p-3">
            <Icon.back />
          </button>
          <div className="min-w-0 flex-1 py-2">
            <span className="block truncate text-[15px] font-semibold" data-chat-title>
              <TitleText text={chat ? sessionTitle(chat) : ""} />
            </span>
            <span className="block truncate text-xs text-muted">{chat ? t("{place} · 휴대폰에 저장한 사본", { place: placeLabel(chat.cwd) }) : t("휴대폰에 저장한 사본")}</span>
          </div>
        </div>
      </header>
      <Pull box={listRef} refresh={refreshAll} atTop>
        <div ref={listRef} className="flex-1 overflow-y-auto overscroll-contain px-safe-0" data-scroll-root data-offline-chat>
          <OfflineView.Provider value>
            <FileLinks.Provider value={openNothing}>
              <FileRoots.Provider value={roots}>
                <div className="mx-auto max-w-3xl space-y-4 px-4 py-4 short:pt-3">
                  {chat === undefined && (
                    <div className="flex justify-center py-10 text-muted">
                      <Spinner className="size-6" />
                    </div>
                  )}
                  {chat === null && (
                    <p className="py-10 text-center text-sm break-keep text-muted" data-copy-missing data-copy-ended={copyEnded() || undefined}>
                      {copyEnded()
                        ? t("볼 수 있는 기한이 지나 휴대폰에서 삭제했습니다. 노트북에 연결되면 볼 수 있습니다.")
                        : t("이 대화는 휴대폰에 저장하지 않았습니다. 노트북에 연결되면 볼 수 있습니다.")}
                    </p>
                  )}
                  {chat?.cut && (
                    <div className="flex items-center gap-3 text-xs text-muted" data-copy-cut>
                      <span className="h-px flex-1 bg-line" />
                      {t("이전 대화는 휴대폰에 저장하지 않았습니다")}
                      <span className="h-px flex-1 bg-line" />
                    </div>
                  )}
                  {items.map((item) => (
                    <Fragment key={item.id}>
                      <DateLine day={days.get(item.id)} />
                      <div data-item={item.id}>
                        <ItemView item={item} running={false} onReply={setReply} />
                      </div>
                    </Fragment>
                  ))}
                </div>
              </FileRoots.Provider>
            </FileLinks.Provider>
          </OfflineView.Provider>
        </div>
      </Pull>
      <div className="pb-safe flex items-center gap-3 border-t border-line bg-bg px-safe-4 pt-2.5 short:pt-1.5" data-read-only>
        <p className="min-w-0 flex-1 text-sm break-keep text-muted">
          <span className="block font-medium text-fg">{t("읽기 전용")}</span>
          <span className="block text-xs">{chat ? t("노트북에 연결할 수 없어 {when} 저장한 사본을 표시합니다.", { when: relTime(chat.savedAt) }) : t("노트북에 연결할 수 없습니다.")}</span>
        </p>
        <Retry />
      </div>
      {reply && chat && <ReplySheet reply={reply} onClose={() => setReply(null)} />}
    </div>
  );
}
