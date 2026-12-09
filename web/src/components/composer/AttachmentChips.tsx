import { t } from "../../i18n/index.ts";
import { sizeText } from "../../labels.ts";
import { watchFits } from "../../viewport.ts";
import { tokens } from "../sheets/Context.tsx";
import { Icon, Spinner } from "../ui.tsx";
import { LEVELS, MAX_MESSAGE_BYTES, tiles } from "./attachPlan.ts";
import { removeAttachment, useAttachLevel, type Attachment } from "./attachments.ts";

const MB = 1024 * 1024;

// What a message carries: its photos and the long side they went down to, its documents, its bytes of the most one
// message takes, and the tokens its photos come to.
function Totals({ scope, items }: { scope: string; items: Attachment[] }) {
  const level = useAttachLevel(scope);
  const photos = items.filter((a) => a.kind === "image");
  const docs = items.length - photos.length;
  const bytes = items.reduce((n, a) => n + (a.uploaded?.size ?? a.size ?? 0), 0);
  const tileSum = photos.reduce((n, a) => n + (a.px ? tiles(a.px) : 0), 0);
  const used = bytes < MB / 10 ? sizeText(bytes) : (bytes / MB).toFixed(1);
  const parts = [
    photos.length > 0 ? t("사진 {n}장", { n: photos.length }) : "",
    photos.length > 0 && level > 0 ? t("긴 변 {side}px", { side: LEVELS[level].side }) : "",
    docs > 0 ? t("문서 {n}개", { n: docs }) : "",
    `${used}/${MAX_MESSAGE_BYTES / MB}MB`,
    tileSum > 0 ? (docs > 0 ? t("사진 약 {tokens} 토큰", { tokens: tokens(tileSum) }) : t("약 {tokens} 토큰", { tokens: tokens(tileSum) })) : "",
  ];
  return (
    <div className="-mt-1 mb-2 px-0.5 text-[11px] text-muted tabular-nums" data-attach-totals data-bytes={bytes} data-tiles={tileSum} data-level={level}>
      {parts.filter(Boolean).join(" · ")}
    </div>
  );
}

export function AttachmentChips({ scope, items, locked }: { scope: string; items: Attachment[]; locked?: boolean }) {
  if (!items.length) return null;
  return (
    <>
      <div ref={watchFits} className="-mx-1 mb-2 flex gap-1.5 overflow-x-auto px-1">
        {items.map((a) => (
          <div key={a.key} className="flex h-10 max-w-44 shrink-0 items-center gap-1.5 rounded-lg bg-surface-2 p-1">
            {a.thumb ? (
              <img src={a.thumb} alt="" className="size-8 shrink-0 rounded-md object-cover" />
            ) : (
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-bg text-muted">
                <Icon.file className="size-4" />
              </span>
            )}
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-xs">{a.name}</span>
              <span className="flex items-center gap-1 text-[11px] text-muted">
                {a.uploaded ? (
                  sizeText(a.uploaded.size)
                ) : (
                  <>
                    <Spinner className="size-3" />
                    {Math.round(a.progress * 100)}%
                  </>
                )}
              </span>
            </span>
            {!locked && (
              <button onClick={() => removeAttachment(scope, a.key)} aria-label={t("첨부 빼기")} className="shrink-0 rounded-md p-1 text-muted">
                <Icon.x className="size-3.5" />
              </button>
            )}
          </div>
        ))}
      </div>
      <Totals scope={scope} items={items} />
    </>
  );
}
