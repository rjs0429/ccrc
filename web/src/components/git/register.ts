import type { SessionSummary } from "../../../../broker/src/protocol.ts";
import type { AppState } from "../../state.ts";
import { registerTool } from "../frame/toolTabs.ts";
import { Icon } from "../ui.tsx";

const listed = new WeakMap<readonly SessionSummary[], Map<string, boolean>>();

// A conversation has the tab unless the session list shows its session outside git (Claude Code records the branch it
// works on, none outside a repository), temporary or without its folder. A session the list does not show yet has it.
function inGit(sessionId: string, app: AppState): boolean {
  if (app.chat?.sessionId === sessionId && app.chat.state?.temp) return false;
  const list = app.sessions;
  if (!list) return true;
  let known = listed.get(list);
  if (!known) {
    known = new Map(list.map((s) => [s.id, Boolean(s.branch) && !s.temp && !s.folderMissing]));
    listed.set(list, known);
  }
  return known.get(sessionId) ?? true;
}

registerTool({
  id: "git",
  order: 30,
  name: () => "Git",
  icon: Icon.branch,
  available: (place, app) => place.kind === "chat" && inGit(place.sessionId, app),
  tabOnly: true,
  load: () => import("./GitTab.tsx"),
});
