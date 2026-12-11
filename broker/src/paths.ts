import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Every folder ccrc reads or writes outside its own code, found in one place. Each is read from the environment when
// asked for, so a test that sets the environment before it starts gets folders of its own.

const env = () => process.env;
const home = (): string => os.homedir();
const xdg = (name: string, fallback: string[]): string => env()[name] || path.join(home(), ...fallback);

// The code root: the git checkout or installed version folder holding bin/, broker/ and web/. The file sits in
// broker/src, or broker/dist once built, so the root is two folders up either way.
const codeRoot = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");

export const paths = {
  get home(): string {
    return home();
  },
  get xdgConfigHome(): string {
    return xdg("XDG_CONFIG_HOME", [".config"]);
  },
  get xdgStateHome(): string {
    return xdg("XDG_STATE_HOME", [".local", "state"]);
  },
  get xdgDataHome(): string {
    return xdg("XDG_DATA_HOME", [".local", "share"]);
  },
  // The user's runtime folder, when the session has one.
  get runtimeDir(): string | undefined {
    return env().XDG_RUNTIME_DIR || undefined;
  },
  get configDir(): string {
    return env().CCRC_CONFIG_DIR || path.join(this.xdgConfigHome, "ccrc");
  },
  get stateDir(): string {
    return env().CCRC_STATE_DIR || path.join(this.xdgStateHome, "ccrc");
  },
  // Installed versions, the `current` link and the Node an installer fetched.
  get dataDir(): string {
    return env().CCRC_DATA_DIR || path.join(this.xdgDataHome, "ccrc");
  },
  // Claude Code's own folder: settings, transcripts (projects/), running sessions (sessions/), file checkpoints.
  get claudeConfigDir(): string {
    return env().CLAUDE_CONFIG_DIR || path.join(home(), ".claude");
  },
  get claudeProjectsDir(): string {
    return path.join(this.claudeConfigDir, "projects");
  },
  get claudeSessionsDir(): string {
    return path.join(this.claudeConfigDir, "sessions");
  },
  // VS Code's user data folder (User/settings.json and globalStorage live in it).
  get vscodeUserDir(): string {
    return path.join(this.xdgConfigHome, "Code");
  },
  get vscodeExtensionsDir(): string {
    return env().CCRC_VSCODE_EXTENSIONS_DIR || path.join(home(), ".vscode", "extensions");
  },
  get configFile(): string {
    return path.join(this.configDir, "config.json");
  },
  get credentialsFile(): string {
    return path.join(this.configDir, "state.json");
  },
  // The phones' passkeys, which confirm a remote login (passkeys.ts).
  get passkeysFile(): string {
    return path.join(this.configDir, "passkeys.json");
  },
  // The Anthropic API key broker sessions sign in with when brokerSessions is "apiKey".
  get apiKeyFile(): string {
    return path.join(this.configDir, "anthropic-api-key");
  },
  get auditFile(): string {
    return path.join(this.stateDir, "audit.jsonl");
  },
  // Settings changes made from the phone or found made on the laptop, and the values last seen (settings-history.ts).
  get settingsHistoryFile(): string {
    return path.join(this.stateDir, "settings-history.jsonl");
  },
  get settingsSeenFile(): string {
    return path.join(this.stateDir, "settings-seen.json");
  },
  // What the phone deleted, kept a while to bring back (sessions/trash.ts), and the earlier versions of files it saved
  // (sessions/file-history.ts); made 0700 when first used.
  get trashDir(): string {
    return path.join(this.stateDir, "trash");
  },
  get fileHistoryDir(): string {
    return path.join(this.stateDir, "file-history");
  },
  // The search index: the conversation text search reads, kept between starts (sessions/search.ts).
  get searchIndexFile(): string {
    return path.join(this.stateDir, "search", "index.jsonl");
  },
  // The terminal host's pid, code folder and protocol while it runs, and its log (term/host.ts).
  get termHostFile(): string {
    return path.join(this.stateDir, "term-host.json");
  },
  get termHostLog(): string {
    return path.join(this.stateDir, "term-host.log");
  },
  // What the names of the terminal host's systemd scopes (<name>-<suffix>.scope) start with; in a scope of its own the
  // host and its terminals outlive a restart of ccrc.service.
  get termUnit(): string {
    return env().CCRC_TERM_UNIT || "ccrc-term";
  },
  codeRoot,
  webDir: path.join(codeRoot, "web", "dist") + "/",
};

// A socket of ccrc's in the user's runtime folder when there is one, else in the state folder; never in a shared
// folder such as /tmp.
export function runtimeSocket(name: string): string {
  const userRun = `/run/user/${process.getuid?.() ?? 0}`;
  const runtime = paths.runtimeDir || (fs.existsSync(userRun) ? userRun : undefined);
  return runtime ? path.join(runtime, "ccrc", name) : path.join(paths.stateDir, name);
}

// Where the broker reaches the terminal host.
export function termSocketPath(): string {
  return env().CCRC_TERM_SOCKET || runtimeSocket("term.sock");
}

// Where Claude Code keeps its sign-in, as a session given its own CLAUDE_CONFIG_DIR has to be told: value is what
// CLAUDE_SECURESTORAGE_CONFIG_DIR is set to (empty: the default ~/.claude, which also keeps the macOS keychain item's
// name), dir the folder it names. Claude Code reads the sign-in and writes a refreshed one there.
export function claudeSignInDir(): { value: string; dir: string } {
  const named = (v: string): { value: string; dir: string } => ({ value: v, dir: v || path.join(home(), ".claude") });
  const own = env().CLAUDE_SECURESTORAGE_CONFIG_DIR;
  if (own !== undefined) return named(own);
  try {
    const set = (JSON.parse(fs.readFileSync(path.join(paths.claudeConfigDir, "settings.json"), "utf8")) as { env?: Record<string, unknown> }).env?.CLAUDE_SECURESTORAGE_CONFIG_DIR;
    if (typeof set === "string") return named(set.replace(/^~(?=$|\/)/, home()));
  } catch {}
  return named(env().CLAUDE_CONFIG_DIR ?? "");
}

// The roots temporary sessions live under: in memory (the runtime folder, gone at logout or reboot) or on disk (/tmp,
// emptied at boot), one folder per user either way.
export const tempPaths = {
  get memory(): string {
    const run = paths.runtimeDir;
    return env().CCRC_TEMP_DIR || (run ? path.join(run, "ccrc", "temp") : this.disk);
  },
  get disk(): string {
    return env().CCRC_TEMP_DISK_DIR || path.join(os.tmpdir(), `ccrc-${os.userInfo().uid}`, "temp");
  },
};
