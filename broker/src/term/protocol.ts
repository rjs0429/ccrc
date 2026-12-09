// The terminal host's protocol and the phone's. The host (`ccrc term-host`) holds the terminals in a process of its own,
// outside the broker's service, and speaks one JSON object per line on a 0600 socket. It outlives broker updates, so
// TERM_PROTO changes only for a break; what is added later is named in caps. A window speaks the TermClientMsg and
// TermServerMsg frames on /ws/term. Nothing here may import Node modules: the web app reads it too.

export const TERM_PROTO = 1;
// history: past lines of a terminal on request; restart: a new shell in a terminal whose shell ended.
export const TERM_CAPS: readonly string[] = ["history", "restart"];

// Terminals a host keeps, those whose shell ended counted.
export const TERM_MAX = 8;
export const TERM_SCROLLBACK = 5000;
export const TERM_REPLAY_LINES = 500;
// Output a window has not acknowledged past HIGH pauses the terminal's program until it is below LOW again; a window
// acknowledges every TERM_ACK_CHARS characters it has written to its screen.
export const TERM_HIGH_CHARS = 100_000;
export const TERM_LOW_CHARS = 5_000;
export const TERM_ACK_CHARS = 5_000;
export const TERM_INPUT_MAX = 64 * 1024;
export const TERM_NAME_MAX = 64;
export const TERM_COLS_MAX = 500;
export const TERM_ROWS_MAX = 300;
export const TERM_IDLE_HOURS = 24;
export const TERM_ID = /^[0-9a-f]{12}$/;
// A conversation's session id, which a terminal opened from it keeps.
export const TERM_SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TermExit {
  code: number;
  signal?: number;
  at: number;
}

export interface TermInfo {
  id: string;
  // The name given from the phone, and the title the program set (OSC 0 or 2).
  name?: string;
  title?: string;
  // Where the shell is: its working folder, else what it said last (OSC 7).
  cwd: string;
  // The folder it was opened in, and the conversation it was opened from; both stay through `cd` and restarts.
  startCwd: string;
  session?: string;
  shell: string;
  // The program in front, as the terminal names it (bash, vim, node).
  program?: string;
  cols: number;
  rows: number;
  createdAt: number;
  // The last input, output, attach or detach.
  activeAt: number;
  // A window shows it now.
  attached: boolean;
  // Set once its shell ended; it stays listed, its output readable, for an hour, until closed or until a new terminal
  // past TERM_MAX takes its place.
  exit?: TermExit;
}

export type TermError =
  | "not_found"
  | "too_many"
  | "invalid"
  | "bad_cwd"
  | "ended"
  | "running"
  | "spawn_failed"
  | "not_attached";

export interface TermHistory {
  // The last `lines` rows of the terminal's normal screen and scrollback, as text with its escape sequences (the
  // alternate screen and the modes left out): write it into a terminal of the same width to show it.
  text: string;
  lines: number;
  // Older rows are kept beyond these.
  more: boolean;
}

// What the broker asks of the host. A request with rid is answered by a "re" line with the same rid.
export type HostRequest =
  | { t: "list"; rid?: number }
  | { t: "create"; rid?: number; cwd: string; cols: number; rows: number; name?: string; session?: string; device: string }
  | { t: "attach"; rid?: number; id: string; client: string; cols: number; rows: number; device: string }
  | { t: "detach"; id: string; client: string }
  | { t: "input"; id: string; data: string }
  | { t: "resize"; id: string; cols: number; rows: number }
  | { t: "ack"; id: string; client: string; chars: number }
  | { t: "kill"; rid?: number; id: string; device: string }
  | { t: "rename"; rid?: number; id: string; name: string }
  | { t: "restart"; rid?: number; id: string; cols: number; rows: number; device: string }
  | { t: "history"; rid?: number; id: string; lines: number }
  | { t: "config"; idleHours: number }
  | { t: "quit"; rid?: number; by: string };

// What the host sends: hello first, then answers and events. A client is one window's connection, named by the broker.
export type HostEvent =
  | { t: "hello"; proto: number; caps: string[]; pid: number; version?: string; codeRoot: string; startedAt: number }
  | { t: "re"; rid: number; error?: TermError; terminal?: TermInfo; terminals?: TermInfo[]; history?: TermHistory }
  // The whole list, whenever a terminal comes, goes, ends or changes name, title, folder or program in front.
  | { t: "list"; terminals: TermInfo[] }
  // The screen and the last TERM_REPLAY_LINES rows above it, to write into an empty terminal of cols x rows; data
  // that follows goes on from it.
  | { t: "replay"; id: string; client: string; data: string; cols: number; rows: number }
  | { t: "data"; id: string; client: string; data: string }
  // Another client attached to the terminal.
  | { t: "detached"; id: string; client: string }
  | { t: "exit"; id: string; code: number; signal?: number };

// What the broker says of the host on /api/terminals: version is the ccrc it runs (older than the broker's after an
// update, until it is restarted); scope: it runs in a systemd scope of its own, so restarting ccrc.service leaves it;
// stale: its version is not the broker's.
export interface TermHostInfo {
  pid: number;
  version?: string;
  proto: number;
  scope: boolean;
  stale?: boolean;
}

// Where a terminal was opened and whether its shell runs: what a conversation's header counts.
export interface TermPlace {
  startCwd: string;
  session?: string;
  running: boolean;
}

// What the window in use hears of the terminals (terminals_changed). on: the `terminal` setting; allowed: its device may
// use them; terminals: each one's place, while both hold.
export interface TermOverview {
  count: number;
  running: number;
  on: boolean;
  allowed: boolean;
  terminals?: TermPlace[];
}

// GET /api/terminals. enabled: the `terminal` setting; allowed: this device may use them (terminalDevices); stepUp: a
// remote device connects to /ws/term, opens a terminal or starts its shell again only within `minutes` of a passkey
// confirming the login.
export interface TermsView {
  enabled: boolean;
  allowed?: boolean;
  stepUp?: { due: boolean; minutes: number };
  max?: number;
  idleHours?: number;
  host?: TermHostInfo;
  terminals?: TermInfo[];
}

// Frames a window sends on /ws/term. Every terminal of the connection is attached on its own.
export type TermClientMsg =
  | { t: "attach"; id: string; cols: number; rows: number }
  | { t: "detach"; id: string }
  | { t: "input"; id: string; data: string }
  | { t: "resize"; id: string; cols: number; rows: number }
  | { t: "ack"; id: string; chars: number }
  | { t: "history"; rid: number; id: string; lines: number }
  | { t: "ping" };

export type TermServerMsg =
  | { t: "ready"; caps: string[]; terminals: TermInfo[] }
  | { t: "list"; terminals: TermInfo[] }
  | { t: "replay"; id: string; data: string; cols: number; rows: number }
  | { t: "data"; id: string; data: string }
  | { t: "detached"; id: string }
  | { t: "exit"; id: string; code: number; signal?: number }
  | ({ t: "history"; rid: number; id: string } & TermHistory)
  | { t: "error"; id?: string; rid?: number; error: TermError | "host_unavailable" }
  // The host went away; every terminal it held is gone.
  | { t: "host_down" }
  | { t: "pong" };

// Codes /ws/term closes with. 4000, 4001 and 4003 mean what they mean on /ws; behind: the window let far too much
// output pile up unread, and connects again.
export const TERM_CLOSE = {
  windowTaken: 4000,
  login: 4001,
  passkey: 4003,
  off: 4010,
  stepUp: 4011,
  notWindow: 4012,
  device: 4013,
  behind: 1013,
} as const;
