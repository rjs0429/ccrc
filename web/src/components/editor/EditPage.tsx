import { useEffect, useRef, useState } from "react";
import type { FileBase, FileChange, FileChangedReply, FileEdit } from "../../../../broker/src/protocol.ts";
import { merge3 } from "../../../../broker/src/sessions/diff3.ts";
import { ApiError, request } from "../../api.ts";
import { k, t } from "../../i18n/index.ts";
import { copyText } from "../clipboard.ts";
import type { Line } from "../frame/changes.ts";
import { ChangeLine } from "../frame/Frame.tsx";
import { ToolScroll } from "../frame/ToolFrame.tsx";
import { retryable, shown } from "../files/FileView.tsx";
import { VersionsSheet } from "../files/History.tsx";
import { KeyStrip, type StripKey } from "../KeyStrip.tsx";
import { useStepUp } from "../StepUp.tsx";
import { Button, Icon, Row, Sheet, Spinner } from "../ui.tsx";
import { CodeEditor, PlainEditor } from "./Editors.tsx";
import type { EditorHandle, EditorProps, Move } from "./handle.ts";
import { Merge, type Merging } from "./Merge.tsx";
import { bufferKey, bufferOf, chooseSimple, dirty, keepBuffer, onLeave, simpleChosen, type Buffer } from "./store.ts";
import { watchFile } from "./watch.ts";

// A save of up to the largest file the editor takes, over a slow phone line.
const SAVE_MS = 60_000;

type Failure = { error: string; reason?: string };

const OPEN_ERROR: Record<string, string> = {
  not_found: k("파일을 찾을 수 없습니다."),
  denied: k("작업 폴더 밖이거나 비밀 파일이라 수정할 수 없습니다."),
  too_large: k("1MB가 넘는 파일은 수정할 수 없습니다."),
  not_text: k("UTF-8 글이 아니라 수정할 수 없습니다."),
  invalid: k("파일 링크가 아닙니다."),
  unknown_session: k("세션을 찾을 수 없습니다."),
  folder_slow: k("세션 폴더가 응답하지 않습니다."),
  path_slow: k("폴더가 응답하지 않습니다."),
  too_deep: k("경로가 너무 깊어(128단계 초과) 수정할 수 없습니다."),
  offline: k("노트북에 연결되어 있어야 수정할 수 있습니다."),
  step_up_required: k("홈 폴더의 파일은 패스키로 다시 확인해야 수정할 수 있습니다."),
};

const READ_ONLY: Record<string, string> = {
  git: k(".git 폴더 안의 파일은 수정하지 않습니다."),
  ccrc: k("ccrc 자신의 설정·상태·설치 파일은 수정하지 않습니다."),
  claude: k("Claude Code 설정 파일은 휴대폰에서 수정하지 않습니다."),
  vscode: k("VS Code 설정 파일은 휴대폰에서 수정하지 않습니다."),
  temp: k("임시 세션의 파일은 보기만 합니다."),
  permission: k("쓰기 권한이 없어 수정할 수 없습니다."),
};

function errorText(f: Failure): string {
  if (f.error === "read_only") return f.reason && Object.hasOwn(READ_ONLY, f.reason) ? t(READ_ONLY[f.reason]) : t("이 파일은 수정할 수 없습니다.");
  return Object.hasOwn(OPEN_ERROR, f.error) ? t(OPEN_ERROR[f.error]) : t("파일을 읽지 못했습니다.");
}

const saveErrorText = (f: Failure): string => (f.error === "offline" ? t("연결이 끊겨 저장하지 못했습니다") : f.error === "failed" ? t("저장하지 못했습니다") : errorText(f));

const failureOf = (e: unknown): Failure =>
  !(e instanceof ApiError)
    ? { error: "offline" }
    : { error: typeof e.body.error === "string" ? e.body.error : "failed", ...(typeof e.body.reason === "string" ? { reason: e.body.reason } : {}) };

const endsOf = (f: FileEdit): "CRLF" | "LF" | undefined => (f.mixed ? (f.crlf ? "CRLF" : "LF") : undefined);

function bandText(c: FileChange): string {
  if (c.gone) return t("파일이 없어졌습니다");
  if (c.by !== "claude") return t("파일이 변경되었습니다");
  return c.lines ? t("Claude가 이 파일을 수정했습니다({n}행)", { n: c.lines }) : t("Claude가 이 파일을 수정했습니다");
}

const ARROWS: { dir: Move; label: string; aria: () => string }[] = [
  { dir: "left", label: "←", aria: () => t("왼쪽") },
  { dir: "up", label: "↑", aria: () => t("위") },
  { dir: "down", label: "↓", aria: () => t("아래") },
  { dir: "right", label: "→", aria: () => t("오른쪽") },
];

const SYMBOLS = ["(", ")", "[", "]", "{", "}", '"', "'", "`", ";", ":", "=", "<", ">", "/", "\\", "|", "&", "#", "$", "-", "_"];

export interface EditPageProps {
  // Where the place's file routes are: /api/sessions/<id>, or /api/home.
  api: string;
  // The place's key in the files tab's store.
  place: string;
  sessionId?: string;
  cwd: string;
  path: string;
  name: string;
  onBack: () => void;
}

// A file edited: read with its base, saved only over that base, merged when the laptop's file moved on. The buffer
// outlives the page in the window's memory and sessionStorage, so leaving loses nothing and nothing asks first.
export default function EditPage({ api, place, sessionId, cwd, path, name, onBack }: EditPageProps) {
  const key = bufferKey(place, path);
  const url = `${api}/file/edit?path=${encodeURIComponent(path)}`;
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<Failure>();
  const [tries, setTries] = useState(0);
  const [unsaved, setUnsaved] = useState(() => dirty(bufferOf(key)));
  const [sha, setSha] = useState<string>();
  const [line, setLineState] = useState<Line>();
  const [change, setChange] = useState<FileChange>();
  // The one way a save writes the line ends of a file that mixes them.
  const [mixed, setMixed] = useState<"CRLF" | "LF">();
  const [merging, setMerging] = useState<Merging>();
  const [simple, setSimple] = useState(simpleChosen);
  const [steps, setSteps] = useState<[boolean, boolean]>([false, false]);
  const [menu, setMenu] = useState(false);
  const [versions, setVersions] = useState(false);
  const editor = useRef<EditorHandle | null>(null);
  const lineNow = useRef<Line>(undefined);
  const saving = useRef(false);
  const stepUp = useStepUp();

  const setLine = (l?: Line) => {
    lineNow.current = l;
    setLineState(l);
  };

  // The editor's text into the buffer; the buffer as it then stands. A change after a save ends its line.
  const pull = (): Buffer | undefined => {
    const b = bufferOf(key);
    const h = editor.current;
    if (!b || !h) return b;
    const text = h.text();
    if (text === b.text) return b;
    const next = { ...b, text };
    keepBuffer(key, next);
    setUnsaved(dirty(next));
    if (lineNow.current?.state === "done" || lineNow.current?.state === "conflict") setLine(undefined);
    return next;
  };

  const take = (text: string, base: FileBase) => {
    keepBuffer(key, { name, text, baseText: text, base });
    editor.current?.reset(text);
    setSha(base.sha256);
    setUnsaved(false);
    setChange(undefined);
  };

  const open = () => stepUp.run(() => request<FileEdit>("GET", url), t("홈 폴더의 파일 편집"));
  // why: what the file's history calls the save, when it is not one of the user's own.
  const put = (base: string, text: string, why?: "undo" | "merge") =>
    stepUp.run(() => request<{ base: FileBase }>("PUT", url, { base, text, ...(why ? { why } : {}) }, undefined, SAVE_MS), t("홈 폴더의 파일 저장"));

  useEffect(() => {
    let live = true;
    open().then(
      (f) => {
        if (!live) return;
        if (!f) return setFailed({ error: "step_up_required" });
        setMixed(endsOf(f));
        let kept = bufferOf(key);
        if (kept?.noBase && kept.base.sha256 === f.base.sha256) kept = { ...kept, baseText: f.text, noBase: undefined };
        if (kept && dirty(kept)) {
          keepBuffer(key, kept);
          if (kept.base.sha256 !== f.base.sha256) setChange({ path, base: f.base });
        } else {
          kept = { name: f.name, text: f.text, baseText: f.text, base: f.base };
          keepBuffer(key, kept);
        }
        setSha(kept.base.sha256);
        setUnsaved(dirty(kept));
        setReady(true);
      },
      (e: unknown) => live && setFailed(failureOf(e)),
    );
    return () => {
      live = false;
    };
  }, [key, tries]);

  // A buffer left with no edits goes; one with edits stays for the next visit.
  useEffect(() => {
    const off = onLeave(() => void pull());
    return () => {
      off();
      pull();
      const b = bufferOf(key);
      if (b && !dirty(b)) keepBuffer(key, undefined);
    };
  }, [key]);

  useEffect(() => {
    if (!ready || !sha) return;
    return watchFile(key, { ...(sessionId ? { sessionId } : {}), path, sha256: sha }, (c) => {
      if (c.base?.sha256 !== bufferOf(key)?.base.sha256) setChange(c);
    });
  }, [ready, key, sha]);

  const startMerge = (disk: { text: string; base: FileBase }) => {
    const b = pull();
    if (!b) return;
    if (disk.base.sha256 === b.base.sha256) return setChange(undefined);
    if (disk.text === b.text) {
      keepBuffer(key, { ...b, baseText: disk.text, base: disk.base, noBase: undefined });
      setSha(disk.base.sha256);
      setUnsaved(false);
      return setChange(undefined);
    }
    const base = b.noBase ? "" : b.baseText;
    (document.activeElement as HTMLElement | null)?.blur();
    setMerging({ base, mine: b.text, disk, ...merge3(base, b.text, disk.text) });
  };

  const save = async (why?: "merge") => {
    const b = pull();
    if (!b || !dirty(b) || saving.current) return;
    const text = b.text;
    saving.current = true;
    setLine({ state: "busy", what: t("저장하는 중") });
    try {
      const r = await put(b.base.sha256, text, why);
      if (!r) return setLine(undefined);
      setMixed(undefined);
      const next = { ...(bufferOf(key) ?? b), baseText: text, base: r.base, noBase: undefined };
      keepBuffer(key, next);
      setSha(r.base.sha256);
      setUnsaved(dirty(next));
      setChange(undefined);
      const before = b.baseText;
      setLine(dirty(next) ? undefined : { state: "done", what: t("저장됨"), ...(b.noBase ? {} : { undo: () => void undoSave(before, text) }) });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const disk = (e.body as unknown as Partial<FileChangedReply>).disk;
        if (disk) {
          setLine(undefined);
          return startMerge(disk);
        }
        return setLine({ state: "failed", error: t("노트북의 파일이 변경되어 더 이상 여기서 수정할 수 없습니다") });
      }
      setLine({ state: "failed", error: saveErrorText(failureOf(e)), retry: () => void save() });
    } finally {
      saving.current = false;
    }
  };

  // The undo of a save puts back what the file held before it, over the base the save left.
  const undoSave = async (before: string, saved: string) => {
    const b = pull();
    if (!b || b.text !== saved || saving.current) return;
    saving.current = true;
    setLine({ state: "busy", what: t("되돌리는 중") });
    try {
      const r = await put(b.base.sha256, before, "undo");
      if (!r) return setLine({ state: "done", what: t("저장됨"), undo: () => void undoSave(before, saved) });
      setMixed(undefined);
      if (pull()?.text !== saved) {
        setLine(undefined);
        return startMerge({ text: before, base: r.base });
      }
      take(before, r.base);
      setLine({ state: "done", what: t("되돌림") });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setLine({ state: "conflict" });
      else setLine({ state: "failed", error: saveErrorText(failureOf(e)), retry: () => void undoSave(before, saved) });
    } finally {
      saving.current = false;
    }
  };

  const fresh = async (then: (f: FileEdit) => void) => {
    try {
      const f = await open();
      if (!f) return;
      setMixed(endsOf(f));
      then(f);
    } catch (e) {
      setLine({ state: "failed", error: errorText(failureOf(e)) });
    }
  };
  const reload = () =>
    fresh((f) => {
      if (dirty(pull())) return startMerge({ text: f.text, base: f.base });
      take(f.text, f.base);
      setLine(undefined);
    });
  const mergeNow = () => fresh((f) => startMerge({ text: f.text, base: f.base }));

  // A merge holds for the text it was made from; text the editor took since then is merged again.
  const merged = (text: string) => {
    const m = merging;
    const b = pull();
    setMerging(undefined);
    if (!m || !b) return;
    if (b.text !== m.mine) return startMerge(m.disk);
    keepBuffer(key, { ...b, text, baseText: m.disk.text, base: m.disk.base, noBase: undefined });
    editor.current?.reset(text);
    setSha(m.disk.base.sha256);
    setUnsaved(text !== m.disk.text);
    setChange(undefined);
    void save("merge");
  };

  // A version put back from the file's history: the editor takes it, or merges it with the edits not saved.
  const restored = (text: string, base: FileBase) => {
    const b = pull();
    if (b && dirty(b)) return startMerge({ text, base });
    take(text, base);
    setLine({ state: "done", what: t("기록에서 되돌림") });
  };

  const copyEdits = () => copyText(pull()?.text ?? "", t("편집한 내용을 복사했습니다"));

  const discard = () => {
    const b = pull();
    if (!b) return;
    keepBuffer(key, { ...b, text: b.baseText });
    editor.current?.reset(b.baseText);
    setUnsaved(false);
    setLine(undefined);
  };

  const turn = () => {
    pull();
    chooseSimple(!simple);
    setSteps([false, false]);
    setSimple(!simple);
  };

  const ed = () => editor.current;
  const keys: StripKey[] = [
    { id: "tab", label: "tab", run: () => ed()?.indent() },
    ...ARROWS.map(({ dir, label, aria }): StripKey => ({ id: dir, label, aria: aria(), run: () => ed()?.move(dir) })),
    ...SYMBOLS.map((s): StripKey => ({ id: s, label: s, run: () => ed()?.insert(s) })),
    { id: "hide", label: <Icon.chevronDown className="size-4" />, aria: t("키보드 내리기"), run: () => (document.activeElement as HTMLElement | null)?.blur() },
  ];

  const props: EditorProps = {
    text: bufferOf(key)?.text ?? "",
    name,
    label: t("{name} 편집", { name }),
    onChange: () => void pull(),
    onHistory: (u, r) => setSteps([u, r]),
    onSave: () => void save(),
    handle: (h, on) => {
      if (on) editor.current = h;
      else if (editor.current === h) {
        pull();
        editor.current = null;
      }
    },
  };
  const canUndo = simple || steps[0];
  const canRedo = simple || steps[1];

  return (
    <section
      className="relative isolate flex min-h-0 flex-1 flex-col"
      aria-label={t("파일 편집")}
      onKeyDown={(e) => {
        if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "s") return;
        e.preventDefault();
        void save();
      }}
      data-files-edit
    >
      <div className="absolute inset-0 -z-10 bg-bg" aria-hidden />
      {/* On a low screen with the keyboard up, the header's two rows make one: undo, redo and the status sit before 저장. */}
      <header className="border-b border-line bg-surface short:keyboard:flex short:keyboard:items-center short:keyboard:gap-1 short:keyboard:px-safe-2 short:keyboard:py-1">
        <div className="flex items-center gap-1 px-safe-2 py-1 short:keyboard:contents">
          <button type="button" onClick={onBack} aria-label={t("뒤로")} className="rounded-lg p-2" data-edit-back>
            <Icon.back />
          </button>
          <div className="min-w-0 flex-1 px-1">
            <div className="flex min-w-0 items-center gap-1.5 text-[15px] font-semibold">
              {unsaved && <span className="size-2 shrink-0 rounded-full bg-accent" aria-label={t("저장 안 함")} data-unsaved />}
              <span className="truncate">{name}</span>
            </div>
            <div className="truncate font-mono text-[11.5px] text-muted keyboard:hidden" title={path}>
              {shown(path, cwd)}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void save()}
            disabled={!ready || !!merging || !unsaved}
            className="rounded-lg px-3 py-2 text-[15px] font-semibold text-accent disabled:opacity-40 short:keyboard:order-1"
            data-edit-save
          >
            {t("저장")}
          </button>
          <button type="button" onClick={() => setMenu(true)} aria-label={t("편집 메뉴")} className="rounded-lg p-2 short:keyboard:order-1" data-edit-menu>
            <Icon.dots />
          </button>
        </div>
        <div className="flex min-h-10 items-center gap-1 px-safe-2 pb-1 text-xs short:keyboard:min-h-0 short:keyboard:p-0">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => ed()?.undo()}
            disabled={!ready || !canUndo}
            aria-label={t("실행 취소")}
            className="rounded-lg p-2 disabled:opacity-30"
            data-edit-undo
          >
            <Icon.undo className="size-4" />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => ed()?.redo()}
            disabled={!ready || !canRedo}
            aria-label={t("다시 실행")}
            className="rounded-lg p-2 disabled:opacity-30"
            data-edit-redo
          >
            <Icon.undo className="size-4 -scale-x-100" />
          </button>
          <div className="min-w-0 flex-1 pl-1 short:keyboard:flex-none" data-edit-status>
            {line ? <ChangeLine line={line} /> : unsaved ? <span className="text-muted">{t("저장 안 함")}</span> : null}
          </div>
        </div>
      </header>
      {change && (
        <div className="flex shrink-0 items-center gap-2 bg-surface-2 px-safe-3 py-1.5 text-[13px]" role="status" data-edit-band={change.gone ? "gone" : (change.by ?? "other")}>
          <span className="min-w-0 flex-1 break-keep">{bandText(change)}</span>
          {change.gone && unsaved && (
            <button type="button" onClick={copyEdits} className="shrink-0 rounded-lg px-2 py-1 font-semibold text-accent" data-edit-band-copy>
              {t("편집한 내용 복사")}
            </button>
          )}
          {!change.gone && (
            <button type="button" onClick={() => void (unsaved ? mergeNow() : reload())} className="shrink-0 rounded-lg px-2 py-1 font-semibold text-accent" data-edit-band-action>
              {unsaved ? t("병합") : t("다시 불러오기")}
            </button>
          )}
          <button type="button" onClick={() => setChange(undefined)} aria-label={t("닫기")} className="-m-1 shrink-0 rounded-lg p-2 text-muted">
            <Icon.x className="size-4" />
          </button>
        </div>
      )}
      {mixed && !failed && (
        <div className="flex shrink-0 items-center gap-2 bg-surface-2 px-safe-3 py-1.5 text-[13px]" role="note" data-edit-mixed={mixed}>
          <span className="min-w-0 flex-1 break-keep">{t("줄 끝이 섞여 있습니다. 저장하면 모두 {kind}로 통일됩니다.", { kind: mixed })}</span>
          <button type="button" onClick={() => setMixed(undefined)} aria-label={t("닫기")} className="-m-1 shrink-0 rounded-lg p-2 text-muted">
            <Icon.x className="size-4" />
          </button>
        </div>
      )}
      {failed ? (
        <div className="selectable m-4 rounded-xl bg-surface-2 px-3 py-3 text-sm" data-edit-error={failed.error}>
          <div className="text-danger">{errorText(failed)}</div>
          <div className="mt-1 font-mono text-xs break-all text-muted">{shown(path, cwd)}</div>
          {(retryable(failed.error) || unsaved) && (
            <div className="mt-3 flex flex-wrap gap-2">
              {retryable(failed.error) && (
                <Button
                  onClick={() => {
                    setFailed(undefined);
                    setTries((n) => n + 1);
                  }}
                >
                  {t("다시 시도")}
                </Button>
              )}
              {unsaved && (
                <>
                  <Button onClick={copyEdits}>{t("편집한 내용 복사")}</Button>
                  <Button
                    kind="danger"
                    onClick={() => {
                      keepBuffer(key, undefined);
                      setUnsaved(false);
                    }}
                  >
                    {t("변경 사항 폐기")}
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      ) : !ready ? (
        <div className="flex flex-1 items-center justify-center text-muted" data-edit-loading>
          <Spinner className="size-6" />
        </div>
      ) : (
        <ToolScroll className="pb-safe">
          <div className="flex min-h-full flex-col" inert={Boolean(merging)}>
            {simple ? <PlainEditor key="plain" {...props} /> : <CodeEditor key="code" {...props} />}
          </div>
        </ToolScroll>
      )}
      {ready && (
        <div className="hidden shrink-0 pointer-coarse:keyboard:block" inert={Boolean(merging)}>
          <KeyStrip name="edit" keys={keys} />
        </div>
      )}
      {merging && (
        <Merge
          m={merging}
          onSave={merged}
          onDiscard={() => {
            take(merging.disk.text, merging.disk.base);
            setMerging(undefined);
            setLine(undefined);
          }}
          onClose={() => setMerging(undefined)}
        />
      )}
      {menu && (
        <Sheet onClose={() => setMenu(false)}>
          <Row
            label={t("간단 편집")}
            value={simple ? t("켬") : t("끔")}
            onClick={() => {
              setMenu(false);
              turn();
            }}
          />
          {unsaved && (
            <Row
              label={t("편집한 내용 복사")}
              onClick={() => {
                setMenu(false);
                copyEdits();
              }}
            />
          )}
          {unsaved && (
            <Row
              label={t("변경 사항 폐기")}
              onClick={() => {
                setMenu(false);
                discard();
              }}
            />
          )}
          <Row
            label={t("경로 복사")}
            onClick={() => {
              setMenu(false);
              copyText(path, t("경로를 복사했습니다"));
            }}
          />
          {ready && (
            <Row
              label={t("기록")}
              onClick={() => {
                setMenu(false);
                setVersions(true);
              }}
            />
          )}
        </Sheet>
      )}
      {versions && <VersionsSheet api={api} path={path} name={name} onRestored={restored} onClose={() => setVersions(false)} />}
      {stepUp.sheet}
    </section>
  );
}
