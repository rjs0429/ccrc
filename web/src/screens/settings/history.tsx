import { useEffect, useState, type ReactNode } from "react";
import { restorable } from "../../../../broker/src/admin-protocol.ts";
import { api, ApiError, type FirstBackupPlan, type HistoryArea, type HistoryList, type HistoryView, type PasskeyMark } from "../../api.ts";
import { showBand } from "../../components/frame/changes.ts";
import { Shift } from "../../components/frame/Frame.tsx";
import { HistorySheet, type HistoryItem } from "../../components/frame/HistorySheet.tsx";
import { useStepUp } from "../../components/StepUp.tsx";
import { Button } from "../../components/ui.tsx";
import { k, t, tc } from "../../i18n/index.ts";
import { monthDay } from "../../i18n/format.ts";
import type { SettingsPage } from "../../nav.ts";
import { refreshOptions, useApp } from "../../state.ts";
import { claudeSaver, claudeShift, labelOf, markClaude } from "./ClaudeSettings.tsx";
import { REFUSED } from "./FileRoots.tsx";
import { passkeysChanged } from "./Passkeys.tsx";
import { readError, showError } from "./common.tsx";

// The history each settings page lists: Claude Code's keys, the VS Code switches, the file folders and passkeys.
const PAGES: Partial<Record<SettingsPage, { areas: HistoryArea[]; keep: (e: HistoryView) => boolean }>> = {
  claude: { areas: ["claude"], keep: () => true },
  alerts: { areas: ["ccrc"], keep: (e) => e.key !== "fileRoots" },
  account: { areas: ["ccrc", "passkey"], keep: (e) => e.area === "passkey" || e.key === "fileRoots" },
};

export const hasHistory = (page?: SettingsPage): boolean => Boolean(page && PAGES[page]);

const SWITCH: Record<string, string> = {
  vscodeArchive: k("VS Code 보관 표시"),
  continueAfterVscode: k("VS Code를 닫아도 턴 계속"),
};

const onOff = (v: unknown) => (v === true ? t("켬") : v === false ? t("끔") : t("기본값"));
const items = (e: HistoryView) => [...(e.added ?? []).map((x) => `+ ${x}`), ...(e.removed ?? []).map((x) => `− ${x}`)].join(" · ");

function titleOf(e: HistoryView): string {
  if (e.area === "claude") return labelOf(e.key);
  if (e.area === "passkey") return t("패스키 · {device}", { device: ((e.after ?? e.before) as PasskeyMark | undefined)?.device ?? "" });
  if (e.key === "fileRoots") return t("파일을 열 수 있는 폴더");
  return Object.hasOwn(SWITCH, e.key) ? t(SWITCH[e.key]) : e.key;
}

function changeOf(e: HistoryView, models: Parameters<typeof claudeShift>[3]): ReactNode {
  if (e.big) return t("값이 커서 기록하지 않았습니다");
  if (e.area === "passkey") return e.after ? t("등록") : t("삭제됨");
  if (e.added || e.removed) return items(e);
  if (e.area === "claude") return claudeShift(e.key, e.before, e.after, models);
  return <Shift before={onOff(e.before)} after={onOff(e.after)} />;
}

// The page's change history in its sheet. An undo of Claude Code's settings goes through the screen's saver, so its row
// shows it as any change; the others read the page again (onChanged). Putting back a removed folder may ask for a
// recent passkey.
export function SettingsHistory({ page, onChanged, onClose }: { page: SettingsPage; onChanged: () => void; onClose: () => void }) {
  const me = useApp((s) => s.me?.device);
  const models = useApp((s) => s.options?.models) ?? [];
  const { areas, keep } = PAGES[page]!;
  const [list, setList] = useState<HistoryList>();
  const [failed, setFailed] = useState<string>();
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState<string>();
  const [plan, setPlan] = useState<FirstBackupPlan | "none">();
  const stepUp = useStepUp();

  // A read that fails while nothing is listed says so in the list's place, with a retry.
  useEffect(() => {
    let live = true;
    const had = Boolean(list);
    setFailed(undefined);
    api.history(areas).then(
      (r) => live && setList(r),
      (e: unknown) => live && (had ? showError(e) : setFailed(readError(e))),
    );
    return () => {
      live = false;
    };
  }, [round]);

  const shown = list?.entries.filter(keep);
  const who = (e: HistoryView) => (e.laptop ? t("노트북에서 변경됨") : e.device === me ? t("이 기기") : e.device === "local" ? t("노트북") : (e.device ?? ""));
  const sheetItems: HistoryItem[] | undefined = shown?.map((e) => ({
    id: e.id,
    at: e.at,
    title: titleOf(e),
    who: who(e),
    laptop: e.laptop,
    text: (
      <>
        {e.undoes && <span className="text-muted">{t("되돌림")} · </span>}
        {e.first && <span className="text-muted">{t("첫 백업으로 복원")} · </span>}
        {changeOf(e, models)}
      </>
    ),
    state: e.state,
    note: e.area === "claude" && !restorable(e.key, e.before) ? t("이 화면에서 선택할 수 없는 값이라 되돌리지 않습니다") : undefined,
  }));

  const conflict = (e: HistoryView) => showBand({ tone: "warn", text: t("그동안 다른 곳에서 변경되어 되돌리지 않았습니다 · {label}", { label: titleOf(e) }) });

  const undo = async (id: string) => {
    const e = shown?.find((x) => x.id === id);
    if (!e || busy) return;
    setBusy(id);
    try {
      const saver = e.area === "claude" ? claudeSaver() : undefined;
      if (saver) {
        const r = await saver.undo(e.key, e.id, e.added || e.removed ? saver.value(e.key) : e.before);
        if (r?.t === "changed") conflict(e);
      } else {
        const what = e.removed?.length ? (
          <>
            <div className="text-xs text-muted">{t("복원할 폴더")}</div>
            <div className="font-mono text-sm break-all">{e.removed.join(", ")}</div>
          </>
        ) : undefined;
        const done = await stepUp.run(() => api.undoChange(id), what);
        if (done) {
          if (e.area === "passkey") passkeysChanged();
          else void refreshOptions();
          onChanged();
        }
      }
    } catch (err) {
      const reason = err instanceof ApiError ? String(err.body.reason) : "";
      if (err instanceof ApiError && err.status === 409) conflict(e);
      else
        showError(err, {
          config_unwritable: t("노트북에서 ccrc 설정 파일을 저장하지 못했습니다"),
          not_restorable: t("이 로그인에서 10분 안에 삭제한 패스키만 복원합니다"),
          ...(Object.hasOwn(REFUSED, reason) ? { refused: t(REFUSED[reason]) } : {}),
        });
    } finally {
      setBusy(undefined);
      setRound((n) => n + 1);
    }
  };

  const askFirst = () =>
    api.firstBackup().then(setPlan, (e: unknown) => {
      if (e instanceof ApiError && e.status === 404) setPlan("none");
      else showError(e, { not_json: t("첫 백업이 JSON 파일이 아니라 되돌릴 수 없습니다") });
    });

  const restoreFirst = async (p: FirstBackupPlan) => {
    setBusy("first");
    try {
      const r = await stepUp.run(() => api.restoreFirst(p.hash));
      if (!r) return;
      await claudeSaver()?.reload();
      for (const c of p.changes) {
        const entry = r.entries.find((x) => x.key === c.key);
        if (entry) markClaude({ key: c.key, before: c.before, after: c.after, entry });
      }
      setPlan(undefined);
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        showBand({ tone: "warn", text: t("그동안 설정 파일이 변경되었습니다. 다시 확인하세요") });
        setPlan(undefined);
        setRound((n) => n + 1);
      } else {
        const reason = e instanceof ApiError ? String(e.body.reason) : "";
        showError(e, Object.hasOwn(REFUSED, reason) ? { refused: t(REFUSED[reason]) } : {});
      }
    } finally {
      setBusy(undefined);
    }
  };

  const first = list?.firstBackup;
  const foot =
    page !== "claude" || !first ? undefined : plan && plan !== "none" ? (
      <div className="mt-1 space-y-2 rounded-xl border border-line p-3.5" data-first-backup-plan>
        <div className="text-[15px] font-medium">{t("첫 백업({date})으로 되돌립니다", { date: monthDay(new Date(plan.at)) })}</div>
        {plan.changes.length ? (
          <ul className="space-y-1 text-[13px]">
            {plan.changes.map((c) => (
              <li key={c.key} className="break-words">
                <span className="font-medium">{labelOf(c.key)}</span> · {claudeShift(c.key, c.before, c.after, models)}
              </li>
            ))}
          </ul>
        ) : plan.kept?.length ? null : (
          <p className="text-[13px] text-muted">{t("화면의 설정이 첫 백업과 같습니다")}</p>
        )}
        {plan.kept?.length ? (
          <p className="text-[13px] break-words text-muted" data-first-backup-kept>
            {t("이 화면에서 선택할 수 없는 값이라 그대로 둡니다 · {labels}", { labels: plan.kept.map(labelOf).join(", ") })}
          </p>
        ) : null}
        <p className="text-xs text-muted">{t("이 화면의 설정만 되돌리고 나머지 설정은 그대로 둡니다. 되돌린 내용도 기록됩니다.")}</p>
        <div className="flex gap-2">
          <Button className="flex-1" onClick={() => setPlan(undefined)}>
            {t("취소")}
          </Button>
          <Button kind="primary" className="flex-1" disabled={busy === "first" || !plan.changes.length} onClick={() => void restoreFirst(plan)}>
            {tc("undo", "되돌리기")}
          </Button>
        </div>
      </div>
    ) : (
      <Button className="mt-1 w-full" onClick={() => void askFirst()}>
        {t("첫 백업({date})으로 되돌리기…", { date: monthDay(new Date(first)) })}
      </Button>
    );

  const summary = list?.backups !== undefined && shown ? t("최근 {n}개 · 백업 {m}개", { n: shown.length, m: list.backups }) : undefined;

  return (
    <>
      <HistorySheet
        items={sheetItems}
        failed={failed}
        onRetry={() => setRound((n) => n + 1)}
        summary={summary}
        busy={busy}
        onUndo={(id) => void undo(id)}
        foot={foot}
        onClose={onClose}
      />
      {stepUp.sheet}
    </>
  );
}
