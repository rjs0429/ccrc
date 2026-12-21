import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ITEM_SHOW, TRASH_DAYS, type ItemDone, type ItemSurvey, type ListEntry, type TrashItem, type TrashList } from "../../../../broker/src/protocol.ts";
import { newNameProblem } from "../../../../broker/src/sessions/item-name.ts";
import { ApiError, request } from "../../api.ts";
import { k, t, tc } from "../../i18n/index.ts";
import { baseName, relTime, shortPath, sizeText } from "../../labels.ts";
import { copyText } from "../clipboard.ts";
import type { Line } from "../frame/changes.ts";
import { ChangeLine, EmptyState } from "../frame/Frame.tsx";
import { Button, Choice, Icon, Sheet, Skeleton, SkeletonRows, Spinner } from "../ui.tsx";
import { RetryButton, retryable } from "./FileView.tsx";
import { NO_AUTOFILL } from "../../fields.ts";

export type Failure = { error: string; reason?: string };

export const failureOf = (e: unknown): Failure =>
  !(e instanceof ApiError)
    ? { error: "offline" }
    : { error: typeof e.body.error === "string" ? e.body.error : "failed", ...(typeof e.body.reason === "string" ? { reason: e.body.reason } : {}) };

const REFUSED: Record<string, string> = {
  secret: k("비밀 파일 이름이거나 비밀 파일을 포함한 폴더라 변경하지 않습니다."),
  git: k("git 이 사용하는 .git 은 휴대폰에서 변경하지 않습니다."),
  ccrc: k("ccrc 자신의 폴더는 휴대폰에서 변경하지 않습니다."),
  claude: k("Claude Code 설정은 휴대폰에서 변경하지 않습니다."),
  vscode: k("VS Code 설정은 휴대폰에서 변경하지 않습니다."),
  temp: k("임시 세션의 파일은 보기만 합니다."),
  permission: k("쓰기 권한이 없습니다."),
  root: k("파일을 여는 폴더와 그 위 폴더는 휴대폰에서 변경하지 않습니다."),
  repo: k("git 저장소 폴더는 휴대폰에서 삭제하거나 이름을 변경하지 않습니다."),
  mount: k("마운트 지점이거나 마운트 지점을 포함한 폴더는 휴대폰에서 변경하지 않습니다."),
};

const FAILED: Record<string, string> = {
  exists: k("같은 이름이 이미 있습니다."),
  invalid: k("사용할 수 없는 이름입니다."),
  not_found: k("찾을 수 없습니다. 그동안 이동되었거나 삭제되었을 수 있습니다."),
  denied: k("이 장소에서 열 수 없는 곳이라 변경하지 않습니다."),
  too_many: k("포함된 항목이 너무 많아 휴대폰에서 변경하지 않습니다."),
  cross_device: k("휴지통으로 이동할 수 없어 삭제하지 않았습니다."),
  offline: k("노트북에 연결되어 있어야 합니다."),
  step_up_required: k("홈 폴더는 패스키로 다시 확인해야 합니다."),
  unknown_session: k("세션을 찾을 수 없습니다."),
  folder_slow: k("세션 폴더가 응답하지 않습니다."),
  path_slow: k("폴더가 응답하지 않습니다."),
  too_deep: k("경로가 너무 깊어(128단계 초과) 휴대폰에서 변경하지 않습니다."),
};

export function failureText(f: Failure): string {
  if (f.error === "read_only") return f.reason && Object.hasOwn(REFUSED, f.reason) ? t(REFUSED[f.reason]) : t("변경할 수 없습니다.");
  return Object.hasOwn(FAILED, f.error) ? t(FAILED[f.error]) : t("하지 못했습니다.");
}

const PROBLEM: Record<string, string> = {
  slash: k("이름에 / 는 사용할 수 없습니다."),
  dots: k(". 이나 .. 는 이름으로 사용할 수 없습니다."),
  long: k("이름이 너무 깁니다."),
  unseen: k("이름에 줄바꿈이나 제어 문자는 사용할 수 없습니다."),
};

export const manage = {
  make: (api: string, folder: string, name: string, kind: "file" | "folder") => request<ItemDone>("POST", `${api}/files/new`, { folder, name, kind }),
  rename: (api: string, path: string, name: string) => request<ItemDone>("POST", `${api}/files/rename`, { path, name }),
  survey: (api: string, path: string) => request<ItemSurvey>("GET", `${api}/files/item?path=${encodeURIComponent(path)}`),
  remove: (api: string, path: string) => request<ItemDone>("POST", `${api}/files/delete`, { path }),
  trash: (api: string, home: boolean) => request<TrashList>("GET", `${api}/files/trash${home ? "?home=1" : ""}`),
  restore: (api: string, id: string) => request<ItemDone>("POST", `${api}/files/restore`, { id }),
};

const hold = (e: React.SyntheticEvent) => e.preventDefault();

// The name of a new file or folder (kinds: it offers both), or the new name of one: checked as it is typed, sent with
// Enter or the button, a refusal shown under the field. It opens within the tap that asked for it, so iOS raises the
// keyboard for its field.
export function NameSheet({
  title,
  initial = "",
  kinds,
  where,
  action,
  onSubmit,
  onClose,
}: {
  title: string;
  initial?: string;
  kinds?: boolean;
  where?: string;
  action: string;
  onSubmit: (name: string, kind: "file" | "folder") => Promise<Failure | undefined>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [kind, setKind] = useState<"file" | "folder">("file");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    const dot = initial.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, []);
  const problem = newNameProblem(value);
  const ready = !problem && value !== initial && !busy;
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError(undefined);
    const f = await onSubmit(value, kind);
    if (!f) return;
    setError(failureText(f));
    setBusy(false);
  };
  const note = error ?? (problem && problem !== "empty" ? t(PROBLEM[problem]) : where);
  return (
    <Sheet title={title} onClose={onClose}>
      {kinds && (
        <div className="mb-3 flex overflow-hidden rounded-lg border border-line text-sm" role="radiogroup" aria-label={t("만들 항목")} data-new-kind>
          {(["file", "folder"] as const).map((x) => (
            <button
              key={x}
              type="button"
              role="radio"
              aria-checked={kind === x}
              onMouseDown={hold}
              onClick={() => setKind(x)}
              className={`flex flex-1 items-center justify-center gap-1.5 py-2 ${kind === x ? "bg-accent-soft font-semibold" : "text-muted"}`}
              data-new-kind-choice={x}
            >
              {x === "file" ? <Icon.file className="size-4" /> : <Icon.folder className="size-4" />}
              {x === "file" ? t("파일") : tc("folder entry", "폴더")}
            </button>
          ))}
        </div>
      )}
      <input
        {...NO_AUTOFILL}
        ref={input}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setError(undefined);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
        }}
        aria-label={t("이름")}
        placeholder={kind === "folder" ? t("폴더 이름") : t("파일 이름")}
        enterKeyHint="done"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        className="w-full rounded-xl border border-line bg-bg px-3 py-2.5 font-mono text-[16px] outline-none focus:border-accent"
        data-name-input
      />
      <div className={`mt-2 min-h-4 px-1 text-xs break-all ${error || (problem && problem !== "empty") ? "text-danger" : "text-muted"}`} data-name-note>
        {note}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button onClick={onClose}>{t("취소")}</Button>
        <Button kind="primary" disabled={!ready} onClick={() => void submit()}>
          {busy ? <Spinner className="mx-auto size-5" /> : action}
        </Button>
      </div>
    </Sheet>
  );
}

// What a long press or a right click on a row offers. A row the phone keeps as it is (a folder files open from, a
// repository, a refused place) offers only to copy its path.
export function ItemMenu({ entry, path, onRename, onDelete, onHistory, onClose }: { entry: ListEntry; path: string; onRename: () => void; onDelete: () => void; onHistory: () => void; onClose: () => void }) {
  const open = !entry.fixed;
  return (
    <Sheet title={entry.name} onClose={onClose}>
      <div data-item-menu={entry.name}>
        {open && <Choice label={t("이름 변경")} hint={t("같은 폴더 안에서 변경합니다")} onClick={onRename} />}
        {open && (
          <Choice
            label={t("삭제")}
            hint={entry.dir && !entry.link ? t("포함된 항목과 함께 휴지통으로 이동합니다") : t("휴지통으로 이동합니다. {n}일 동안 복원할 수 있습니다", { n: TRASH_DAYS })}
            onClick={onDelete}
          />
        )}
        {open && !entry.dir && !entry.away && <Choice label={t("기록")} hint={t("ccrc 에서 저장하기 전의 판들")} onClick={onHistory} />}
        <Choice
          label={t("경로 복사")}
          onClick={() => {
            copyText(path, t("경로를 복사했습니다"));
            onClose();
          }}
        />
      </div>
    </Sheet>
  );
}

const countText = (s: Pick<ItemSurvey, "files" | "folders" | "more">): string =>
  s.more ? t("항목 {n}개 초과", { n: ITEM_SHOW.toLocaleString() }) : t("파일 {files}개 · 폴더 {folders}개", { files: s.files ?? 0, folders: s.folders ?? 0 });

// Asks before a folder goes to the trash with what it holds, counted as far as a quick look reaches.
export function DeleteFolderSheet({ api, path, run, onDelete, onClose }: { api: string; path: string; run: <T>(fn: () => Promise<T>) => Promise<T | undefined>; onDelete: () => void; onClose: () => void }) {
  const [survey, setSurvey] = useState<ItemSurvey>();
  const [error, setError] = useState<Failure>();
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    setError(undefined);
    run(() => manage.survey(api, path)).then(
      (s) => live && (s ? setSurvey(s) : onClose()),
      (e: unknown) => live && setError(failureOf(e)),
    );
    return () => {
      live = false;
    };
  }, [api, path, tries]);
  return (
    <Sheet title={t("폴더 삭제")} onClose={onClose}>
      <div data-delete-folder={baseName(path)}>
        <p className="text-[15px] break-words">{t("'{name}' 폴더를 포함된 항목과 함께 휴지통으로 이동합니다.", { name: baseName(path) })}</p>
        <p className={`mt-1 text-sm ${error ? "text-danger" : "text-muted"}`} data-delete-count>
          {error ? failureText(error) : survey ? countText(survey) : <Spinner className="inline size-4" />}
        </p>
        {error && retryable(error.error) && <RetryButton onClick={() => setTries((n) => n + 1)} />}
        <p className="mt-1 text-xs text-muted">{t("휴지통에서 {n}일 동안 복원할 수 있습니다.", { n: TRASH_DAYS })}</p>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Button onClick={onClose}>{t("취소")}</Button>
        <Button kind="danger" disabled={!survey} onClick={onDelete}>
          {t("삭제")}
        </Button>
      </div>
    </Sheet>
  );
}

function trashDetail(i: TrashItem): string {
  const left = Math.max(1, Math.ceil((i.at + TRASH_DAYS * 86_400_000 - Date.now()) / 86_400_000));
  return [
    shortPath(i.path.slice(0, i.path.lastIndexOf("/")) || "/"),
    i.kind === "folder" ? countText(i) : i.size !== undefined ? sizeText(i.size) : "",
    t("{when} 삭제", { when: relTime(i.at) }),
    t("{n}일 남음", { n: left }),
  ]
    .filter(Boolean)
    .join(" · ");
}

// The trash at a place: what was deleted where the place's rule opens now, newest first, each brought back with a tap.
// A device that has to confirm its passkey before the home folder opens is offered to, for what was deleted there.
export function TrashSheet({
  api,
  run,
  onRestored,
  onClose,
}: {
  api: string;
  run: <T>(fn: () => Promise<T>) => Promise<T | undefined>;
  onRestored: (done: ItemDone) => void;
  onClose: () => void;
}) {
  const [list, setList] = useState<TrashList>();
  // home: the failed read was the one that asked for the home folder's part too.
  const [error, setError] = useState<Failure & { home?: boolean }>();
  const [lines, setLines] = useState<Map<string, Line>>(new Map());
  const load = (home: boolean) =>
    run(() => manage.trash(api, home)).then(
      (l) => {
        if (l) setList(l);
        else if (!home) setError({ error: "step_up_required" });
      },
      (e: unknown) => setError({ ...failureOf(e), home }),
    );
  useEffect(() => {
    void load(false);
  }, [api]);
  const lineOf = (id: string, line?: Line) =>
    setLines((m) => {
      const n = new Map(m);
      if (line) n.set(id, line);
      else n.delete(id);
      return n;
    });
  const restore = async (i: TrashItem) => {
    lineOf(i.id, { state: "busy", what: t("복원 중") });
    try {
      const r = await run(() => manage.restore(api, i.id));
      if (!r) return lineOf(i.id);
      lineOf(i.id, { state: "done", what: r.name === baseName(i.path) ? t("복원됨") : t("이름이 있어 '{name}'(으)로 복원됨", { name: r.name }) });
      onRestored(r);
    } catch (e) {
      lineOf(i.id, { state: "failed", error: failureText(failureOf(e)) });
    }
  };
  return (
    <Sheet title={t("휴지통")} onClose={onClose}>
      <div data-trash-sheet>
        {!list && !error && (
          <Skeleton label={t("목록을 불러오는 중…")}>
            <SkeletonRows count={3} row="mb-2 flex items-center gap-3 rounded-xl bg-surface-2 px-3.5 py-3" />
          </Skeleton>
        )}
        {error && (
          <div className="px-1 text-sm" data-trash-failed={error.error}>
            <p className="text-danger">{failureText(error)}</p>
            {retryable(error.error) && (
              <RetryButton
                onClick={() => {
                  setError(undefined);
                  void load(Boolean(error.home));
                }}
              />
            )}
          </div>
        )}
        {list && !list.items.length && <EmptyState icon={<Icon.trash className="size-7" />} title={t("휴지통이 비었습니다")} />}
        {list && list.items.length > 0 && (
          <div className="space-y-2">
            {list.items.map((i) => {
              const line = lines.get(i.id);
              return (
                <div key={i.id} className="flex items-center gap-3 rounded-xl bg-surface-2 px-3.5 py-2.5" data-trash-item={baseName(i.path)}>
                  {i.kind === "folder" ? <Icon.folder className="size-5 shrink-0 text-muted" /> : <Icon.file className="size-5 shrink-0 text-muted" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px]">{baseName(i.path)}</span>
                    {line ? <ChangeLine line={line} /> : <span className="block text-xs break-all text-muted">{trashDetail(i)}</span>}
                  </span>
                  {(!line || line.state === "failed") && (
                    <button type="button" onClick={() => void restore(i)} className="min-h-11 shrink-0 rounded-lg px-2 text-sm font-medium text-accent" data-trash-restore>
                      {t("복원")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {list?.due && (
          <div className="mt-3 flex items-center gap-3 rounded-xl border border-line px-3.5 py-2.5 text-[13px]" data-trash-due>
            <span className="min-w-0 flex-1 text-muted">{t("홈 폴더에서 삭제한 항목은 패스키를 확인하면 표시됩니다.")}</span>
            <button type="button" onClick={() => void load(true)} className="min-h-11 shrink-0 px-1 font-medium text-accent" data-trash-due-check>
              {t("패스키로 다시 확인")}
            </button>
          </div>
        )}
        <p className="mt-3 px-1 text-xs break-keep text-pretty text-muted">
          {t("삭제한 항목은 {n}일 동안 보존한 후 비웁니다. 이 장소에서 열 수 있는 곳에서 삭제한 항목만 표시됩니다.", { n: TRASH_DAYS })}
        </p>
      </div>
    </Sheet>
  );
}

// A row's line of a change made on it, held in place with its undo; gone: the row was deleted and stays, muted, until
// the undo or the page changes.
export interface RowChange {
  line: Line;
  gone?: boolean;
}
