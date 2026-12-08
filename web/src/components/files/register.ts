import { t } from "../../i18n/index.ts";
import type { AppState } from "../../state.ts";
import { registerTool, type ToolPlace } from "../frame/toolTabs.ts";
import { Icon } from "../ui.tsx";

// A temporary session's files open in the viewer over it, by the rule of its own folders.
const temporary = (app: AppState, sessionId: string): boolean =>
  Boolean((app.chat?.sessionId === sessionId ? app.chat.state?.temp : undefined) ?? app.sessions?.find((s) => s.id === sessionId)?.temp);

export const filesAvailable = (place: ToolPlace, app: AppState): boolean => place.kind === "home" || (Boolean(place.cwd) && !temporary(app, place.sessionId));

registerTool({
  id: "files",
  order: 10,
  name: () => t("파일"),
  icon: Icon.folder,
  available: filesAvailable,
  tabOnly: (place) => place.kind === "home",
  load: () => import("./FilesTab.tsx"),
});
