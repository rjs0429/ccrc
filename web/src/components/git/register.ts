import type { SessionSummary } from "../../../../broker/src/protocol.ts";
import type { AppState } from "../../state.ts";
import { registerTool } from "../frame/toolTabs.ts";
import { Icon } from "../ui.tsx";

const listed = new WeakMap<readonly SessionSummary[], Map<string, boolean>>();

// A conversation has the tab unless the session list shows its session temporary or without its folder. A folder
// outside git has it too, for the repositories it may hold.
function usable(sessionId: string, app: AppState): boolean {
  if (app.chat?.sessionId === sessionId && app.chat.state?.temp) return false;
  const list = app.sessions;
  if (!list) return true;
  let known = listed.get(list);
  if (!known) {
    known = new Map(list.map((s) => [s.id, !s.temp && !s.folderMissing]));
    listed.set(list, known);
  }
  return known.get(sessionId) ?? true;
}

registerTool({
  id: "git",
  order: 30,
  name: () => "Git",
  icon: Icon.branch,
  available: (place, app) => place.kind === "chat" && usable(place.sessionId, app),
  tabOnly: true,
  load: () => import("./GitTab.tsx"),
});
