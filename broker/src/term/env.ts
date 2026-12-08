import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// What a terminal's shell does not get from the broker: ccrc's own variables, Claude Code's and Anthropic's (sign-ins
// and keys among them), VS Code's, and what systemd sets for the service the broker runs as.
const DROPPED = /^(CCRC_|CLAUDE|ANTHROPIC_|VSCODE_)/;
const DROPPED_NAMES = new Set([
  "INVOCATION_ID",
  "JOURNAL_STREAM",
  "MANAGERPID",
  "SYSTEMD_EXEC_PID",
  "NOTIFY_SOCKET",
  "LISTEN_PID",
  "LISTEN_FDS",
  "LISTEN_FDNAMES",
  "WATCHDOG_PID",
  "WATCHDOG_USEC",
  "MEMORY_PRESSURE_WATCH",
  "MEMORY_PRESSURE_WRITE",
  "PWD",
  "OLDPWD",
  "TERM_PROGRAM_VERSION",
  "GIT_ASKPASS",
  "ELECTRON_RUN_AS_NODE",
]);

const exists = (p: string) => fs.existsSync(p);

function executable(p: string | undefined): p is string {
  if (!p || !path.isAbsolute(p)) return false;
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// The user's login shell: $SHELL, else the one the user database names, else /bin/sh.
export function loginShell(env: NodeJS.ProcessEnv = process.env): string {
  if (executable(env.SHELL)) return env.SHELL;
  try {
    const shell = os.userInfo().shell ?? undefined;
    if (executable(shell)) return shell;
  } catch {}
  return "/bin/sh";
}

// The environment a terminal's shell starts with. The runtime folder and the session bus always go along, so that
// `systemctl --user` (and with it `ccrc update`) works in the terminal.
export function shellEnv(base: NodeJS.ProcessEnv, id: string, uid = process.getuid?.()): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !DROPPED.test(k) && !DROPPED_NAMES.has(k)) env[k] = v;
  const userRun = uid === undefined ? undefined : `/run/user/${uid}`;
  const run = env.XDG_RUNTIME_DIR || (userRun && exists(userRun) ? userRun : undefined);
  if (run) env.XDG_RUNTIME_DIR = run;
  if (!env.DBUS_SESSION_BUS_ADDRESS && run && exists(path.join(run, "bus"))) env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${path.join(run, "bus")}`;
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = "C.UTF-8";
  return { ...env, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "ccrc", CCRC_TERMINAL: id };
}

// The environment the broker starts the terminal host with: its own, less Claude Code's and Anthropic's variables.
// ccrc's folders (CCRC_*) stay, as the host finds its socket, state and audit log through them.
export function hostEnv(base: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !/^(CLAUDE|ANTHROPIC_)/.test(k)) env[k] = v;
  return env;
}
