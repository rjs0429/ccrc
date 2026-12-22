import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { TempChange, TempDiff, TempDone, TempFile } from "../../../../broker/src/protocol.ts";
import { k, t } from "../../i18n/index.ts";
import { baseName, errorText, shortPath, sizeText } from "../../labels.ts";
import { ListEmpty } from "../../screens/settings/common.tsx";
import { call, refreshSessions, useApp } from "../../state.ts";
import { CHIP_LINE, chipName, eraseName, inParts, shownName } from "../../temp.ts";
import { tempGone } from "../../tempGone.ts";
import { copyText } from "../clipboard.ts";
import { DiffView } from "../diff/DiffView.tsx";
import { fileHunks } from "../diff/hunks.ts";
import type { Line } from "../frame/changes.ts";
import { ChangeLine, changedMark } from "../frame/Frame.tsx";
import { Button, Icon, Sheet, Skeleton, SkeletonRows, Spinner } from "../ui.tsx";
import { Failed, SmallButton } from "./parts.tsx";

// Listing a tried-out folder's changes walks its layer, which may hold a build's output.
const CHANGES_MS = 60_000;
// An apply first puts on the disk what each file it replaces or deletes held, so its wait grows with the files.
const applyMs = (files: number): number => 30_000 + files * 100;

function useLoad<T>(load: () => Promise<T>, key: string): { data?: T; error?: string; retry: () => void } {
  const [got, setGot] = useState<{ data?: T; error?: string }>({});
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    setGot({});
    load().then(
      (data) => live && setGot({ data }),
      (e: Error) => live && setGot({ error: errorText(e.message) }),
    );
    return () => {
      live = false;
    };
  }, [key, n]);
  return { ...got, retry: () => setN((x) => x + 1) };
}

function Box({ title, children, ...marks }: { title: string; children: ReactNode; [mark: `data-${string}`]: string | undefined }) {
  return (
    <div {...marks}>
      <div className="mb-1.5 px-1 text-xs font-semibold text-muted">{title}</div>
      <div className="overflow-hidden rounded-xl border border-line">{children}</div>
    </div>
  );
}

function Fact({ title, detail, end, lead, warn }: { title: ReactNode; detail?: string; end?: string; lead?: ReactNode; warn?: boolean }) {
  return (
    <div className="flex items-center gap-3 border-b border-line px-3 py-2.5 last:border-0">
      {lead}
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] break-words">{title}</span>
        {detail && <span className={`block text-xs break-words ${warn ? "text-warn" : "text-muted"}`}>{detail}</span>}
      </span>
      {end && <span className="shrink-0 text-right text-sm text-muted">{end}</span>}
    </div>
  );
}

const folderIcon = <Icon.folder className="size-4 shrink-0 text-muted" />;

function blockDetail(b: string): string {
  if (b === "HANDOFF.md") return t("인계 문서 · 모든 폴더");
  if (b === "memory/") return t("기억 폴더 · 모든 폴더");
  return b.startsWith("/") ? t("경로") : t("모든 폴더의 이 이름");
}

// What a temporary session runs by, from the broker: what it reads, what is kept from it, the rest of its rules, the
// space it fills and the tools its commands see. Ending and taking files out start here too.
export function TempRulesSheet({ sessionId, onClose, onEnd, onTakeOut }: { sessionId: string; onClose: () => void; onEnd: () => void; onTakeOut: () => void }) {
  const info = useLoad(() => call(sessionId, "temp_info", {}), sessionId);
  const i = info.data;
  const tried = i?.folders.some((f) => f.mode === "tryout");
  const share = i && i.limit ? Math.min(1, i.used / i.limit) : 0;
  return (
    <Sheet title={t("임시 세션 규칙")} onClose={onClose}>
      {!i && !info.error && (
        <Skeleton>
          <SkeletonRows count={6} row="flex items-center gap-3 border-b border-line px-3 py-2.5" />
        </Skeleton>
      )}
      {info.error && <Failed text={info.error} onRetry={info.retry} />}
      {i && (
        <div className="space-y-4" data-temp-rules={i.chip}>
          <div className="px-1">
            <div className="text-[15px] font-semibold">{`${chipName(i.chip)} · ${eraseName(i.erase)}`}</div>
            <p className="mt-0.5 text-xs break-keep text-pretty text-muted">{t(CHIP_LINE[i.chip])}</p>
          </div>
          <Box title={t("읽을 수 있는 곳")} data-temp-reads>
            <Fact lead={folderIcon} title={t("임시 폴더")} detail={shortPath(i.work)} end={t("읽기·쓰기")} />
            {i.folders.map((f) => (
              <Fact key={f.path} lead={folderIcon} title={baseName(f.path)} detail={shortPath(f.as ?? f.path)} end={f.mode === "tryout" ? t("격리 수정") : t("읽기 전용")} />
            ))}
          </Box>
          <Box title={t("차단 대상")} data-temp-blocked-list>
            <Fact title={t("비밀 파일 · 로그인 정보 · Claude Code 폴더 · ccrc 폴더")} detail={t("늘 차단합니다")} />
            {i.blocked.map((b) => (
              <Fact key={b} title={<span className="font-mono text-[14px]">{b}</span>} detail={blockDetail(b)} />
            ))}
            {(i.gitHidden ?? []).map((g) => (
              <Fact key={g} lead={folderIcon} title={baseName(g)} detail={t("git 기록도 차단 · 이 폴더에서 git 명령 사용 불가")} warn />
            ))}
          </Box>
          <Box title={t("그 밖의 규칙")} data-temp-other>
            <Fact title={t("기억·지침")} end={i.memory === "copy" ? t("복사본으로 읽음") : t("안 읽음")} />
            <Fact title={t("MCP 서버")} end={i.mcp ? t("켬") : t("끔")} detail={i.mcp ? t("내 MCP 서버는 샌드박스 밖에서 실행되며 이 규칙을 따르지 않습니다") : undefined} />
            <Fact title={t("명령의 인터넷")} end={i.net ? t("호스트마다 묻기") : t("차단")} />
            <Fact title={t("삭제 시점")} end={i.erase === "end" ? t("종료 시 즉시") : t("재부팅 시")} />
            <Fact title={t("저장 위치")} end={i.place === "disk" ? t("디스크") : t("메모리")} />
          </Box>
          <Box title={t("사용 공간")} data-temp-space>
            <div className="px-3 py-2.5">
              <div className="flex items-baseline justify-between gap-3 text-[15px]">
                <span>{`${sizeText(i.used)} / ${sizeText(i.limit)}`}</span>
                <span className="text-xs text-muted">{t("파일 {n}개", { n: i.files })}</span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden>
                <div className={`h-full rounded-full ${share >= 1 ? "bg-danger" : share > 0.8 ? "bg-warn" : "bg-accent"}`} style={{ width: `${Math.round(share * 100)}%` }} />
              </div>
              <p className="mt-1.5 text-xs text-muted">{t("남은 공간 {free}", { free: sizeText(i.free) })}</p>
            </div>
          </Box>
          {i.tools.length > 0 && (
            <Box title={t("명령이 읽기 전용으로 보는 도구 폴더")} data-temp-tools>
              {i.tools.map((d) => (
                <Fact key={d} lead={folderIcon} title={baseName(d)} detail={shortPath(d)} />
              ))}
            </Box>
          )}
          <p className="px-1 text-xs break-keep text-pretty text-muted">
            {t("규칙은 세션 중에 넓힐 수 없습니다. 다른 도구 폴더가 필요하면 읽을 폴더로 추가하고 새 임시 세션을 여세요.")}
            {tried && <span className="mt-1 block">{t("세션 중에 원본을 변경하면 아직 수정하지 않은 파일은 변경된 내용이 표시될 수 있습니다.")}</span>}
          </p>
          <div className="grid grid-cols-2 gap-2">
            <Button onClick={onTakeOut}>{t("파일 꺼내기")}</Button>
            <Button kind="danger" onClick={onEnd}>
              {i.erase === "end" || !i.running ? t("종료 후 삭제") : t("종료")}
            </Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

// Ending a temporary session: erased with its folder and transcript, or, for one kept until the next boot, stopped
// and kept in the list. Taking files out stops it first, as files leave only a stopped session.
export function TempEndSheet({ sessionId, onClose, onTakeOut }: { sessionId: string; onClose: () => void; onTakeOut: () => void }) {
  const info = useLoad(() => call(sessionId, "temp_info", {}), sessionId);
  const [busy, setBusy] = useState<"erase" | "stop" | "out">();
  const [error, setError] = useState<string>();
  const i = info.data;
  const running = i?.running ?? false;
  const held = i?.erase === "reboot" && running;
  const end = (erase: boolean, what: "erase" | "stop" | "out", then: () => void) => {
    setBusy(what);
    setError(undefined);
    call(sessionId, "temp_end", { erase }).then(
      () => {
        if (erase) tempGone(sessionId);
        void refreshSessions();
        then();
      },
      (e: Error) => {
        setBusy(undefined);
        setError(errorText(e.message));
      },
    );
  };
  const size = i ? t("파일 {n}개, {size}", { n: i.files, size: sizeText(i.used) }) : "";
  return (
    <Sheet title={t("임시 세션 종료")} onClose={onClose}>
      {!i && !info.error && (
        <Skeleton>
          <SkeletonRows count={2} row="px-1 py-1.5" />
        </Skeleton>
      )}
      {info.error && <Failed text={info.error} onRetry={info.retry} />}
      {i && (
        <div className="space-y-3" data-temp-end={held ? "reboot" : "erase"}>
          <p className="px-1 text-[15px] break-keep text-pretty">
            {held
              ? t("중지하면 목록에 유지되고 재부팅 시 삭제합니다. 메시지를 보내면 같은 규칙으로 계속합니다.")
              : t("대화 기록과 임시 폴더({size})를 삭제합니다. 되돌릴 수 없습니다.", { size })}
          </p>
          {held && <p className="px-1 text-sm break-keep text-pretty text-muted">{t("지금 삭제하면 대화 기록과 임시 폴더({size})가 사라지며 되돌릴 수 없습니다.", { size })}</p>}
          <p className="px-1 text-xs break-keep text-pretty text-muted">{t("파일 꺼내기는 세션을 중지한 후 임시 폴더의 파일과 격리 수정한 폴더의 변경된 파일을 선택해 이동합니다.")}</p>
          {error && (
            <p role="alert" className="selectable px-1 text-xs text-danger" data-temp-end-error>
              {error}
            </p>
          )}
          <div className="grid gap-2">
            <Button onClick={() => (running ? end(false, "out", onTakeOut) : onTakeOut())} disabled={Boolean(busy)}>
              {busy === "out" ? <Spinner className="mx-auto size-5" /> : t("파일 꺼내기")}
            </Button>
            {held && (
              <Button onClick={() => end(false, "stop", onClose)} disabled={Boolean(busy)}>
                {busy === "stop" ? <Spinner className="mx-auto size-5" /> : t("중지")}
              </Button>
            )}
            <Button kind="danger" onClick={() => end(true, "erase", onClose)} disabled={Boolean(busy)}>
              {busy === "erase" ? <Spinner className="mx-auto size-5" /> : held || !running ? t("지금 삭제") : t("종료 후 삭제")}
            </Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

function Check({ on }: { on: boolean }) {
  return (
    <span aria-hidden className={`flex size-5 shrink-0 items-center justify-center rounded-md border ${on ? "border-accent bg-accent text-white" : "border-line bg-bg"}`}>
      {on && <Icon.check className="size-3.5" />}
    </span>
  );
}

const CHANGE_WORD: Record<TempChange["change"], string> = { added: k("새 파일"), changed: k("변경됨"), deleted: k("삭제됨") };

const REFUSED: Record<string, string> = {
  link: k("링크라 이동하지 않습니다"),
  exists: k("그 폴더에 같은 이름이 있습니다"),
  not_found: k("파일이 없습니다"),
  invalid: k("이동할 수 없는 경로입니다"),
  git: k(".git 안의 파일은 적용하지 않습니다"),
  failed: k("이동하지 못했습니다"),
};

const refusedText = (why: string): string => (Object.hasOwn(REFUSED, why) ? t(REFUSED[why]) : why);

// A changed file's diff as the broker reads it, loaded when the row opens.
function ChangeDiff({ sessionId, change }: { sessionId: string; change: TempChange }) {
  const diff = useLoad<TempDiff>(() => call(sessionId, "temp_diff", { layer: change.layer, path: change.path }), `${change.layer}:${change.path}`);
  const d = diff.data;
  const hunks = useMemo(() => (d && !d.binary && !d.tooLarge ? fileHunks(d.before ?? "", d.after ?? "") : []), [d]);
  if (diff.error) return <Failed text={diff.error} onRetry={diff.retry} />;
  if (!d) return <Spinner className="mx-3 my-2 size-4 text-muted" />;
  if (d.binary || d.tooLarge) return <p className="px-3 pb-2.5 text-xs text-muted">{d.binary ? t("바이너리 파일이라 내용을 표시하지 않습니다") : t("파일이 커서 내용을 표시하지 않습니다")}</p>;
  if (!hunks.length) return <p className="px-3 pb-2.5 text-xs text-muted">{t("내용은 같습니다")}</p>;
  return (
    <div className="px-2 pb-2.5" data-temp-diff={change.path}>
      <DiffView hunks={hunks} />
    </div>
  );
}

// Changes in the parts a request takes, each of one tried-out folder.
const byFolder = (list: TempChange[]): TempChange[][] => [...new Set(list.map((c) => c.layer))].flatMap((layer) => inParts(list.filter((c) => c.layer === layer)));

type Dest = { folder: string } | null;

// Files out of a stopped temporary session: the changed files of its tried-out folders, each with its diff, to apply
// to the original or copy as a patch, and the files of its own folder, to view or download in the file viewer or copy
// into a folder. What a row's action did shows in the row. Nothing leaves while its Claude Code runs.
export function TempTakeOutSheet({ sessionId, onClose, onFile, onEnd }: { sessionId: string; onClose: () => void; onFile: (path: string) => void; onEnd: () => void }) {
  const [round, setRound] = useState(0);
  const info = useLoad(() => call(sessionId, "temp_info", {}), `${sessionId}:${round}`);
  const i = info.data;
  const stopped = Boolean(i && !i.running);
  const layered = Boolean(i?.folders.some((f) => f.mode === "tryout"));
  const changes = useLoad<{ changes: TempChange[]; truncated?: boolean }>(
    () => (stopped && layered ? call(sessionId, "temp_changes", {}, CHANGES_MS) : Promise.resolve({ changes: [] })),
    `${sessionId}:${stopped}:${round}`,
  );
  const files = useLoad<{ files: TempFile[]; truncated?: boolean }>(() => (stopped ? call(sessionId, "temp_files", {}) : Promise.resolve({ files: [] })), `${sessionId}:${stopped}:${round}:f`);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [lines, setLines] = useState<Map<string, Line & { force?: () => void }>>(new Map());
  const [showIgnored, setShowIgnored] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [patch, setPatch] = useState<{ text?: string; skipped?: number; error?: string; of: string }>();
  const [stopping, setStopping] = useState<string>();
  const options = useApp((s) => s.options);
  const sessions = useApp((s) => s.sessions);
  const all = changes.data?.changes ?? [];
  const own = files.data?.files ?? [];
  const keyOf = (c: TempChange) => `c:${c.layer}:${c.path}`;
  // At first the plain changes and the session's own files are picked; build output, links, files that decide what
  // programs do and originals changed meanwhile wait to be picked by hand.
  const chosen =
    picked ??
    new Set([...all.filter((c) => !c.ignored && !c.link && !c.sensitive && !c.originalChanged).map(keyOf), ...own.filter((f) => !f.link && !f.sensitive).map((f) => `f:${f.path}`)]);
  const toggle = (key: string) => {
    const next = new Set(chosen);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setPicked(next);
  };
  const setLine = (key: string, line?: Line & { force?: () => void }) =>
    setLines((m) => {
      const next = new Map(m);
      if (line) next.set(key, line);
      else next.delete(key);
      return next;
    });
  const shownChanges = all.filter((c) => showIgnored || !c.ignored);
  const ignored = all.filter((c) => c.ignored).length;
  const pickedChanges = all.filter((c) => chosen.has(keyOf(c)) && !c.link);
  const pickedFiles = own.filter((f) => chosen.has(`f:${f.path}`) && !f.link);
  const folders = useMemo(() => {
    const offered = [...(options?.folders ?? []), ...(options?.fileRoots ?? []), ...(sessions ?? []).filter((s) => !s.temp).map((s) => s.cwd)];
    return [...new Set(offered)].filter(Boolean).sort();
  }, [options, sessions]);

  const stop = () => {
    setStopping("");
    call(sessionId, "temp_end", { erase: false }).then(
      () => {
        setStopping(undefined);
        void refreshSessions();
        setRound((r) => r + 1);
      },
      (e: Error) => setStopping(errorText(e.message)),
    );
  };

  // Each tried-out folder takes its own files; one changed in the original meanwhile is applied over it only when asked.
  const apply = async (list: TempChange[], force = false) => {
    setBusy(true);
    for (const part of byFolder(list)) {
      const { layer } = part[0];
      const paths = part.map((c) => c.path);
      for (const p of paths) setLine(`c:${layer}:${p}`, { state: "busy", what: t("적용하는 중") });
      try {
        const done: TempDone = await call(sessionId, "temp_apply", { layer, paths, force }, applyMs(paths.length));
        for (const p of done.done) setLine(`c:${layer}:${p}`, { state: "done", what: t("원본에 적용됨") });
        for (const r of done.refused) {
          const c = list.find((x) => x.layer === layer && x.path === r.path);
          setLine(
            `c:${layer}:${r.path}`,
            r.why === "original_changed" && c
              ? { state: "conflict", error: t("원본이 그동안 변경되어 적용하지 않았습니다"), force: () => void apply([c], true) }
              : { state: "failed", error: refusedText(r.why) },
          );
        }
        setPicked((s) => {
          const next = new Set(s ?? chosen);
          for (const p of done.done) next.delete(`c:${layer}:${p}`);
          return next;
        });
      } catch (e) {
        for (const p of paths) setLine(`c:${layer}:${p}`, { state: "failed", error: errorText((e as Error).message) });
      }
    }
    setBusy(false);
  };

  // The patch is made first and copied by a second tap, as iOS lets a page write to the clipboard only within a tap.
  const pickedKey = pickedChanges.map(keyOf).join("\n");
  const makePatch = async () => {
    setBusy(true);
    setPatch(undefined);
    try {
      const parts: string[] = [];
      let skipped = 0;
      for (const part of byFolder(pickedChanges)) {
        const r = await call(sessionId, "temp_patch", { layer: part[0].layer, paths: part.map((c) => c.path) });
        parts.push(r.patch);
        skipped += r.skipped.length;
      }
      setPatch({ text: parts.join(""), skipped, of: pickedKey });
    } catch (e) {
      setPatch({ error: errorText((e as Error).message), of: pickedKey });
    } finally {
      setBusy(false);
    }
  };
  const madePatch = patch?.of === pickedKey ? patch : undefined;

  const copy = async (to: string, list: TempFile[], overwrite = false) => {
    setChoosing(false);
    setBusy(true);
    for (const part of inParts(list)) {
      for (const f of part) setLine(`f:${f.path}`, { state: "busy", what: t("복사하는 중") });
      try {
        const done = await call(sessionId, "temp_copy", { paths: part.map((f) => f.path), to, ...(overwrite ? { overwrite: true } : {}) });
        for (const p of done.done) setLine(`f:${p}`, { state: "done", what: t("{folder}에 복사됨", { folder: baseName(to) }) });
        for (const r of done.refused) {
          const f = part.find((x) => x.path === r.path);
          setLine(
            `f:${r.path}`,
            r.why === "exists" && f ? { state: "conflict", error: t("{folder}에 같은 이름이 있습니다", { folder: baseName(to) }), force: () => void copy(to, [f], true) } : { state: "failed", error: refusedText(r.why) },
          );
        }
      } catch (e) {
        for (const f of part) setLine(`f:${f.path}`, { state: "failed", error: errorText((e as Error).message) });
      }
    }
    setBusy(false);
  };

  // A file's path, which the session named, shows whole and with its hidden characters written out.
  const row = (key: string, path: string, detail: string, opts: { warn?: boolean; disabled?: boolean; onOpen: () => void; open?: boolean; mark: Record<string, string> }) => {
    const line = lines.get(key);
    const on = chosen.has(key) && !opts.disabled;
    const title = shownName(path);
    return (
      <div className="flex items-center gap-2 px-3 py-2" data-changed={changedMark(line)} {...opts.mark}>
        <button
          role="checkbox"
          aria-checked={on}
          aria-label={title}
          disabled={opts.disabled || busy}
          onClick={() => toggle(key)}
          className="relative -my-1 shrink-0 py-1 pr-1 after:absolute after:-inset-2 disabled:opacity-40"
        >
          <Check on={on} />
        </button>
        <button onClick={opts.onOpen} className="flex min-w-0 flex-1 items-center gap-2 py-0.5 text-left">
          <span className="min-w-0 flex-1">
            <span className="block font-mono text-[13px] break-all">{title}</span>
            {line ? <ChangeLine line={line} /> : <span className={`block truncate text-xs ${opts.warn ? "text-warn" : "text-muted"}`}>{detail}</span>}
          </span>
          {opts.open !== undefined ? (
            <Icon.chevronDown className={`size-4 shrink-0 text-muted transition-transform ${opts.open ? "" : "-rotate-90"}`} />
          ) : (
            <Icon.chevronRight className="size-4 shrink-0 text-muted" />
          )}
        </button>
        {line?.force && line.state === "conflict" && (
          <button onClick={line.force} disabled={busy} className="min-h-11 shrink-0 rounded-lg px-2 text-sm font-medium text-danger disabled:opacity-40" data-temp-force>
            {t("덮어쓰기")}
          </button>
        )}
      </div>
    );
  };

  if (choosing) {
    return (
      <Sheet title={t("복사할 폴더 선택")} onClose={() => setChoosing(false)}>
        <div className="overflow-hidden rounded-xl border border-line" data-temp-dest>
          {folders.map((f) => (
            <button key={f} onClick={() => void copy(f, pickedFiles)} className="flex w-full items-center gap-3 border-b border-line px-3 py-2.5 text-left last:border-0" data-temp-dest-folder={f}>
              {folderIcon}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px]">{baseName(f)}</span>
                <span className="block truncate text-xs text-muted">{shortPath(f)}</span>
              </span>
            </button>
          ))}
          {folders.length === 0 && <ListEmpty>{t("복사할 수 있는 폴더가 없습니다")}</ListEmpty>}
        </div>
        <p className="mt-2 px-1 text-xs break-keep text-pretty text-muted">{t("새 세션을 시작할 수 있는 폴더와 파일을 열 수 있는 폴더로만 복사합니다. 하위 폴더 구조는 그대로 둡니다.")}</p>
      </Sheet>
    );
  }

  return (
    <Sheet title={t("파일 꺼내기")} onClose={onClose} tall>
      <div className="mb-3 flex items-center gap-1 sm:hidden">
        <span className="min-w-0 flex-1 text-sm font-semibold text-muted">{t("파일 꺼내기")}</span>
        <button onClick={onClose} aria-label={t("닫기")} className="-mr-2 flex size-11 items-center justify-center text-muted">
          <Icon.x className="size-5" />
        </button>
      </div>
      {info.error && <Failed text={info.error} onRetry={info.retry} />}
      {!i && !info.error && (
        <Skeleton>
          <SkeletonRows count={5} row="flex items-center gap-3 border-b border-line px-3 py-2.5" />
        </Skeleton>
      )}
      {i && !stopped && (
        <div className="space-y-3 rounded-xl bg-surface-2 p-3 text-sm" data-temp-running>
          <p className="break-keep text-pretty">{t("파일은 Claude Code가 중지된 후에만 꺼냅니다. 중지하면 메시지를 보낼 때까지 대기하며, 같은 규칙으로 계속할 수 있습니다.")}</p>
          {stopping && <p className="text-xs text-danger">{stopping}</p>}
          <Button kind="primary" onClick={stop} disabled={stopping === ""} className="w-full">
            {stopping === "" ? <Spinner className="mx-auto size-5" /> : t("중지 후 꺼내기")}
          </Button>
        </div>
      )}
      {i && stopped && (
        <div className="space-y-4" data-temp-takeout>
          {layered && (
            <div data-temp-changes>
              <div className="mb-1.5 flex items-baseline gap-2 px-1">
                <span className="min-w-0 flex-1 text-xs font-semibold text-muted">
                  {changes.data ? t("변경된 파일 {n}개", { n: all.length - ignored }) : t("변경된 파일")}
                  {changes.data?.truncated ? ` · ${t("일부")}` : ""}
                </span>
              </div>
              {changes.error && <Failed text={changes.error} onRetry={changes.retry} />}
              {!changes.data && !changes.error && <Spinner className="mx-1 size-4 text-muted" />}
              {changes.data && (
                <div className="overflow-hidden rounded-xl border border-line">
                  {shownChanges.map((c) => {
                    const key = keyOf(c);
                    const flags = [
                      t(CHANGE_WORD[c.change]),
                      c.size !== undefined && c.change !== "deleted" ? sizeText(c.size) : "",
                      c.originalChanged ? t("원본이 그동안 변경됨") : "",
                      c.sensitive ? t("실행·권한에 관여하는 파일") : "",
                      c.link ? t("링크라 적용하지 않음") : "",
                      c.ignored ? t("git이 무시하는 파일") : "",
                    ];
                    const folder = i.folders.filter((f) => f.mode === "tryout").length > 1 ? `${baseName(c.folder)}/` : "";
                    return (
                      <div key={key} className="border-b border-line last:border-0">
                        {row(key, `${folder}${c.path}`, flags.filter(Boolean).join(" · "), {
                          warn: Boolean(c.originalChanged || c.sensitive),
                          disabled: c.link,
                          open: open === key,
                          onOpen: () => setOpen(open === key ? null : key),
                          mark: { "data-temp-change": c.path },
                        })}
                        {open === key && <ChangeDiff sessionId={sessionId} change={c} />}
                      </div>
                    );
                  })}
                  {ignored > 0 && (
                    <button onClick={() => setShowIgnored(!showIgnored)} className="flex min-h-11 w-full items-center px-3 text-left text-sm text-muted" data-temp-ignored>
                      {showIgnored ? t("git이 무시하는 파일 숨기기") : t("git이 무시하는 파일 {n}개 보기", { n: ignored })}
                    </button>
                  )}
                  {all.length === 0 && <ListEmpty>{t("격리 수정한 폴더에 변경된 파일이 없습니다")}</ListEmpty>}
                </div>
              )}
              {pickedChanges.length > 0 && (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <Button kind="primary" disabled={busy} onClick={() => void apply(pickedChanges)}>
                    {t("원본에 적용 ({n})", { n: pickedChanges.length })}
                  </Button>
                  <Button disabled={busy} onClick={() => void makePatch()}>
                    {t("패치 만들기")}
                  </Button>
                </div>
              )}
              {madePatch && (
                <div className="mt-2 flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2" data-temp-patch>
                  <span className={`min-w-0 flex-1 text-xs break-keep ${madePatch.error ? "text-danger" : "text-muted"}`}>
                    {madePatch.error ??
                      (madePatch.skipped
                        ? t("패치를 만들었습니다 · 바이너리·링크 {n}개는 제외되었습니다", { n: madePatch.skipped })
                        : t("패치를 만들었습니다"))}
                  </span>
                  {madePatch.text !== undefined && (
                    <SmallButton tall onClick={() => copyText(madePatch.text!, t("패치를 복사했습니다"))}>
                      {t("복사")}
                    </SmallButton>
                  )}
                </div>
              )}
            </div>
          )}

          <div data-temp-files>
            <div className="mb-1.5 px-1 text-xs font-semibold text-muted">
              {files.data ? t("임시 폴더 파일 {n}개", { n: own.length }) : t("임시 폴더 파일")}
              {files.data?.truncated ? ` · ${t("일부")}` : ""}
            </div>
            {files.error && <Failed text={files.error} onRetry={files.retry} />}
            {!files.data && !files.error && <Spinner className="mx-1 size-4 text-muted" />}
            {files.data && (
              <div className="overflow-hidden rounded-xl border border-line">
                {own.map((f) => (
                  <div key={f.path} className="border-b border-line last:border-0">
                    {row(`f:${f.path}`, f.path, [sizeText(f.size), f.sensitive ? t("실행·권한에 관여하는 파일") : "", f.link ? t("링크라 꺼내지 않음") : ""].filter(Boolean).join(" · "), {
                      warn: f.sensitive,
                      disabled: f.link,
                      onOpen: () => onFile(`${i.work}/${f.path}`),
                      mark: { "data-temp-file": f.path },
                    })}
                  </div>
                ))}
                {own.length === 0 && <ListEmpty>{t("임시 폴더에 파일이 없습니다")}</ListEmpty>}
              </div>
            )}
            {pickedFiles.length > 0 && (
              <Button className="mt-2 w-full" disabled={busy} onClick={() => setChoosing(true)}>
                {t("폴더로 복사 ({n})", { n: pickedFiles.length })}
              </Button>
            )}
            <p className="mt-1.5 px-1 text-xs break-keep text-pretty text-muted">{t("파일을 누르면 보거나 휴대폰으로 받을 수 있습니다.")}</p>
          </div>

          <div className="space-y-2 border-t border-line pt-3">
            <p className="px-1 text-xs break-keep text-pretty text-muted">
              {i.erase === "end" ? t("모두 꺼냈으면 종료하고 삭제하세요. 삭제하지 않으면 재부팅 시 사라집니다.") : t("선택하지 않은 항목은 세션을 삭제할 때 함께 사라집니다.")}
            </p>
            <Button kind="danger" className="w-full" onClick={onEnd} disabled={busy}>
              {t("종료 후 삭제")}
            </Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

