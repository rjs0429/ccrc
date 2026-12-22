import { useEffect, useRef, useState } from "react";
import { HISTORY_DAYS, HISTORY_MAX, type FileBase, type FileVersions, type VersionText, type VersionWhy } from "../../../../broker/src/protocol.ts";
import { ApiError, request } from "../../api.ts";
import { shortDateTime } from "../../i18n/format.ts";
import { k, t } from "../../i18n/index.ts";
import { sizeText } from "../../labels.ts";
import { EmptyState } from "../frame/Frame.tsx";
import { useStepUp } from "../StepUp.tsx";
import { Button, Icon, Sheet, Skeleton, SkeletonRows, Spinner } from "../ui.tsx";
import { RetryButton, retryable } from "./FileView.tsx";
import { failureOf, failureText, type Failure } from "./Manage.tsx";

const HEAD = "head";

const WHY: Record<VersionWhy, string> = {
  save: k("저장하기 전"),
  undo: k("저장을 되돌리기 전"),
  merge: k("병합 저장 전"),
  restore: k("기록에서 되돌리기 전"),
  apply: k("임시 세션 적용 전"),
};

const linesText = (n?: number): string => (n === undefined ? t("글이 아님") : n ? t("지금과 {n}줄 다름", { n }) : t("지금과 같음"));

interface Shown {
  id: string;
  title: string;
  size: number;
  text?: string;
  loading?: boolean;
  failed?: Failure;
}

// A file's history: the versions ccrc kept as it saved over the file, newest first, and what git holds at HEAD for a
// file it tracks; each opens read-only, and puts that version back over the file as a save does, over the base the
// list read. What it replaced joins the history too.
export function VersionsSheet({ api, path, name, onRestored, onClose }: { api: string; path: string; name: string; onRestored: (text: string, base: FileBase) => void; onClose: () => void }) {
  const stepUp = useStepUp();
  const [list, setList] = useState<FileVersions>();
  const [error, setError] = useState<Failure>();
  const [shown, setShown] = useState<Shown>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const q = `path=${encodeURIComponent(path)}`;
  const what = t("홈 폴더 파일의 기록 보기");

  const load = () =>
    stepUp.run(() => request<FileVersions>("GET", `${api}/file/history?${q}`), what).then(
      (l) => (l ? setList(l) : setError({ error: "step_up_required" })),
      (e: unknown) => setError(failureOf(e)),
    );
  useEffect(() => {
    void load();
  }, [api, path]);

  // Only the latest read of a version fills its panel.
  const asked = useRef(0);
  const show = (id: string, title: string, size: number) => {
    const n = ++asked.current;
    setFailed(undefined);
    setShown({ id, title, size, loading: true });
    stepUp.run(() => request<VersionText>("GET", `${api}/file/history/version?${q}&id=${encodeURIComponent(id)}`), what).then(
      (v) => n === asked.current && setShown((s) => (s?.id !== id ? s : v ? { id, title, size: v.size, text: v.text } : { id, title, size, failed: { error: "step_up_required" } })),
      (e: unknown) => n === asked.current && setShown((s) => (s?.id === id ? { id, title, size, failed: failureOf(e) } : s)),
    );
  };

  const restore = async () => {
    if (!list || !shown || shown.text === undefined) return;
    setBusy(true);
    setFailed(undefined);
    try {
      const r = await stepUp.run(
        () => request<{ base: FileBase; text: string }>("POST", `${api}/file/history/restore`, { path, id: shown.id, base: list.base.sha256 }),
        t("홈 폴더 파일 되돌리기"),
      );
      if (!r) return setBusy(false);
      onRestored(r.text, r.base);
      onClose();
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiError && e.status === 409 && e.body.error === "changed") {
        setShown(undefined);
        setFailed(t("그동안 파일이 변경되었습니다. 목록을 다시 읽었으니 다시 선택하세요."));
        void load();
      } else setFailed(failureText(failureOf(e)));
    }
  };

  const row = (id: string, title: string, detail: string, size: number) => (
    <button
      key={id}
      type="button"
      onClick={() => show(id, title, size)}
      className="flex min-h-12 w-full items-center gap-3 rounded-xl bg-surface-2 px-3.5 py-2.5 text-left enabled:active:bg-line"
      data-version={id}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium">{title}</span>
        <span className="block text-xs break-words text-muted">{detail}</span>
      </span>
      <Icon.chevronRight className="size-4 shrink-0 text-muted" />
    </button>
  );

  return (
    <>
      <Sheet title={shown ? undefined : t("기록 · {name}", { name })} onClose={onClose}>
        {shown ? (
          <div data-version-shown={shown.id}>
            <div className="mb-2 flex items-center gap-1">
              <button type="button" onClick={() => setShown(undefined)} aria-label={t("기록 목록")} className="-ml-2 rounded-lg p-2" data-version-back>
                <Icon.back />
              </button>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">{shown.title}</div>
                <div className="text-xs text-muted">{sizeText(shown.size)}</div>
              </div>
            </div>
            {shown.loading ? (
              <div className="flex justify-center py-8 text-muted">
                <Spinner className="size-6" />
              </div>
            ) : shown.failed ? (
              <div className="px-1 py-4 text-sm" data-version-failed={shown.failed.error}>
                <p className="text-danger">{failureText(shown.failed)}</p>
                {retryable(shown.failed.error) && <RetryButton onClick={() => show(shown.id, shown.title, shown.size)} />}
              </div>
            ) : shown.text === undefined ? (
              <p className="px-1 py-4 text-sm text-muted">{t("글로 볼 수 없는 판이라 되돌릴 수 없습니다.")}</p>
            ) : (
              <pre className="selectable max-h-[50vh] overflow-auto rounded-xl bg-surface-2 p-3 font-mono text-[12.5px] leading-5 break-all whitespace-pre-wrap" data-version-text>
                {shown.text || " "}
              </pre>
            )}
            {failed && <p className="mt-2 px-1 text-xs text-danger" role="alert">{failed}</p>}
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Button onClick={() => setShown(undefined)}>{t("뒤로")}</Button>
              <Button kind="primary" disabled={busy || shown.loading || shown.text === undefined} onClick={() => void restore()}>
                {busy ? <Spinner className="mx-auto size-5" /> : t("이 판으로 되돌리기")}
              </Button>
            </div>
          </div>
        ) : (
          <div data-versions>
            {!list && !error && (
              <Skeleton label={t("기록을 불러오는 중…")}>
                <SkeletonRows count={3} row="mb-2 flex items-center gap-3 rounded-xl bg-surface-2 px-3.5 py-3" />
              </Skeleton>
            )}
            {error && (
              <div className="px-1 text-sm" data-versions-failed={error.error}>
                <p className="text-danger">{failureText(error)}</p>
                {retryable(error.error) && (
                  <RetryButton
                    onClick={() => {
                      setError(undefined);
                      void load();
                    }}
                  />
                )}
              </div>
            )}
            {failed && <p className="mb-2 px-1 text-xs text-danger" role="alert">{failed}</p>}
            {list && (
              <div className="space-y-2">
                {list.head && row(HEAD, t("커밋한 판(HEAD)"), [sizeText(list.head.size), linesText(list.head.lines)].join(" · "), list.head.size)}
                {list.versions.map((v) => row(v.id, shortDateTime(new Date(v.at)), [t(WHY[v.why]), sizeText(v.size), linesText(v.lines)].filter(Boolean).join(" · "), v.size))}
              </div>
            )}
            {list && !list.versions.length && !list.head && <EmptyState icon={<Icon.history className="size-7" />} title={t("기록이 없습니다")} />}
            <p className="mt-3 px-1 text-xs break-keep text-pretty text-muted">
              {t("ccrc 에서 저장할 때마다 이전 내용이 보존됩니다. 파일마다 {max}개, {days}일까지 유지합니다.", { max: HISTORY_MAX, days: HISTORY_DAYS })}
            </p>
          </div>
        )}
      </Sheet>
      {stepUp.sheet}
    </>
  );
}
