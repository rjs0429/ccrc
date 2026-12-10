import { useState } from "react";
import { ApiError, request } from "../../api.ts";
import { t } from "../../i18n/index.ts";
import { toast, WINDOW } from "../../state.ts";
import { Button } from "../ui.tsx";

// The terminal program runs another ccrc than the broker until it is restarted, which ends every terminal open. The
// restart asks once more first.
export function StaleBand({ version, onDone, className = "" }: { version?: string; onDone?: () => void; className?: string }) {
  const [sure, setSure] = useState(false);
  const quit = async () => {
    try {
      await request("POST", "/api/terminals/quit", { w: WINDOW });
      toast(t("터미널 프로그램을 종료했습니다. 새 터미널을 열면 ccrc 와 같은 판으로 다시 시작합니다."));
      onDone?.();
    } catch (e) {
      toast(e instanceof ApiError && e.body.error === "not_window" ? t("다른 창에서 사용하고 있습니다") : t("하지 못했습니다"));
    }
    setSure(false);
  };
  return (
    <div className={`rounded-xl border border-line p-3 text-[13px] ${className}`} data-term-stale>
      <p className="break-keep">{version ? t("터미널 프로그램이 ccrc 와 다른 판({version})입니다.", { version }) : t("터미널 프로그램이 ccrc 와 다른 판입니다.")}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {sure ? (
          <>
            <Button kind="danger" onClick={() => void quit()}>
              {t("열린 터미널을 모두 닫고 다시 시작")}
            </Button>
            <Button kind="ghost" onClick={() => setSure(false)}>
              {t("취소")}
            </Button>
          </>
        ) : (
          <Button onClick={() => setSure(true)}>{t("터미널 프로그램 다시 시작(열린 터미널이 닫힘)")}</Button>
        )}
      </div>
    </div>
  );
}
