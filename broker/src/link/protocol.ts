import fs from "node:fs";
import path from "node:path";
import { paths } from "../paths.ts";

// Frames on the socket between a wrapper (one VS Code conversation process) and the broker,
// one JSON object per line. Lines copied from either side of the conversation travel unparsed
// as "m"; "t" is written last so a copied line can never rename its frame.

export const LINK_VERSION = 1;

// Prefix of the request ids the broker gives its own control requests.
export const REMOTE_PREFIX = "ccrc-";

export type Party = "host" | "remote" | "cli";

export interface Hello {
  t: "hello";
  v: number;
  wpid: number;
  cwd: string;
  args: string[];
  // Session the conversation process is known to run, if any.
  sessionId?: string;
  // Session the wrapper waits to start until the broker hands it over.
  claim?: string;
  // What this wrapper passes on beyond what LINK_VERSION promises: "fast_mode" and "thinking" changes,
  // "background_tasks" for a call in the foreground, "workspace_diff" reads, "side_question"s with their progress and
  // cancelling, and "claude_push": it tells Claude what became of a PushNotification call as the broker's claude_push
  // frames say. "hand_over": it ends its resting Claude Code when asked; "claim_notice": it shows claim_ok's notice and
  // names the copy it starts; "claim_continue": it continues the turn claim_ok says was cut.
  caps?: string[];
}

export type WrapperFrame =
  | Hello
  | { t: "spawned"; cpid: number }
  // A line Claude Code wrote towards VS Code.
  | { t: "out"; m: unknown }
  // A control line VS Code wrote towards Claude Code.
  | { t: "in"; m: unknown }
  // Claude Code's answer to a broker control request.
  | { t: "reply"; m: unknown }
  | { t: "settled"; id: string; by: Party }
  | { t: "dropped"; id: string; from: Party; by: Party }
  | { t: "rejected"; id?: string; reason: string }
  // An MCP input request the wrapper keeps from VS Code, which would decline it, until the broker takes or passes it.
  | { t: "held"; id: string }
  // The wrapper closed its Claude Code's input as hand_over asked; a refusal comes as rejected with the same id.
  | { t: "handed_over"; id: string }
  // hostLeft: VS Code closed Claude Code's input or passed it a signal; running: a turn was under way. Older wrappers send neither.
  | { t: "exit"; code: number | null; signal: string | null; hostLeft?: boolean; running?: boolean }
  // Not a wrapper but a command on this machine (ccrc update, ccrc rollback), instead of hello: which sessions the broker
  // runs are at work. A broker older than the frame does not answer.
  | { t: "ask_working" };

// A session the broker runs that restarting the service would stop at work: in a turn, waiting for answers to its
// requests, or with tasks running in the background.
export interface WorkingSession {
  id: string;
  title?: string;
  cwd: string;
  busy: boolean;
  requests: number;
  tasks: number;
}

export type BrokerFrame =
  | { t: "claim_wait"; ms: number }
  // fork: the session is still held by another process, so Claude Code starts on a copy of it, named `title` when given.
  // notice: what VS Code shows once Claude Code has answered its initialize. continue: the session's last process ended in
  // the middle of a turn, which Claude Code is to run on.
  | { t: "claim_ok"; fork?: boolean; title?: string; notice?: string; continue?: boolean }
  // The session moves to another tab: the wrapper ends its Claude Code if it rests, after VS Code shows the notice.
  | { t: "hand_over"; id: string; notice?: string }
  | { t: "to_cli"; m: Record<string, unknown> }
  // take: the phone answers the held input request; pass: VS Code gets it after all.
  | { t: "take"; id: string }
  | { t: "pass"; id: string }
  // Whether the notifications Claude sends reach a device, and whether the remote user has this session in front of
  // them, so none goes for it; sent after hello and on each change.
  | { t: "claude_push"; on: boolean; watching?: boolean }
  // The answer to ask_working.
  | { t: "working"; sessions: WorkingSession[] };

// The user's runtime folder when there is one, else the ccrc state folder; never a shared folder such as /tmp.
export function linkSocketPath(): string {
  const env = process.env;
  if (env.CCRC_LINK_SOCKET) return env.CCRC_LINK_SOCKET;
  const userRun = `/run/user/${process.getuid?.() ?? 0}`;
  const runtime = paths.runtimeDir || (fs.existsSync(userRun) ? userRun : undefined);
  if (runtime) return path.join(runtime, "ccrc", "link.sock");
  return path.join(paths.stateDir, "link.sock");
}

// Wrappers and the broker only use a socket whose folder belongs to this user and is closed to everyone else.
export function isPrivateDir(dir: string): boolean {
  try {
    const st = fs.lstatSync(dir);
    return st.isDirectory() && st.uid === process.getuid?.() && (st.mode & 0o077) === 0;
  } catch {
    return false;
  }
}
