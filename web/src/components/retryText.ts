import type { LimitType, RetryInfo } from "../../../broker/src/protocol.ts";
import { k, t } from "../i18n/index.ts";
import { dayClock, duration } from "../labels.ts";

const LIMIT_LABEL: Record<LimitType, string> = {
  five_hour: k("5시간 한도"),
  seven_day: k("주간 한도"),
  seven_day_opus: k("주간 Opus 한도"),
  seven_day_sonnet: k("주간 Sonnet 한도"),
  seven_day_overage_included: k("Fable 한도"),
  overage: k("사용 크레딧 한도"),
};

// Why the turn stands still and when it goes on; undefined once a wait for a usage limit is over.
export function retryText({ attempt, max, at, limit }: RetryInfo, now: number): string | undefined {
  if (limit) {
    if (at !== undefined && at <= now) return undefined;
    const when = limit.resetsAt ? ` · ${dayClock(limit.resetsAt, new Date(now))}` : "";
    return t("{limit} 초기화 대기 중{when}", { limit: t(limit.type ? LIMIT_LABEL[limit.type] : k("사용 한도")), when });
  }
  const tries = attempt && max && attempt <= max ? ` (${attempt}/${max})` : "";
  if (at === undefined || at <= now) return t("API 오류로 다시 시도하는 중{tries}…", { tries });
  return t("API 오류로 {time} 후 다시 시도{tries}", { time: duration(Math.ceil((at - now) / 1000) * 1000), tries });
}
