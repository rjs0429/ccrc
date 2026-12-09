import { t } from "../../i18n/index.ts";
import type { AppState } from "../../state.ts";
import { registerTool } from "../frame/toolTabs.ts";
import { Icon } from "../ui.tsx";
import { termCount } from "./count.ts";

// Terminals are for a device the laptop lets use them; a passkey confirmation that is due is asked when the tab opens.
export const terminalsHere = (app: AppState): boolean => Boolean(app.terminals?.on && app.terminals.allowed);

registerTool({
  id: "terminal",
  order: 20,
  name: () => t("터미널"),
  icon: Icon.terminal,
  available: (_place, app) => terminalsHere(app),
  count: (place, app) => (place.kind === "chat" ? termCount(app.terminals, place.sessionId, place.cwd) : 0),
  load: () => import("./TerminalTab.tsx"),
});
