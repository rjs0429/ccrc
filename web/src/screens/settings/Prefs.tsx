import { useState } from "react";
import { api, ApiError, type HistoryEntry } from "../../api.ts";
import { setLine, showBand, useLine } from "../../components/frame/changes.ts";
import { t, tc } from "../../i18n/index.ts";
import { getPrefs, setPrefs, usePrefs } from "../../prefs.ts";
import { refreshOptions, refreshSessions, useApp } from "../../state.ts";
import { SectionTitle, SwitchCard, showError } from "./common.tsx";

type Local = "enterToSend" | "thinkingOpen";

// A choice kept on this device: it shows in its row, whose undo is a change of its own.
function changePref(key: Local, next: boolean): void {
  const before = getPrefs()[key];
  setPrefs({ [key]: next });
  setLine(`pref:${key}`, { state: "done", before, after: next, undo: () => changePref(key, before) });
}

// The pin follows VS Code's claudeCode.pinPrompt until it is set here: its row shows the value in force, and its undo
// puts back what was kept, which may be nothing.
function changePin(next: boolean | undefined, vscode: boolean | undefined): void {
  const shown = (kept: boolean | undefined) => kept ?? vscode ?? true;
  const before = getPrefs().pinPrompt;
  setPrefs({ pinPrompt: next });
  setLine("pref:pinPrompt", { state: "done", before: shown(before), after: shown(next), undo: () => changePin(before, vscode) });
}

export function PrefsSection() {
  const prefs = usePrefs();
  const line = useLine("pref:enterToSend");
  return (
    <section className="space-y-2">
      <SectionTitle>{t("입력")}</SectionTitle>
      <SwitchCard
        setting="enter-to-send"
        title={t("Enter로 보내기")}
        detail={t("켜면 Shift+Enter로 줄을 바꿉니다. 끄면 ⌘/Ctrl+Enter로 보냅니다.")}
        on={prefs.enterToSend}
        line={line}
        onToggle={() => changePref("enterToSend", !prefs.enterToSend)}
      />
    </section>
  );
}

export function ChatSection() {
  const prefs = usePrefs();
  const vscodePin = useApp((s) => s.options?.vscodeChat?.pinPrompt);
  const pin = prefs.pinPrompt ?? vscodePin ?? true;
  const pinLine = useLine("pref:pinPrompt");
  const line = useLine("pref:thinkingOpen");
  return (
    <section className="space-y-2">
      <SectionTitle>{tc("settings section", "대화")}</SectionTitle>
      <SwitchCard
        setting="pin-prompt"
        title={t("내 메시지를 맨 위에 고정")}
        detail={t(
          "Claude의 답을 스크롤하는 동안 그 답을 요청한 내 메시지를 대화 맨 위에 표시합니다. 변경하기 전에는 VS Code의 claudeCode.pinPrompt를 따릅니다.",
        )}
        on={pin}
        line={pinLine}
        onToggle={() => changePin(!pin, vscodePin)}
      />
      <SwitchCard
        setting="thinking-open"
        title={t("Thinking 펼쳐서 표시")}
        detail={t("대화와 에이전트 기록의 Thinking을 처음부터 펼쳐서 표시합니다.")}
        on={prefs.thinkingOpen}
        line={line}
        onToggle={() => changePref("thinkingOpen", !prefs.thinkingOpen)}
      />
    </section>
  );
}

const BROKER_SWITCHES = {
  vscodeArchive: { set: api.setVscodeArchive, attr: "vscode-archive", sessions: true },
  continueAfterVscode: { set: api.setContinueAfterVscode, attr: "continue-after-vscode", sessions: false },
};

const UNWRITABLE = () => ({ config_unwritable: t("노트북에서 ccrc 설정 파일을 저장하지 못했습니다") });

// A broker setting, so every device follows it; a broker without it shows no switch. Its row's undo goes through the
// settings history, which leaves a value another device or the laptop set since.
function BrokerSwitch({ name, title, detail }: { name: keyof typeof BROKER_SWITCHES; title: string; detail: string }) {
  const saved = useApp((s) => s.options?.[name]);
  const [wanted, setWanted] = useState<boolean>();
  const line = useLine(`ccrc:${name}`);
  const on = wanted ?? saved === true;
  if (saved === undefined) return null;
  const { set, attr, sessions } = BROKER_SWITCHES[name];
  const id = `ccrc:${name}`;
  const settled = () => void Promise.all([refreshOptions(), sessions && refreshSessions()]).then(() => setWanted(undefined));
  const shown = (before: boolean, after: boolean, entry?: HistoryEntry) =>
    setLine(id, { state: "done", before, after, undo: () => (entry ? takeBack(entry, before, after) : turn(before)) });
  const takeBack = (entry: HistoryEntry, before: boolean, after: boolean) => {
    setLine(id, { state: "busy", before, after });
    setWanted(before);
    api.undoChange(entry.id).then(
      (r) => {
        shown(after, before, r.entries[0]);
        settled();
      },
      (e: unknown) => {
        setWanted(undefined);
        if (e instanceof ApiError && e.status === 409) {
          setLine(id, { state: "conflict", error: t("그동안 다른 곳에서 변경된 값을 그대로 둡니다") });
          showBand({ tone: "warn", text: t("그동안 다른 곳에서 변경되어 되돌리지 않았습니다 · {label}", { label: title }) });
          return settled();
        }
        setLine(id, { state: "failed", retry: () => takeBack(entry, before, after) });
        showError(e, UNWRITABLE());
      },
    );
  };
  const turn = (next: boolean) => {
    const before = on;
    setWanted(next);
    set(next).then(
      (r) => {
        shown(before, next, r.entry);
        settled();
      },
      (e: unknown) => {
        setWanted(undefined);
        setLine(id, { state: "failed", retry: () => turn(next) });
        showError(e, UNWRITABLE());
      },
    );
  };
  return <SwitchCard setting={attr} title={title} detail={detail} on={on} line={line} onToggle={() => turn(!on)} />;
}

export function ListSection() {
  const shown = useApp((s) => s.options?.vscodeArchive !== undefined);
  if (!shown) return null;
  return (
    <section className="space-y-2">
      <SectionTitle>{t("세션 목록")}</SectionTitle>
      <BrokerSwitch
        name="vscodeArchive"
        title={t("VS Code에서 보관한 세션도 보관으로 표시")}
        detail={t(
          "VS Code의 Claude Code 확장에서 보관한 세션을 이 목록에서도 보관됨으로 표시합니다. 확장이 한동안 사용하지 않아 자동으로 보관한 세션(기본 14일)도 포함됩니다. VS Code의 보관은 읽기만 하고 변경하지 않습니다.",
        )}
      />
    </section>
  );
}

export function VscodeSection() {
  const shown = useApp((s) => s.options?.continueAfterVscode !== undefined);
  if (!shown) return null;
  return (
    <section className="space-y-2">
      <SectionTitle>VS Code</SectionTitle>
      <BrokerSwitch
        name="continueAfterVscode"
        title={t("VS Code를 닫아도 하던 턴 계속")}
        detail={t(
          "Claude가 작업하는 중에 VS Code의 탭이나 창을 닫아도 그 턴을 계속 실행합니다. 20초 안에 VS Code에서 다시 열면 거기서, 아니면 노트북의 ccrc가 실행합니다. 끄면 VS Code 창을 다시 불러올 때만 VS Code 설정대로 계속합니다. 중지를 누른 후 닫은 턴은 계속하지 않습니다.",
        )}
      />
    </section>
  );
}
