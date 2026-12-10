import { useEffect, useState } from "react";
import { Icon } from "../../components/ui.tsx";
import { t } from "../../i18n/index.ts";
import { minutesText, relTime, sessionTitle, sizeText } from "../../labels.ts";
import { copyList, forgetCopies, forgetCopy, onCopies, setCopyPinned, trimCopies } from "../../offline.ts";
import { COPY_IDLE_MINUTES, COPY_SESSIONS_MAX, PIN_MAX, autoCount, type CopyRow } from "../../offlineCopy.ts";
import { setPrefs, usePrefs } from "../../prefs.ts";
import { toast, useApp } from "../../state.ts";
import { placeLabel } from "../../worktree.ts";
import { ListEmpty, ListRow, SectionTitle, Switch } from "./common.tsx";

function Stepper({ value, max, label, onChange }: { value: number; max: number; label: string; onChange: (n: number) => void }) {
  const step = "relative min-w-11 rounded-md py-1 text-[17px] leading-6 font-medium text-accent after:absolute after:inset-x-0 after:-inset-y-2.5 disabled:text-muted disabled:opacity-50";
  return (
    <div role="group" aria-label={label} className="flex shrink-0 items-center rounded-lg bg-surface-2 p-0.5" data-copy-count>
      <button onClick={() => onChange(value - 1)} disabled={value <= 0} aria-label={t("줄이기")} className={step}>
        −
      </button>
      <span className="min-w-8 text-center text-[15px] font-medium tabular-nums" aria-live="polite" data-copy-count-value>
        {value}
      </span>
      <button onClick={() => onChange(value + 1)} disabled={value >= max} aria-label={t("늘리기")} className={step}>
        +
      </button>
    </div>
  );
}

function rowDetail(r: CopyRow): string {
  const when = r.savedAt === undefined ? t("열면 저장합니다") : t("{when} 저장", { when: relTime(r.savedAt) });
  return [placeLabel(r.cwd), when, r.savedAt === undefined ? "" : sizeText(r.bytes)].filter(Boolean).join(" · ");
}

// The phone's copy of conversations: on or off, how many of the last ones it keeps besides the pinned, and the list of
// what it holds, each to drop or unpin.
export function CopySection() {
  const prefs = usePrefs();
  const idle = useApp((s) => s.me?.leaseIdleMinutes) ?? COPY_IDLE_MINUTES;
  const count = autoCount(prefs.copySessions);
  const [rows, setRows] = useState<CopyRow[]>();
  useEffect(() => {
    const read = () => void copyList().then(setRows);
    read();
    return onCopies(read);
  }, []);
  const forget = (said?: string) => void forgetCopies().then(() => said && toast(said));
  const setCount = (n: number) => {
    setPrefs({ copySessions: n });
    void trimCopies();
  };
  const saved = rows?.filter((r) => r.savedAt !== undefined) ?? [];
  const bytes = saved.reduce((n, r) => n + r.bytes, 0);

  return (
    <>
      <section className="space-y-2" data-copy-section>
        <SectionTitle>{t("휴대폰에 저장한 대화")}</SectionTitle>
        <div className="rounded-xl bg-surface">
          <button
            role="switch"
            aria-checked={prefs.keepCopies}
            onClick={() => {
              setPrefs({ keepCopies: !prefs.keepCopies });
              if (prefs.keepCopies) forget();
            }}
            className="flex w-full items-center gap-3 p-3.5 text-left"
            data-copy-switch
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[15px]">{t("대화를 휴대폰에 저장")}</span>
              <span className="block text-xs break-keep text-muted">
                {t("노트북에 연결할 수 없을 때 최근에 연 대화와 고정한 대화의 끝부분을 읽기 전용으로 봅니다. 도구 입력·결과, 명령 출력, 사진은 저장하지 않습니다.")}
              </span>
            </span>
            <Switch on={prefs.keepCopies} />
          </button>
          {prefs.keepCopies && (
            <div className="flex items-center gap-3 border-t border-line px-3.5 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block text-[15px]">{t("자동 저장 개수")}</span>
                <span className="block text-xs break-keep text-muted" data-copy-count-note>
                  {count ? t("최근에 연 대화 {n}개를 보존합니다", { n: count }) : t("고정한 대화만 보존합니다")}
                </span>
              </span>
              <Stepper value={count} max={COPY_SESSIONS_MAX} label={t("자동 저장 개수")} onChange={setCount} />
            </div>
          )}
        </div>
        <p className="px-1 text-xs break-keep text-muted">
          {t("로그아웃하거나 비밀번호를 변경하면 삭제합니다. 노트북에 연결하지 못한 채 {time}이 지나면(로그인 만료 시점) 표시되지 않고 삭제됩니다.", { time: minutesText(idle) })}
        </p>
      </section>
      {prefs.keepCopies && (
        <section className="space-y-2" data-copy-list>
          <SectionTitle>{t("오프라인 저장 목록")}</SectionTitle>
          <div className="rounded-xl bg-surface">
            {Boolean(rows?.length) && (
              <div data-copy-rows>
                {rows!.map((r) => (
                  <ListRow
                    key={r.sessionId}
                    lead={
                      <span className="flex shrink-0" data-copy-item={r.sessionId} data-copy-pinned={r.pinned || undefined}>
                        {r.pinned ? <Icon.pin className="size-5 text-accent" /> : <span className="mx-[5px] size-2.5 rounded-full border border-line" />}
                      </span>
                    }
                    title={sessionTitle(r)}
                    detail={rowDetail(r)}
                    action={r.pinned ? t("고정 해제") : t("삭제")}
                    onAction={() => {
                      if (r.pinned) {
                        setCopyPinned({ id: r.sessionId }, false);
                        toast(t("고정을 해제했습니다"));
                      } else void forgetCopy(r.sessionId).then(() => toast(t("저장한 사본을 삭제했습니다")));
                    }}
                  />
                ))}
              </div>
            )}
            {rows?.length === 0 && (
              <div data-copy-held>
                <ListEmpty>{t("저장한 대화가 없습니다")}</ListEmpty>
              </div>
            )}
            {Boolean(saved.length) && (
              <div className="flex min-h-12 items-center gap-3 border-t border-line px-3.5 py-1.5 text-sm">
                <span className="min-w-0 flex-1 text-muted" data-copy-held>
                  {t("저장한 대화 {n}개 · {size}", { n: saved.length, size: sizeText(bytes) })}
                </span>
                <button onClick={() => forget(t("휴대폰에 저장한 대화를 삭제했습니다"))} className="min-h-11 shrink-0 px-2 font-medium text-danger" data-copy-forget>
                  {t("모두 삭제")}
                </button>
              </div>
            )}
          </div>
          <p className="px-1 text-xs break-keep text-pretty text-muted">
            {t("목록에서 세션을 길게 눌러 오프라인 저장을 켜면 자동 저장 개수와 따로 늘 보존하고 열 때마다 새로 저장합니다. {n}개까지 켤 수 있습니다.", { n: PIN_MAX })}
          </p>
        </section>
      )}
    </>
  );
}
