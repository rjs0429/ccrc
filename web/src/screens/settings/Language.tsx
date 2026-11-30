import { Choice, Row, Sheet } from "../../components/ui.tsx";
import { autoLang, setLangPref } from "../../i18n/device.ts";
import { LANG_NAMES, LANG_PREFS, t, type LangPref } from "../../i18n/index.ts";
import { useLayerState } from "../../nav.ts";
import { usePrefs } from "../../prefs.ts";

// Kept on this device, so the login screen shows it too. The row is named in both languages and each choice in its own
// language, for a reader of either; the hint names the languages in the screen's.
export function LanguageRow() {
  const saved = usePrefs().lang;
  const pref: LangPref = LANG_PREFS.includes(saved) ? saved : "auto";
  const [open, setOpen] = useLayerState<"open">("language");
  const pick = (p: LangPref) => {
    setOpen(null);
    setLangPref(p);
  };
  return (
    <>
      <Row label={t("언어 / Language")} value={pref === "auto" ? t("자동") : LANG_NAMES[pref]} onClick={() => setOpen("open")} />
      {open && (
        <Sheet title={t("언어 / Language")} onClose={() => setOpen(null)}>
          <div className="space-y-0.5" data-language-sheet>
            <Choice
              label={t("자동 (기기 언어)")}
              hint={t("기기 언어가 한국어면 한국어, 아니면 영어로 보입니다. 지금 {lang}", { lang: autoLang() === "ko" ? t("한국어") : t("영어") })}
              selected={pref === "auto"}
              onClick={() => pick("auto")}
            />
            <Choice label={LANG_NAMES.ko} selected={pref === "ko"} onClick={() => pick("ko")} />
            <Choice label={LANG_NAMES.en} selected={pref === "en"} onClick={() => pick("en")} />
          </div>
        </Sheet>
      )}
    </>
  );
}
