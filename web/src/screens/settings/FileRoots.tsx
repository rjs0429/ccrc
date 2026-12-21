import { useEffect, useRef, useState } from "react";
import { api, ApiError, type FileRootList, type FileRootView, type HistoryEntry } from "../../api.ts";
import { setLine, showBand, useLines } from "../../components/frame/changes.ts";
import { Failed } from "../../components/sheets/parts.tsx";
import { useStepUp } from "../../components/StepUp.tsx";
import { Button, Icon, Skeleton, SkeletonRows, Spinner } from "../../components/ui.tsx";
import { k, t } from "../../i18n/index.ts";
import { baseName, shortPath } from "../../labels.ts";
import { nav } from "../../nav.ts";
import { toast, useApp } from "../../state.ts";
import { ListEmpty, ListRow, SectionTitle, readError, showError } from "./common.tsx";
import { NO_AUTOFILL } from "../../fields.ts";

// Why the broker refuses a folder, said under the entry line.
export const REFUSED: Record<string, string> = {
  relative: k("/로 시작하는 절대 경로나 ~/로 입력하세요"),
  root: k("/ 전체는 추가할 수 없습니다"),
  home: k("홈 폴더 전체는 추가할 수 없습니다"),
  holds_home: k("홈 폴더를 담은 폴더는 추가할 수 없습니다"),
  claude: k("Claude Code 폴더와 그 안, 그것을 담은 폴더는 추가할 수 없습니다"),
  ccrc: k("ccrc의 설정·상태·데이터 폴더와 그 안, 그것을 담은 폴더는 추가할 수 없습니다"),
  secret: k("비밀 파일을 두는 폴더는 추가할 수 없습니다"),
  missing: k("노트북에 해당 폴더가 없습니다"),
  not_folder: k("폴더가 아닙니다"),
  slow: k("폴더가 응답하지 않습니다"),
  already: k("이미 목록에 있습니다"),
};

// Why the broker leaves out an entry config.json holds, said in its row; by the path as written, or by the folder a
// link in it leads to.
const UNUSED: Record<string, string> = {
  relative: k("절대 경로가 아님"),
  root: k("홈 폴더 포함"),
  home: k("홈 폴더 포함"),
  holds_home: k("홈 폴더 포함"),
  claude: k("Claude Code 폴더"),
  ccrc: k("ccrc 폴더"),
  secret: k("비밀 폴더"),
};
const UNUSED_BY_LINK: Record<string, string> = {
  root: k("링크가 홈 폴더를 담은 폴더로 이어짐"),
  home: k("링크가 홈 폴더로 이어짐"),
  holds_home: k("링크가 홈 폴더를 담은 폴더로 이어짐"),
  claude: k("링크가 Claude Code 폴더로 이어짐"),
  ccrc: k("링크가 ccrc 폴더로 이어짐"),
  secret: k("링크가 비밀 폴더로 이어짐"),
};

const FAILURE: Record<string, string> = {
  config_unreadable: k("노트북의 ccrc 설정 파일을 읽지 못해 변경하지 않았습니다. 노트북에서 config.json을 확인하세요"),
  config_unwritable: k("노트북의 ccrc 설정 파일을 저장하지 못했습니다"),
};

const typedAbsolute = (s: string) => s === "~" || s.startsWith("/") || s.startsWith("~/");

// A folder the file viewer could not open, for the entry line of the settings it opens.
let proposed: string | undefined;

export function proposeFileRoot(folder: string): void {
  proposed = folder;
  nav.open({ name: "settings", page: "account" });
}

// The folders every session's file viewer opens besides the session's own, as config.json holds them. Adding one from
// a remote device asks for a recent passkey (useStepUp); removing never does.
export function FileRootsSection({ again = 0 }: { again?: number }) {
  const [list, setList] = useState<FileRootList>();
  const [failed, setFailed] = useState<string>();
  const [tries, setTries] = useState(0);
  // A folder goes into the line as the laptop names it: ~ is the laptop's home, which shortPath only guesses at.
  const [offered] = useState(() => {
    const p = proposed;
    proposed = undefined;
    return p;
  });
  const [text, setText] = useState(offered ?? "");
  const [refused, setRefused] = useState<string>();
  const [busy, setBusy] = useState(false);
  const stepUp = useStepUp();
  const [gone, setGone] = useState<FileRootView[]>([]);
  const lines = useLines("root:");
  const section = useRef<HTMLElement>(null);
  const reason = useRef<HTMLDivElement>(null);
  const roots = useApp((s) => s.options?.fileRoots);

  // A read that fails while nothing is shown says so in the list's place, with a retry.
  useEffect(() => {
    let live = true;
    const shown = Boolean(list);
    setFailed(undefined);
    api.fileRoots().then(
      (r) => live && setList(r),
      (e: unknown) => live && (shown ? showError(e) : setFailed(readError(e))),
    );
    return () => {
      live = false;
    };
  }, [again, roots, tries]);

  useEffect(() => {
    if (text) section.current?.scrollIntoView({ block: "center" });
  }, []);

  // The reason shows under the line, which the keyboard may have pushed to the bottom of what is visible.
  useEffect(() => {
    if (refused) reason.current?.scrollIntoView({ block: "nearest" });
  }, [refused]);

  const suggestions = list?.suggested ?? [];
  const rows = list ? [...list.roots, ...gone.filter((g) => lines.has(g.entry) && !list.roots.some((r) => r.entry === g.entry))] : [];

  const add = async () => {
    const entry = text.trim();
    if (!entry || busy) return;
    if (!typedAbsolute(entry)) return setRefused("relative");
    setBusy(true);
    setRefused(undefined);
    try {
      const r = await stepUp.run(
        () => api.changeFileRoots({ add: entry }),
        <>
          <div className="text-xs text-muted">{t("추가할 폴더")}</div>
          <div className="font-mono text-sm break-all">{entry}</div>
        </>,
      );
      if (r) {
        setList(r);
        setText("");
        const made = r.entries?.[0];
        const at = made?.added?.[0];
        if (at) setLine(`root:${at}`, { state: "done", what: t("추가됨"), undo: () => takeBack(at, made) });
        if (entry === offered) toast(t("추가했습니다. 대화에서 그 링크를 다시 누르면 열립니다"));
      }
    } catch (e) {
      if (e instanceof ApiError && e.body.error === "refused") setRefused(String(e.body.reason));
      else showError(e, FAILURE);
    } finally {
      setBusy(false);
    }
  };

  // Takes a change back in its row: an added folder goes, a removed one comes back with every entry the removal took,
  // after a recent passkey on a remote device. The row then shows the list as it is.
  const takeBack = async (at: string, made: HistoryEntry) => {
    const id = `root:${at}`;
    const what = made.removed?.length ? t("제거됨") : t("추가됨");
    setLine(id, { state: "busy", what });
    try {
      const done = await stepUp.run(
        () => api.undoChange(made.id),
        made.removed?.length ? (
          <>
            <div className="text-xs text-muted">{t("복원할 폴더")}</div>
            <div className="font-mono text-sm break-all">{made.removed.join(", ")}</div>
          </>
        ) : undefined,
      );
      if (!done) return setLine(id, { state: "done", what, undo: () => takeBack(at, made) });
      setLine(id);
      setGone((g) => g.filter((x) => x.entry !== at));
      setList(await api.fileRoots().catch(() => list));
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setLine(id, { state: "conflict", error: t("그동안 다른 곳에서 변경된 값을 그대로 둡니다") });
        showBand({ tone: "warn", text: t("그동안 다른 곳에서 변경되어 되돌리지 않았습니다 · {label}", { label: t("파일을 열 수 있는 폴더") }) });
        setList(await api.fileRoots().catch(() => list));
      } else if (e instanceof ApiError && e.body.error === "refused") {
        setLine(id, { state: "failed", what, error: Object.hasOwn(REFUSED, String(e.body.reason)) ? t(REFUSED[String(e.body.reason)]) : String(e.body.reason) });
      } else {
        setLine(id, { state: "failed", what, retry: () => void takeBack(at, made) });
        showError(e, FAILURE);
      }
    }
  };

  const remove = async (r: FileRootView) => {
    try {
      const next = await api.changeFileRoots({ remove: r.entry });
      const made = next.entries?.[0];
      setGone((g) => [...g.filter((x) => x.entry !== r.entry), r]);
      setLine(`root:${r.entry}`, { state: "done", what: t("제거됨"), undo: made && (() => void takeBack(r.entry, made)) });
      setList(next);
    } catch (e) {
      if (e instanceof ApiError && e.body.error === "not_listed") setList(await api.fileRoots().catch(() => list));
      else showError(e, FAILURE);
    }
  };

  const detail = (r: FileRootView) => {
    const where = shortPath(r.path ?? r.entry);
    if (r.missing) return t("노트북에 없는 폴더 · {where}", { where });
    if (r.slow) return t("응답하지 않는 폴더 · {where}", { where });
    if (!r.unused) return where;
    const texts = r.byLink ? UNUSED_BY_LINK : UNUSED;
    return t("사용하지 않음 · {why} · {where}", { why: Object.hasOwn(texts, r.unused) ? t(texts[r.unused]) : r.unused, where });
  };

  return (
    <section ref={section} className="space-y-2" data-file-roots>
      <SectionTitle>{t("파일을 열 수 있는 폴더")}</SectionTitle>
      {!list && failed ? (
        <Failed text={failed} onRetry={() => setTries((n) => n + 1)} />
      ) : (
        <div className="rounded-xl bg-surface">
          {!list ? (
            <Skeleton>
              <SkeletonRows count={1} row="flex items-center gap-3 px-3.5 py-2.5" />
            </Skeleton>
          ) : rows.length ? (
            rows.map((r) => (
              <ListRow
                key={r.entry}
                data-file-root={r.path ?? r.entry}
                lead={<Icon.folder className="size-5 shrink-0 text-muted" />}
                title={baseName(r.path ?? r.entry)}
                detail={detail(r)}
                wrap={Boolean(r.unused || r.missing || r.slow)}
                line={lines.get(r.entry)}
                action={t("제거")}
                onAction={() => void remove(r)}
              />
            ))
          ) : (
            <ListEmpty>{t("추가한 폴더가 없습니다")}</ListEmpty>
          )}
        </div>
      )}
      <form
        className="flex gap-2"
        data-file-root-add
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          {...NO_AUTOFILL}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setRefused(undefined);
          }}
          placeholder="~/work/outputs"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          aria-label={t("추가할 폴더 경로")}
          aria-invalid={Boolean(refused)}
          aria-describedby={refused ? "file-root-refused" : undefined}
          className={`min-w-0 flex-1 rounded-xl border bg-surface px-3 py-2.5 font-mono text-[16px] outline-none ${refused ? "border-danger" : "border-line focus:border-accent"}`}
        />
        <Button kind="primary" disabled={busy || !text.trim()}>
          {busy ? <Spinner className="size-4" /> : t("추가")}
        </Button>
      </form>
      {refused && (
        <div ref={reason} id="file-root-refused" className="px-1 text-xs text-danger" data-file-root-refused={refused}>
          {Object.hasOwn(REFUSED, refused) ? t(REFUSED[refused]) : refused}
        </div>
      )}
      {suggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-1" data-file-root-suggestions>
          <span className="text-xs text-muted">{t("최근 세션 폴더")}</span>
          {suggestions.map((f) => (
            <button
              key={f}
              type="button"
              title={f}
              onClick={() => {
                setText(f);
                setRefused(undefined);
              }}
              className="flex max-w-full items-baseline gap-1.5 overflow-hidden rounded-full border border-line px-3 py-1 text-[13px]"
            >
              <span className="max-w-full shrink-0 truncate">{baseName(f)}</span>
              <span className="min-w-0 truncate font-mono text-muted">{shortPath(f.slice(0, f.lastIndexOf("/")) || "/")}</span>
            </button>
          ))}
        </div>
      )}
      <p className="px-1 text-xs break-keep text-pretty text-muted">
        {list?.local || list?.stepUpMinutes === undefined
          ? t("파일 보기는 세션 폴더와 Claude Code의 추가 폴더 외에 이 폴더들의 파일도 엽니다. 비밀 파일은 어디서든 열지 않습니다.")
          : t("파일 보기는 세션 폴더와 Claude Code의 추가 폴더 외에 이 폴더들의 파일도 엽니다. 비밀 파일은 어디서든 열지 않습니다. 추가할 때는 {minutes}분 안에 패스키로 확인한 적이 없으면 다시 확인합니다.", {
              minutes: list.stepUpMinutes,
            })}
      </p>
      {stepUp.sheet}
    </section>
  );
}
