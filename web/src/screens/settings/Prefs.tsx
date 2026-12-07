import { useState } from "react";
import { api } from "../../api.ts";
import { t, tc } from "../../i18n/index.ts";
import { setPrefs, usePrefs } from "../../prefs.ts";
import { refreshOptions, refreshSessions, useApp } from "../../state.ts";
import { SectionTitle, Switch, showError } from "./common.tsx";

export function PrefsSection() {
  const prefs = usePrefs();
  return (
    <section className="space-y-2">
      <SectionTitle>{t("입력")}</SectionTitle>
      <button
        role="switch"
        aria-checked={prefs.enterToSend}
        onClick={() => setPrefs({ enterToSend: !prefs.enterToSend })}
        className="flex w-full items-center gap-3 rounded-xl bg-surface p-3.5 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-[15px]">{t("Enter로 보내기")}</span>
          <span className="block text-xs text-muted">{t("켜면 Shift+Enter로 줄을 바꿉니다. 끄면 ⌘/Ctrl+Enter로 보냅니다.")}</span>
        </span>
        <Switch on={prefs.enterToSend} />
      </button>
    </section>
  );
}

export function ChatSection() {
  const prefs = usePrefs();
  const vscodePin = useApp((s) => s.options?.vscodeChat?.pinPrompt);
  const pin = prefs.pinPrompt ?? vscodePin ?? true;
  return (
    <section className="space-y-2">
      <SectionTitle>{tc("settings section", "대화")}</SectionTitle>
      <button
        role="switch"
        aria-checked={pin}
        onClick={() => setPrefs({ pinPrompt: !pin })}
        className="flex w-full items-center gap-3 rounded-xl bg-surface p-3.5 text-left"
        data-setting="pin-prompt"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-[15px]">{t("내 메시지를 맨 위에 고정")}</span>
          <span className="block text-xs break-keep text-pretty text-muted">
            {t("Claude의 답을 스크롤하는 동안 그 답을 부른 내 메시지를 대화 맨 위에 보입니다. 바꾸기 전에는 VS Code의 claudeCode.pinPrompt를 따릅니다.")}
          </span>
        </span>
        <Switch on={pin} />
      </button>
      <button
        role="switch"
        aria-checked={prefs.thinkingOpen}
        onClick={() => setPrefs({ thinkingOpen: !prefs.thinkingOpen })}
        className="flex w-full items-center gap-3 rounded-xl bg-surface p-3.5 text-left"
        data-setting="thinking-open"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-[15px]">{t("Thinking 펼쳐 보기")}</span>
          <span className="block text-xs break-keep text-pretty text-muted">{t("대화와 에이전트 기록의 Thinking을 처음부터 펼쳐 보여 줍니다.")}</span>
        </span>
        <Switch on={prefs.thinkingOpen} />
      </button>
    </section>
  );
}

const BROKER_SWITCHES = {
  vscodeArchive: { set: api.setVscodeArchive, attr: "vscode-archive", sessions: true },
  continueAfterVscode: { set: api.setContinueAfterVscode, attr: "continue-after-vscode", sessions: false },
};

// A broker setting, so every device follows it; a broker without it shows no switch.
function BrokerSwitch({ name, title, detail }: { name: keyof typeof BROKER_SWITCHES; title: string; detail: string }) {
  const saved = useApp((s) => s.options?.[name]);
  const [wanted, setWanted] = useState<boolean>();
  const on = wanted ?? saved === true;
  if (saved === undefined) return null;
  const { set, attr, sessions } = BROKER_SWITCHES[name];
  const turn = () => {
    const next = !on;
    setWanted(next);
    set(next).then(
      () => void Promise.all([refreshOptions(), sessions && refreshSessions()]).then(() => setWanted(undefined)),
      (e: unknown) => {
        setWanted(undefined);
        showError(e, { config_unwritable: t("노트북에서 ccrc 설정 파일을 쓰지 못했습니다") });
      },
    );
  };
  return (
    <button role="switch" aria-checked={on} onClick={turn} className="flex w-full items-center gap-3 rounded-xl bg-surface p-3.5 text-left" data-setting={attr}>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px]">{title}</span>
        <span className="block text-xs break-keep text-pretty text-muted">{detail}</span>
      </span>
      <Switch on={on} />
    </button>
  );
}

export function ListSection() {
  const shown = useApp((s) => s.options?.vscodeArchive !== undefined);
  if (!shown) return null;
  return (
    <section className="space-y-2">
      <SectionTitle>{t("세션 목록")}</SectionTitle>
      <BrokerSwitch
        name="vscodeArchive"
        title={t("VS Code에서 보관한 세션도 보관으로 보기")}
        detail={t(
          "VS Code의 Claude Code 확장에서 보관한 세션을 이 목록에서도 보관됨으로 보입니다. 확장이 한동안 쓰지 않아 자동으로 보관한 세션(기본 14일)도 들어옵니다. VS Code의 보관은 읽기만 하고 바꾸지 않습니다.",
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
          "Claude가 일하는 중에 VS Code의 탭이나 창을 닫아도 그 턴을 이어서 돌립니다. 20초 안에 VS Code에서 다시 열면 거기서, 아니면 노트북의 ccrc가 돌립니다. 끄면 VS Code 창을 다시 불러올 때만 VS Code 설정대로 이어 갑니다. 정지를 누른 뒤 닫은 턴은 이어 가지 않습니다.",
        )}
      />
    </section>
  );
}
