import { useId, useMemo, useState, type ReactNode } from "react";
import type { TempAvailability, TempChip } from "../../../broker/src/protocol.ts";
import { k, t, tc } from "../i18n/index.ts";
import { shortPath } from "../labels.ts";
import { ListEmpty, ListRow, Segmented, Switch } from "../screens/settings/common.tsx";
import { BLOCK_MAX, CHIPS, CHIP_LINE, FOLDERS_MAX, blockProblem, chipName, chipRules, draftErase, eraseName, whyNot, type TempDraft } from "../temp.ts";
import { placeLabel } from "../worktree.ts";
import { Button, Icon } from "./ui.tsx";
import { NO_AUTOFILL } from "../fields.ts";

// The switch that makes the new session a temporary one; greyed with the laptop's reason when it cannot start one.
export function TempSwitch({ draft, available, disabled, onChange }: { draft: TempDraft; available: TempAvailability; disabled?: boolean; onChange: (d: TempDraft) => void }) {
  const sandbox = whyNot(available, "sandbox");
  const on = draft.on && !sandbox;
  return (
    <div className={`mb-4 rounded-xl ${on ? "border border-dashed border-accent/60 bg-accent-soft/40" : "bg-surface"}`} data-temp-switch={sandbox ? "off" : on ? "on" : ""}>
      <button role="switch" aria-checked={on} disabled={Boolean(sandbox) || disabled} onClick={() => onChange({ ...draft, on: !on })} className="group flex w-full items-center gap-3 p-3.5 text-left">
        <Icon.shield className="size-5 shrink-0 text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] group-disabled:text-muted">{tc("new session", "임시 세션")}</span>
          <span className="block text-xs break-keep text-pretty text-muted" data-temp-switch-note>
            {sandbox ? t("사용할 수 없음 · {why}", { why: sandbox.text }) : t("빈 임시 폴더에서 시작하고, 종료하면 대화 기록까지 삭제됩니다")}
          </span>
        </span>
        <span className="flex group-disabled:opacity-50">
          <Switch on={on} />
        </span>
      </button>
      {sandbox && (
        <p className="-mt-1.5 px-3.5 pb-3 text-xs break-keep text-pretty text-muted">
          {t("노트북에서 ccrc setup을 다시 실행하면 sandbox 단계에서 설치 방법을 표시합니다.")}
          {sandbox.english && <span className="mt-0.5 block font-mono break-all">{sandbox.english}</span>}
        </p>
      )}
    </div>
  );
}

const CHIP_SUB: Record<TempChip, string> = { isolated: k("종료 시 삭제"), memory: k("재부팅 시 삭제"), tryout: k("재부팅 시 삭제"), custom: k("선택한 규칙") };

function Section({ title, children, ...marks }: { title: string; children: ReactNode; [mark: `data-${string}`]: string | undefined }) {
  return (
    <div className="mt-4" {...marks}>
      <div className="mb-2 text-sm font-semibold text-muted">{title}</div>
      {children}
    </div>
  );
}

// A choice of the custom rules: its name, what it means now, and its values side by side; the row wraps on a narrow
// screen.
function Rule<T extends string>({ name, note, value, options, onChange, rule }: { name: string; note?: string; value: T; options: [T, string][]; onChange: (v: T) => void; rule: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-line px-3.5 py-2.5 last:border-0" data-temp-rule={rule}>
      <span className="min-w-0 flex-1 basis-32">
        <span className="block text-[15px]">{name}</span>
        {note && <span className="block text-xs break-keep text-pretty text-muted">{note}</span>}
      </span>
      <Segmented value={value} options={options} onChange={onChange} />
    </div>
  );
}

// The temporary session's rules under the switch: a chip of rules, the folders it reads or tries out, and the custom
// rules one by one. A chip the laptop cannot do is greyed with why.
export function TempOptions({
  draft,
  available,
  candidates,
  error,
  disabled,
  again,
  onAgain,
  onChange,
}: {
  draft: TempDraft;
  available: TempAvailability;
  candidates: string[];
  error?: string;
  disabled?: boolean;
  again: boolean;
  onAgain: (on: boolean) => void;
  onChange: (d: TempDraft) => void;
}) {
  const id = useId();
  const tryout = whyNot(available, "tryout");
  const [query, setQuery] = useState("");
  const [entry, setEntry] = useState("");
  const [refused, setRefused] = useState<string>();
  const set = (p: Partial<TempDraft>) => onChange({ ...draft, ...p });
  // Custom starts from the rules of the chip it was on.
  const pick = (chip: TempChip) => set({ chip, ...(chip === "custom" && draft.chip !== "custom" ? chipRules(draft) : {}) });
  const custom = draft.chip === "custom";
  const gives = draft.chip === "memory" || draft.chip === "tryout" || (custom && draft.read === "allow");
  const listed = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = [...new Set([...draft.folders, ...candidates])];
    return all.filter((f) => !q || f.toLowerCase().includes(q));
  }, [candidates, draft.folders, query]);
  const chosen = (f: string) => (draft.chip === "tryout" ? draft.folders[0] === f : draft.folders.includes(f));
  const full = draft.chip !== "tryout" && draft.folders.length >= FOLDERS_MAX;
  const toggle = (f: string) => {
    if (draft.chip === "tryout") return set({ folders: draft.folders[0] === f ? draft.folders.slice(1) : [f, ...draft.folders.filter((x) => x !== f)] });
    if (draft.folders.includes(f)) return set({ folders: draft.folders.filter((x) => x !== f), tried: draft.tried.filter((x) => x !== f) });
    if (!full) set({ folders: [...draft.folders, f] });
  };
  const add = () => {
    const v = entry.trim();
    const problem = blockProblem(v);
    if (problem) return setRefused(problem);
    if (!draft.block.includes(v)) set({ block: [...draft.block, v] });
    setEntry("");
    setRefused(undefined);
  };
  const folderNote =
    draft.chip === "tryout"
      ? t("수정한 내용은 이 세션의 층에만 저장되고 원본은 그대로입니다. 종료할 때 변경된 파일을 선택해 원본에 적용합니다.")
      : draft.chip === "memory"
        ? t("선택한 폴더는 제자리에서 읽기만 하고, 그 폴더의 지침과 기억은 복사본으로 읽습니다. 선택하지 않으면 내 지침만 읽습니다.")
        : t("선택한 폴더는 읽기만 합니다. 격리 수정으로 선택한 폴더는 이 세션의 층에서 수정합니다.");

  return (
    <div data-temp-options={draft.chip}>
      <div role="radiogroup" aria-label={t("격리 수준")} className="grid grid-cols-2 gap-1.5 sm:grid-cols-4" data-temp-chips>
        {CHIPS.map((c) => {
          const off = c === "tryout" && Boolean(tryout);
          return (
            <button
              key={c}
              role="radio"
              aria-checked={draft.chip === c}
              disabled={disabled || off}
              onClick={() => pick(c)}
              className={`min-h-11 rounded-xl border px-3 py-2 text-left disabled:opacity-50 ${draft.chip === c ? "border-accent bg-accent-soft" : "border-line bg-surface"}`}
              data-temp-chip={c}
            >
              <span className={`block text-[15px] ${draft.chip === c ? "font-semibold" : "font-medium"}`}>{chipName(c)}</span>
              <span className="block text-xs text-muted">{off ? t("사용할 수 없음") : t(CHIP_SUB[c])}</span>
            </button>
          );
        })}
      </div>
      <p className="mt-2 px-1 text-xs break-keep text-pretty text-muted" data-temp-chip-line>
        {t(CHIP_LINE[draft.chip])}
      </p>
      {tryout && (
        <p className="mt-1 px-1 text-xs break-keep text-pretty text-muted" data-temp-off="tryout">
          {t("격리 수정을 사용할 수 없습니다 · {why}", { why: tryout.text })}
          {tryout.english && <span className="mt-0.5 block font-mono break-all">{tryout.english}</span>}
        </p>
      )}

      {custom && (
        <Section title={t("규칙")} data-temp-custom>
          <div className="rounded-xl bg-surface">
            <Rule
              rule="read"
              name={t("읽을 수 있는 곳")}
              value={draft.read}
              options={[
                ["temp", t("임시 폴더 전용")],
                ["allow", t("선택한 폴더 포함")],
              ]}
              onChange={(read) => set({ read })}
            />
            <Rule
              rule="memory"
              name={t("기억·지침")}
              note={draft.memory === "copy" ? t("내 지침과 선택한 폴더의 지침·기억을 복사본으로 읽습니다") : undefined}
              value={draft.memory}
              options={[
                ["none", t("안 읽음")],
                ["copy", t("복사본")],
              ]}
              onChange={(memory) => set({ memory })}
            />
            <Rule
              rule="mcp"
              name={t("MCP 서버")}
              note={draft.mcp ? t("내 MCP 서버는 샌드박스 밖에서 실행되며 이 규칙을 따르지 않습니다") : undefined}
              value={draft.mcp ? "on" : "off"}
              options={[
                ["off", t("끔")],
                ["on", t("켬")],
              ]}
              onChange={(v) => set({ mcp: v === "on" })}
            />
            <Rule
              rule="net"
              name={t("명령의 인터넷")}
              note={draft.net ? t("명령이 접속하는 호스트마다 휴대폰에 묻습니다") : t("명령의 접속과 웹 검색·가져오기를 차단합니다")}
              value={draft.net ? "on" : "off"}
              options={[
                ["on", t("허용")],
                ["off", t("차단")],
              ]}
              onChange={(v) => set({ net: v === "on" })}
            />
            <Rule
              rule="erase"
              name={t("삭제 시점")}
              value={draft.erase}
              options={[
                ["end", t("종료 시 즉시")],
                ["reboot", t("재부팅 시")],
              ]}
              onChange={(erase) => set({ erase })}
            />
            <Rule
              rule="place"
              name={t("저장 위치")}
              note={draft.place === "disk" ? t("디스크의 /tmp에 둡니다. 큰 빌드처럼 용량이 큰 작업에 사용합니다") : t("메모리에 두고 디스크에 기록하지 않습니다")}
              value={draft.place}
              options={[
                ["memory", t("메모리")],
                ["disk", t("디스크")],
              ]}
              onChange={(place) => set({ place })}
            />
          </div>
        </Section>
      )}

      {gives && (
        <Section title={draft.chip === "tryout" ? t("격리 수정할 폴더") : t("읽을 폴더 {n}/{max}", { n: draft.folders.length, max: FOLDERS_MAX })} data-temp-folders>
          <div className="mb-2 flex items-center gap-2 rounded-xl border border-line bg-surface px-3">
            <Icon.search className="size-4 text-muted" />
            <input {...NO_AUTOFILL} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("폴더 찾기")} className="w-full bg-transparent py-2.5 text-[16px] outline-none" />
          </div>
          <div className="overflow-hidden rounded-xl border border-line bg-surface">
            {listed.map((f) => {
              const on = chosen(f);
              const tried = custom && draft.tried.includes(f);
              return (
                <div key={f} className="border-b border-line last:border-0">
                  <button
                    onClick={() => toggle(f)}
                    disabled={disabled || (!on && full)}
                    role={draft.chip === "tryout" ? "radio" : "checkbox"}
                    aria-checked={on}
                    className={`flex w-full items-center gap-3 px-3 py-2.5 text-left disabled:opacity-50 ${on ? "bg-accent-soft" : ""}`}
                    data-temp-folder={f}
                  >
                    <Icon.folder className="size-4 shrink-0 text-muted" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px]">{placeLabel(f)}</span>
                      <span className="block truncate text-xs text-muted">{shortPath(f)}</span>
                    </span>
                    {on && <Icon.check className="size-4 shrink-0 text-accent" />}
                  </button>
                  {on && custom && (
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-accent-soft/40 py-2 pr-3 pl-10" data-temp-folder-mode={f}>
                      <span className="text-xs text-muted">{tried ? t("변경 사항은 이 세션 층에 저장") : t("제자리에서 읽기 전용")}</span>
                      {tryout && !tried ? (
                        <span className="text-xs text-muted">{t("읽기 전용")}</span>
                      ) : (
                        <Segmented
                          value={tried ? "tryout" : "read"}
                          options={[
                            ["read", t("읽기 전용")],
                            ["tryout", t("격리 수정")],
                          ]}
                          onChange={(v) => set({ tried: v === "tryout" ? [...draft.tried, f] : draft.tried.filter((x) => x !== f) })}
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {listed.length === 0 && <ListEmpty>{t("선택할 수 있는 폴더가 없습니다")}</ListEmpty>}
          </div>
          <p className="mt-1.5 px-1 text-xs break-keep text-pretty text-muted">
            {folderNote} {t("큰 폴더를 추가하면 명령마다 늦게 시작하므로 필요한 폴더만 선택하세요.")}
          </p>
        </Section>
      )}

      {custom && (
        <Section title={t("차단 대상")} data-temp-blocks>
          <div className="rounded-xl bg-surface">
            <div className="border-b border-line px-3.5 py-2.5">
              <span className="block text-[15px]">{t("비밀 파일 · 로그인 정보 · Claude Code 폴더 · ccrc 폴더")}</span>
              <span className="block text-xs text-muted">{t("늘 차단합니다")}</span>
            </div>
            {(
              [
                ["handoff", "HANDOFF.md", t("인계 문서")],
                ["memoryDirs", "memory/", t("기억 폴더")],
              ] as const
            ).map(([key, name, what]) => (
              <button
                key={key}
                role="switch"
                aria-checked={draft[key]}
                disabled={disabled}
                onClick={() => set(key === "handoff" ? { handoff: !draft.handoff } : { memoryDirs: !draft.memoryDirs })}
                className="flex w-full items-center gap-3 border-b border-line px-3.5 py-2.5 text-left"
                data-temp-keep={key}
              >
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-[14px]">{name}</span>
                  <span className="block text-xs text-muted">{draft[key] ? t("{what} · 차단", { what }) : t("{what} · 차단 안 함", { what })}</span>
                </span>
                <Switch on={draft[key]} />
              </button>
            ))}
            {draft.block.map((b) => (
              <ListRow key={b} data-temp-block={b} title={<span className="font-mono text-[14px]">{b}</span>} detail={b.startsWith("/") ? t("경로") : t("모든 폴더의 이 이름")} action={t("제거")} onAction={() => set({ block: draft.block.filter((x) => x !== b) })} />
            ))}
          </div>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <input
              {...NO_AUTOFILL}
              value={entry}
              onChange={(e) => {
                setEntry(e.target.value);
                setRefused(undefined);
              }}
              placeholder="*.sqlite"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="done"
              aria-label={t("차단할 경로나 파일 이름")}
              aria-invalid={Boolean(refused)}
              aria-describedby={refused ? `${id}-refused` : undefined}
              className={`min-w-0 flex-1 rounded-xl border bg-surface px-3 py-2.5 font-mono text-[16px] outline-none ${refused ? "border-danger" : "border-line focus:border-accent"}`}
              data-temp-block-entry
            />
            <Button kind="primary" disabled={disabled || !entry.trim() || draft.block.length >= BLOCK_MAX}>
              {t("추가")}
            </Button>
          </form>
          {refused && (
            <p id={`${id}-refused`} className="mt-1 px-1 text-xs text-danger" data-temp-block-refused>
              {refused}
            </p>
          )}
        </Section>
      )}

      <div className="mt-4 rounded-xl bg-surface">
        <button role="switch" aria-checked={again} onClick={() => onAgain(!again)} className="flex w-full items-center gap-3 p-3.5 text-left" data-temp-again>
          <span className="min-w-0 flex-1">
            <span className="block text-[15px]">{t("다음에도 이 설정 사용")}</span>
            <span className="block text-xs break-keep text-pretty text-muted">{t("규칙만 이 기기에 저장합니다. 대화 내용은 저장하지 않습니다")}</span>
          </span>
          <Switch on={again} />
        </button>
      </div>
      <p className="mt-2 px-1 text-xs text-muted" data-temp-erase-line>
        {t("임시 폴더 · {erase}", { erase: eraseName(draftErase(draft)) })}
      </p>
      {error && (
        <p role="alert" className="selectable mt-2 px-1 text-xs break-words text-danger" data-temp-error>
          {error}
        </p>
      )}
    </div>
  );
}
