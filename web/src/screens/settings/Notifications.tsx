import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { PushPrefs, TurnEndMode } from "../../../../broker/src/push/types.ts";
import { ApiError } from "../../api.ts";
import { setLine, useLines } from "../../components/frame/changes.ts";
import { ChangeLine, Shift, changedMark } from "../../components/frame/Frame.tsx";
import { Button, Icon, Skeleton, SkeletonBlock, SkeletonLine, SkeletonRows } from "../../components/ui.tsx";
import { k, t } from "../../i18n/index.ts";
import { relTime } from "../../labels.ts";
import { isIos, loadDevice, pushBlock, pushErrorText, savePrefs, sendTest, turnOff, turnOn, type PushBlock, type PushDevice } from "../../push.ts";
import { loggedOut, toast } from "../../state.ts";
import { onOffText } from "./common.tsx";

const BLOCKED: Record<PushBlock, string> = {
  insecure: k("HTTPS 주소로 접속해야 알림을 받을 수 있습니다."),
  ios_install:
    k("iPhone에서는 홈 화면에 추가한 앱에서만 알림을 받을 수 있습니다(iOS 16.4 이상). Safari 공유 버튼의 '홈 화면에 추가'로 앱을 만든 후 그 앱에서 켜세요."),
  ios_update: k("알림을 받으려면 iOS 16.4 이상이 필요합니다."),
  unsupported: k("이 브라우저는 푸시 알림을 지원하지 않습니다."),
};

const DELAYS: [number, string][] = [
  [0, k("즉시")],
  [30, k("30초 후")],
  [120, k("2분 후")],
];

const TURN_ENDS: [TurnEndMode, string, string][] = [
  ["remote", k("휴대폰에서 보낸 세션"), k("최근 2시간 안에 휴대폰에서 보내거나 답한 세션만 알립니다")],
  ["all", k("모든 세션"), k("VS Code에서 요청한 작업도 알립니다. 해당 작업은 위에서 선택한 시간만큼 기다렸다가 알립니다")],
  ["off", k("끔"), k("작업이 완료되어도 알리지 않습니다. 권한 요청과 질문은 그대로 알립니다")],
];

function Note({ children }: { children: ReactNode }) {
  return <p className="rounded-xl bg-surface p-3.5 text-sm text-muted">{children}</p>;
}

// A changed toggle's line goes under it, outside its button, with the undo.
function Toggle({ label, hint, on, line, onChange }: { label: string; hint: string; on: boolean; line?: ReactNode; onChange: (on: boolean) => void }) {
  return (
    <div data-line-for={label} data-changed={line ? "fresh" : undefined}>
      <button role="switch" aria-checked={on} onClick={() => onChange(!on)} className="flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left">
        <span className="min-w-0">
          <span className="block text-[15px]">{label}</span>
          <span className="block text-xs text-muted">{hint}</span>
        </span>
        <span className={`relative h-6 w-10 shrink-0 rounded-full transition-colors ${on ? "bg-accent" : "bg-surface-2"}`}>
          <span className={`absolute top-0.5 left-0 size-5 rounded-full bg-white shadow transition-transform ${on ? "translate-x-[18px]" : "translate-x-0.5"}`} />
        </span>
      </button>
      {line && <div className="-mt-2 px-3.5 pb-3">{line}</div>}
    </div>
  );
}

function TurnEndChoice({ value, line, onChange }: { value: TurnEndMode; line?: ReactNode; onChange: (mode: TurnEndMode) => void }) {
  const id = useId();
  return (
    <div className="space-y-2 px-3.5 py-3" data-line-for="push-turn-end" data-changed={line ? "fresh" : undefined}>
      <div>
        <div className="text-[15px]">{t("작업 완료 알림")}</div>
        {line ?? <div className="text-xs text-muted">{t("작업을 완료하거나 오류로 중지되면 알립니다")}</div>}
      </div>
      <div role="radiogroup" aria-label={t("작업 완료 알림")} className="space-y-0.5">
        {TURN_ENDS.map(([mode, label, hint]) => (
          <button
            key={mode}
            role="radio"
            aria-checked={value === mode}
            aria-label={mode === "remote" ? t("{label} (기본)", { label: t(label) }) : t(label)}
            aria-describedby={`${id}-${mode}`}
            onClick={() => onChange(mode)}
            className={`flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left ${value === mode ? "bg-accent-soft" : "active:bg-surface-2"}`}
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[15px]">
                {t(label)}
                {mode === "remote" && <span className="ml-1.5 text-xs text-muted">{t("기본")}</span>}
              </span>
              <span id={`${id}-${mode}`} className="block text-xs break-keep text-pretty text-muted">{t(hint)}</span>
            </span>
            <Icon.check className={`mt-0.5 size-4 shrink-0 text-accent ${value === mode ? "" : "invisible"}`} />
          </button>
        ))}
      </div>
    </div>
  );
}

function deviceName(device?: string): string {
  return device === "local" ? t("노트북") : (device ?? "");
}

// A new `round` reads the device's state again in place.
export function NotificationsSection({ round = 0 }: { round?: number }) {
  const [block] = useState(pushBlock);
  const [device, setDevice] = useState<PushDevice>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const saves = useRef(0);
  // The device as last shown or asked for, which a row's undo changes from whenever it is tapped.
  const latest = useRef(device);
  latest.current = device;
  const lines = useLines("push:");

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.status === 401) return loggedOut("expired");
    toast(pushErrorText(e));
  };

  useEffect(() => {
    if (block) return;
    let live = true;
    loadDevice().then(
      (d) => {
        if (!live) return;
        setDevice(d);
        setFailed(false);
      },
      (e) => {
        if (!live) return;
        setFailed(true);
        fail(e);
      },
    );
    return () => {
      live = false;
    };
  }, [block, round]);

  // The work starts in the same call, so turnOn asks for permission inside the tap.
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  let body: ReactNode;
  if (block) body = <Note>{t(BLOCKED[block])}</Note>;
  else if (failed) body = <Note>{t("알림 상태를 확인하지 못했습니다.")}</Note>;
  else if (!device)
    body = (
      <Skeleton className="space-y-2">
        <div className="rounded-xl bg-surface p-3.5">
          <SkeletonLine width="42%" />
          <SkeletonLine className="mt-1 text-xs" width="30%" />
        </div>
        <div className="divide-y divide-line rounded-xl bg-surface">
          <SkeletonRows count={3} row="flex items-center gap-3 px-3.5 py-3" trail={<SkeletonBlock className="h-7 w-12 shrink-0 rounded-full" />} />
        </div>
      </Skeleton>
    );
  else if (Notification.permission === "denied")
    body = (
      <Note>
        {isIos() ? t("알림 권한이 꺼져 있습니다. 설정 앱 → 알림 → ccrc에서 허용하세요.") : t("알림 권한이 꺼져 있습니다. 브라우저의 사이트 설정에서 알림을 허용하세요.")}
      </Note>
    );
  else if (!device.status.subscribed || !device.status.prefs)
    body = (
      <>
        <Note>{t("권한 요청이나 질문이 오거나, 보낸 작업이 완료되거나 중지되면 이 기기로 알립니다.")}</Note>
        <Button kind="primary" className="w-full" disabled={busy} onClick={() => void run(async () => setDevice(await turnOn(device)))}>
          {t("알림 켜기")}
        </Button>
      </>
    );
  else {
    const { prefs, lastSent, lastError } = device.status;
    // Shown at once; only the answer to the latest change is applied, since answers can arrive out of order. The changed
    // row shows it, with an undo that is a change of its own; a failure turns the row red.
    const update = (patch: Partial<PushPrefs>) => {
      const before = latest.current;
      if (!before?.status.prefs) return;
      const seq = ++saves.current;
      const [key] = Object.keys(patch) as (keyof PushPrefs)[];
      const was = before.status.prefs[key];
      latest.current = { ...before, status: { ...before.status, prefs: { ...before.status.prefs, ...patch } } };
      setDevice(latest.current);
      setLine(`push:${key}`, { state: "busy", before: was, after: patch[key] });
      savePrefs(before, patch).then(
        (saved) => {
          setLine(`push:${key}`, { state: "done", before: was, after: patch[key], undo: () => update({ [key]: was }) });
          if (seq === saves.current) setDevice((d) => d && { ...d, status: { ...d.status, prefs: saved } });
        },
        (e) => {
          if (seq === saves.current) setDevice(before);
          setLine(`push:${key}`, { state: "failed", retry: () => update(patch) });
          fail(e);
        },
      );
    };
    const lineOf = (key: keyof PushPrefs, words: (v: unknown) => string) => {
      const l = lines.get(key);
      return l && <ChangeLine line={l} text={<Shift before={words(l.before)} after={words(l.after)} />} />;
    };
    const delayText = (v: unknown) => t(DELAYS.find(([sec]) => sec === v)?.[1] ?? "") || String(v);
    const turnEndText = (v: unknown) => t(TURN_ENDS.find(([mode]) => mode === v)?.[1] ?? "") || String(v);
    const test = () =>
      void run(async () => {
        const error = await sendTest(device).then(
          () => undefined,
          (e: unknown) => e,
        );
        setDevice(await loadDevice());
        if (error) throw error;
        toast(t("테스트 알림을 보냈습니다"));
      });
    body = (
      <>
        <div className="rounded-xl bg-surface p-3.5 text-[15px]">
          <div>
            {t("알림 켜짐")} <span className="text-muted">· {deviceName(device.status.device)}</span>
          </div>
          {lastError ? (
            <div className="mt-1 text-xs text-danger">
              {t("마지막 전송 실패 ({status}) · {when}", { status: lastError.status || t("연결 안 됨"), when: relTime(lastError.at) })}
            </div>
          ) : lastSent ? (
            <div className="mt-1 text-xs text-muted">{t("마지막 전송 {when}", { when: relTime(lastSent) })}</div>
          ) : null}
        </div>
        <div className="divide-y divide-line rounded-xl bg-surface">
          <div className="space-y-2 px-3.5 py-3" data-line-for="push-delay" data-changed={changedMark(lines.get("vscodeDelaySec"))}>
            <div>
              <div className="text-[15px]">{t("VS Code 세션 알림")}</div>
              {lineOf("vscodeDelaySec", delayText) ?? <div className="text-xs text-muted">{t("노트북에서 먼저 답하거나 계속할 수 있게 기다렸다가 알립니다")}</div>}
            </div>
            <div role="radiogroup" aria-label={t("VS Code 세션 알림")} className="flex gap-1 rounded-xl bg-surface-2 p-1">
              {DELAYS.map(([sec, label]) => (
                <button
                  key={sec}
                  role="radio"
                  aria-checked={prefs.vscodeDelaySec === sec}
                  onClick={() => update({ vscodeDelaySec: sec })}
                  className={`flex-1 rounded-lg py-1.5 text-sm ${prefs.vscodeDelaySec === sec ? "bg-surface font-medium shadow-sm" : "text-muted"}`}
                >
                  {t(label)}
                </button>
              ))}
            </div>
          </div>
          <TurnEndChoice value={prefs.turnEnd} line={lineOf("turnEnd", turnEndText)} onChange={(turnEnd) => update({ turnEnd })} />
          <Toggle
            label={t("Claude가 보내는 알림")}
            hint={t("'끝나면 알려줘'처럼 Claude가 알릴 일이라고 판단하면 즉시 알립니다. 해당 작업의 완료 알림은 생략합니다")}
            on={prefs.claude}
            line={lineOf("claude", onOffText)}
            onChange={(on) => update({ claude: on })}
          />
          <Toggle
            label={t("도구 이름 표시")}
            hint={t("권한 요청 알림에 도구 이름을, 입력 요청 알림에 MCP 서버 이름을, 파일 알림에 보낸 파일 이름을, Claude가 보낸 알림에 그 내용을 함께 표시합니다. 잠금 화면에도 표시됩니다")}
            on={prefs.details}
            line={lineOf("details", onOffText)}
            onChange={(on) => update({ details: on })}
          />
        </div>
        <div className="flex gap-2">
          <Button className="flex-1" disabled={busy} onClick={test}>
            {t("테스트 알림 보내기")}
          </Button>
          <Button kind="danger" className="flex-1" disabled={busy} onClick={() => void run(async () => setDevice(await turnOff(device)))}>
            {t("알림 끄기")}
          </Button>
        </div>
      </>
    );
  }

  return (
    <section className="space-y-2">
      <div className="text-sm font-semibold text-muted">{t("알림")}</div>
      {body}
    </section>
  );
}
