import { setLine, useLine } from "../../components/frame/changes.ts";
import { ChangeLine, Shift, changedMark } from "../../components/frame/Frame.tsx";
import { Choice, Icon, Row, Sheet } from "../../components/ui.tsx";
import { autoLang, setLangPref } from "../../i18n/device.ts";
import { LANG_NAMES, LANG_PREFS, t, type LangPref } from "../../i18n/index.ts";
import { useLayerState } from "../../nav.ts";
import { getPrefs, usePrefs } from "../../prefs.ts";

const prefOf = (saved: unknown): LangPref => (LANG_PREFS.includes(saved as LangPref) ? (saved as LangPref) : "auto");
const nameOf = (p: LangPref) => (p === "auto" ? t("자동") : LANG_NAMES[p]);

// Picks the app's language; the row shows the change in the language it changed to, with its undo.
function choose(p: LangPref): void {
  const before = prefOf(getPrefs().lang);
  if (before === p) return;
  setLangPref(p);
  setLine("pref:lang", { state: "done", before, after: p, undo: () => choose(before) });
}

// Kept on this device, so the login screen shows it too. The row is named in both languages and each choice in its own
// language, for a reader of either; the hint names the languages in the screen's.
export function LanguageRow() {
  const pref = prefOf(usePrefs().lang);
  const line = useLine("pref:lang");
  const [open, setOpen] = useLayerState<"open">("language");
  const pick = (p: LangPref) => {
    setOpen(null);
    choose(p);
  };
  return (
    <div data-setting="language" data-line-for="language" data-changed={changedMark(line)}>
      {line ? (
        <div className="border-b border-line">
          <button onClick={() => setOpen("open")} className="flex w-full items-center justify-between px-1 pt-3 pb-1 text-left">
            <span className="text-[15px]">{t("언어 / Language")}</span>
            <span className="flex items-center gap-1 text-sm text-muted">
              {nameOf(pref)}
              <Icon.chevronRight className="size-4" />
            </span>
          </button>
          <div className="px-1 pb-3">
            <ChangeLine line={line} text={<Shift before={nameOf(line.before as LangPref)} after={nameOf(line.after as LangPref)} />} />
          </div>
        </div>
      ) : (
        <Row label={t("언어 / Language")} value={nameOf(pref)} onClick={() => setOpen("open")} />
      )}
      {open && (
        <Sheet title={t("언어 / Language")} onClose={() => setOpen(null)}>
          <div className="space-y-0.5" data-language-sheet>
            <Choice
              label={t("자동 (기기 언어)")}
              hint={t("기기 언어가 한국어면 한국어, 아니면 영어로 표시됩니다. 지금 {lang}", { lang: autoLang() === "ko" ? t("한국어") : t("영어") })}
              selected={pref === "auto"}
              onClick={() => pick("auto")}
            />
            <Choice label={LANG_NAMES.ko} selected={pref === "ko"} onClick={() => pick("ko")} />
            <Choice label={LANG_NAMES.en} selected={pref === "en"} onClick={() => pick("en")} />
          </div>
        </Sheet>
      )}
    </div>
  );
}
