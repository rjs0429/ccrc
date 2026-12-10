import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "../api.ts";
import { t } from "../i18n/index.ts";
import { OPTIONS_MS, assertPasskey, confirmFailure, passkeysSupported } from "../passkey.ts";
import { AddPasskey, passkeysChanged } from "../screens/settings/Passkeys.tsx";
import { meAgain } from "../state.ts";
import { Button, Sheet, Spinner } from "./ui.tsx";

type Ready = { at: number; options?: Record<string, unknown>; enroll: boolean };

export const isStepUp = (e: unknown): boolean => e instanceof ApiError && e.status === 403 && e.body.error === "step_up_required";

// What the broker does only for a device that confirmed its login with a passkey lately: run(fn, what) does fn, and on
// "step_up_required" asks for the passkey in a sheet that shows `what` is about to be done, then does fn again. It
// gives fn's result, or undefined when the sheet was closed. Render `sheet` where the caller is.
export function useStepUp(): { run: <T>(fn: () => Promise<T>, what?: ReactNode) => Promise<T | undefined>; sheet: ReactNode } {
  const [asking, setAsking] = useState<{ done: (ok: boolean) => void; what?: ReactNode }>();
  const run = useCallback(async <T,>(fn: () => Promise<T>, what?: ReactNode): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (e) {
      if (!isStepUp(e)) throw e;
    }
    const ok = await new Promise<boolean>((done) => setAsking({ done, what }));
    setAsking(undefined);
    return ok ? fn() : undefined;
  }, []);
  return { run, sheet: asking ? <StepUpSheet what={asking.what} onDone={() => asking.done(true)} onClose={() => asking.done(false)} /> : null };
}

// The passkey's challenge is asked for when the sheet opens, so the tap calls WebAuthn at once, as Safari asks. A device
// without a passkey of its own registers one, which confirms it too. Either confirms the login, which the phone's copy
// of it follows, as the page's passkey list does a new passkey.
function StepUpSheet({ what, onDone, onClose }: { what?: ReactNode; onDone: () => void; onClose: () => void }) {
  const [ready, setReady] = useState<Ready>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let live = true;
    api.stepUpOptions().then(
      (r) => {
        if (!live) return;
        if (r.fresh) return onDone();
        setReady({ at: Date.now(), options: r.options, enroll: Boolean(r.enroll) });
      },
      (e: unknown) => live && setError(confirmFailure(e)),
    );
    return () => {
      live = false;
    };
  }, [round]);

  const again = () => {
    setReady(undefined);
    setRound((r) => r + 1);
  };

  const confirm = async () => {
    setError(undefined);
    if (!ready?.options || Date.now() - ready.at > OPTIONS_MS) return again();
    setBusy(true);
    try {
      await api.stepUp(await assertPasskey(ready.options));
      void api.me().then(meAgain, () => {});
      onDone();
    } catch (e) {
      setError(confirmFailure(e));
      again();
    } finally {
      setBusy(false);
    }
  };

  const supported = passkeysSupported();
  const enrollOnly = Boolean(ready && !ready.options);
  return (
    <Sheet title={t("패스키로 다시 확인")} onClose={onClose}>
      {adding ? (
        <AddPasskey
          onAdded={() => {
            passkeysChanged();
            onDone();
          }}
        />
      ) : (
        <div className="space-y-3 px-1" data-step-up={enrollOnly ? "enroll" : ready ? "ready" : "loading"}>
          {what && (
            <div className="rounded-xl bg-surface-2 px-3 py-2.5" data-step-up-what>
              {what}
            </div>
          )}
          <p className="text-[15px]">
            {enrollOnly
              ? t(
                  "이 작업은 최근에 패스키로 확인한 기기에서만 가능합니다. 이 기기에는 패스키가 없으니 비밀번호와 Face ID로 등록하세요. 등록하면 즉시 계속됩니다.",
                )
              : t("이 작업은 최근에 패스키로 확인한 기기에서만 가능합니다. Face ID(또는 이 기기의 암호)로 확인하세요.")}
          </p>
          {!supported && <p className="rounded-xl bg-surface-2 px-3 py-2.5 text-sm">{t("이 브라우저는 패스키를 지원하지 않습니다.")}</p>}
          {error && (
            <div className="text-sm text-danger" data-step-up-error>
              {error}
            </div>
          )}
          {!enrollOnly && (
            <Button kind="primary" className="w-full" disabled={busy || !supported || (!ready && !error)} onClick={() => void confirm()}>
              {busy ? (
                <span className="inline-flex items-center gap-2">
                  <Spinner className="size-4" /> {t("확인 중…")}
                </span>
              ) : ready ? (
                t("패스키로 확인")
              ) : error ? (
                t("다시 시도")
              ) : (
                t("준비 중…")
              )}
            </Button>
          )}
          {ready?.enroll && (
            <Button kind={enrollOnly ? "primary" : "secondary"} className="w-full" disabled={busy || !supported} onClick={() => setAdding(true)}>
              {t("이 기기에 패스키 등록")}
            </Button>
          )}
        </div>
      )}
    </Sheet>
  );
}
