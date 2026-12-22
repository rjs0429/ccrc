import { useEffect, useState } from "react";
import type { RetryInfo } from "../../../broker/src/protocol.ts";
import { t } from "../i18n/index.ts";
import { retryText } from "./retryText.ts";
import { Spinner } from "./ui.tsx";

export function Working({ retry }: { retry?: RetryInfo }) {
  const [, redraw] = useState(0);
  const now = Date.now();
  const left = retry?.at !== undefined ? retry.at - now : 0;
  const wait = left <= 0 ? undefined : retry?.limit ? left : left % 1000 || 1000;
  useEffect(() => {
    if (wait === undefined) return;
    const timer = setTimeout(() => redraw((n) => n + 1), wait);
    return () => clearTimeout(timer);
  });
  return (
    <div className="flex items-center gap-2 text-sm text-muted">
      <Spinner className="size-3.5 shrink-0" />
      <span className="min-w-0 tabular-nums">{(retry && retryText(retry, now)) ?? t("작업 중…")}</span>
    </div>
  );
}
