import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { McpServerConfig, Settings } from "@anthropic-ai/claude-agent-sdk";
import { claudeSignInDir, paths, tempPaths } from "../paths.ts";
import type { StartSettings, TempAvailability, TempChip, TempFolder, TempInfo, TempMark, TempRead, TempRules } from "../protocol.ts";
import { PathSlow, farMount, fsOn, realNear, remoteMount } from "./folder-state.ts";
import { projectDirName } from "./history.ts";
import { isSecretPath } from "./secret-paths.ts";
import { startSettingsOf } from "./start-store.ts";
import { setTempClaudeDir } from "./temp-dirs.ts";
import { launchCommand, probeLayers, probeSandbox, readUnder, readUnderOn, removeTree, spaceOf, unlayerable, type Layer } from "./temp-layers.ts";
import { SAFE, gitEnv } from "./worktrees.ts";

export const FOLDERS_MAX = 8;
const BLOCK_MAX = 32;
const BLOCK_CHARS = 256;
const TOOLS_MAX = 16;
const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
// The space a session may fill: half of what its place has free when it starts, within these bounds.
const LIMIT = { memory: 1 * GiB, disk: 20 * GiB, least: 64 * MiB };
const COPY_FILE_MAX = 256 * 1024;
const MEMORY_COPY_MAX = 4 * MiB;
const INSTRUCTIONS_COPY_MAX = 4 * MiB;
const AVAILABILITY_MS = 60_000;
const GIT_LIST_MS = 10_000;
const POLICY = "policy.json";
const APPLIED = "applied.json";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const CHIPS = new Set<unknown>(["isolated", "memory", "tryout", "custom"]);
const READS = new Set<unknown>(["temp", "allow"]);

// What the secret-path rules of the file viewer keep out, as patterns under a folder the session reads.
const SECRET_GLOBS = [
  ...[".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".password-store", ".gcloud", ".codex", ".terraform.d"].map((d) => `**/${d}/**`),
  ...[".netrc", "_netrc", ".npmrc", ".pypirc", ".pgpass", ".git-credentials", ".htpasswd", ".credentials.json", "credentials.json", ".boto", ".s3cfg", ".dockercfg", ".vault-token"].map((n) => `**/${n}`),
  ...[".claude.json", ".claude.json.*", ".env", ".env.*", ".envrc", "*.env", "id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*", "ssh_host_*_key", "credentials", "credentials.toml"].map((n) => `**/${n}`),
  ...["pem", "key", "p12", "pfx", "jks", "keystore", "kdbx", "ppk", "tfstate", "tfstate.backup", "tfvars", "tfvars.json"].map((x) => `**/*.${x}`),
  ...[".config/gcloud/**", ".config/gh/hosts.yml", ".config/hub/**", ".config/github-copilot/**", ".config/rclone/rclone.conf", ".cargo/credentials", ".local/share/keyrings/**"].map((p) => `**/${p}`),
];
// The home folder's own secrets, which a tool folder never holds or lies in.
const HOME_SECRETS = [".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".password-store", ".gcloud", ".codex", ".terraform.d", ".netrc", ".npmrc", ".pypirc", ".pgpass", ".git-credentials", ".config/gcloud", ".config/gh", ".config/hub", ".config/github-copilot", ".config/rclone", ".cargo/credentials", ".local/share/keyrings"];
// Home folders that hold more than programs: a PATH entry in one of them is taken alone, not with the folder around it.
const MIXED = new Set([".local", ".config", ".cache", ".cargo", ".npm", ".gem", ".var"]);

// The environment that signs Claude Code in, which commands in the sandbox do not get.
const SIGN_IN_ENV = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN", "CLAUDE_SECURESTORAGE_CONFIG_DIR"];
// The stand-ins the sandbox puts in the working folder (each pointing to /dev/null), which git in the session ignores.
const SANDBOX_STANDINS = [".bash_profile", ".bashrc", ".claude", ".gitconfig", ".gitmodules", ".idea", ".mcp.json", ".profile", ".ripgreprc", ".vscode", ".zprofile", ".zshrc"];
// Where Claude Code's global instructions may import from inside its folder: none of what records sessions.
const CLAUDE_RECORDS = ["projects", "sessions", "file-history", "todos", "plans", "shell-snapshots", "session-env", "backups", "debug", "paste-cache", "ide", "statsig", "history.jsonl"];

export class TempError extends Error {}
const bad = (why: string): never => {
  throw new TempError(why);
};

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const inside = (p: string, root: string): boolean => p === root || p.startsWith(root.endsWith("/") ? root : `${root}/`);
const overlap = (a: string, b: string): boolean => inside(a, b) || inside(b, a);
const unique = (list: string[]): string[] => [...new Set(list)];

function realOrSelf(p: string): string {
  return realOrNone(p) ?? p;
}

function realOrNone(p: string): string | undefined {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
}

// Every spelling a path may be reached by: as given and through its links.
const spellings = (p: string): string[] => unique([p, realOrSelf(p)]);

// A glob in every case of its letters, as the secret rules of the file viewer do not tell cases apart.
const anyCase = (glob: string): string => glob.replace(/[A-Za-z]/g, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);

// A block entry: an absolute path, or a file name (with * for any characters) blocked in every folder the session reads.
function blockEntry(v: unknown): string {
  if (typeof v !== "string" || v.trim() !== v || !v || v.length > BLOCK_CHARS) return bad("invalid block entry");
  if (path.isAbsolute(v)) return v.split("/").includes("..") || v === "/" ? bad("invalid block entry") : path.normalize(v).replace(/\/$/, "");
  return /^[A-Za-z0-9._*-]+$/.test(v) && /[A-Za-z0-9]/.test(v) ? v : bad("invalid block entry");
}

// Whether a path is one the rules block: under a blocked path, in a blocked memory/ folder, or by a blocked name, in
// any case.
function blockedBy(p: string, blocked: string[]): boolean {
  const segs = p.toLowerCase().split("/");
  const name = segs.at(-1) ?? "";
  return blocked.some((b) => {
    if (path.isAbsolute(b)) return inside(p, b) || inside(p, realOrSelf(b));
    if (b.endsWith("/")) return segs.slice(0, -1).includes(b.slice(0, -1).toLowerCase());
    return new RegExp(`^${b.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(name);
  });
}

// The rules of a temporary session as asked for. folderOf gives a folder's real path, or throws when the session may not
// be given it.
export function tempRules(req: unknown, folderOf: (p: string) => string): TempRules {
  if (!isObject(req) || !CHIPS.has(req.chip)) return bad("invalid temp request");
  const chip = req.chip as TempChip;
  const asked = req.folders === undefined ? [] : Array.isArray(req.folders) ? req.folders : bad("invalid folders");
  if (asked.length > FOLDERS_MAX) bad("too many folders");
  const given: TempFolder[] = asked.map((f) => {
    if (!isObject(f) || typeof f.path !== "string" || f.path.length > 4096 || (f.mode !== "read" && f.mode !== "tryout")) return bad("invalid folder");
    return { path: f.path, mode: f.mode };
  });
  const custom = chip === "custom";
  const pick = <T>(key: string, ok: Set<unknown>, fallback: T): T => {
    const v = req[key];
    if (v === undefined || !custom) return fallback;
    return ok.has(v) ? (v as T) : bad(`invalid ${key}`);
  };
  const folders: TempFolder[] =
    chip === "isolated"
      ? []
      : chip === "memory"
        ? given.map((f) => ({ path: f.path, mode: "read" as const }))
        : chip === "tryout"
          ? given.length
            ? [{ path: given[0].path, mode: "tryout" as const }, ...given.slice(1).map((f) => ({ path: f.path, mode: "read" as const }))]
            : bad("tryout needs a folder")
          : given;
  const real = folders.map((f) => {
    const p = folderOf(f.path);
    const as = path.isAbsolute(f.path) ? path.normalize(f.path).replace(/(.)\/$/, "$1") : p;
    return { ...f, path: p, ...(as !== p && f.mode === "read" && !as.split("/").includes("..") ? { as } : {}) };
  });
  for (const [i, f] of real.entries()) {
    if (f.mode === "tryout" && unlayerable(f.path)) bad("folder path cannot be tried out");
    if (real.some((g, j) => j !== i && overlap(f.path, g.path))) bad("folders overlap");
  }
  const read: TempRead = custom ? pick<TempRead>("read", READS, real.length ? "allow" : "temp") : real.length ? "allow" : "temp";
  if (read === "temp" && real.length) bad("folders need read allow");
  const block = req.block === undefined ? [] : Array.isArray(req.block) && req.block.length <= BLOCK_MAX ? req.block.map(blockEntry) : bad("invalid block");
  const keep = req.keep === undefined ? {} : isObject(req.keep) ? req.keep : bad("invalid keep");
  for (const k of ["handoff", "memory"]) if (keep[k] !== undefined && typeof keep[k] !== "boolean") bad("invalid keep");
  const on = (k: string) => !custom || keep[k] !== false;
  const blocked = [...(on("handoff") ? ["HANDOFF.md"] : []), ...(on("memory") ? ["memory/"] : []), ...block.filter((b) => !["HANDOFF.md", "memory/"].includes(b))];
  const place = req.place === undefined ? "memory" : req.place === "memory" || req.place === "disk" ? req.place : bad("invalid place");
  const flag = (key: string, fallback: boolean): boolean => {
    const v = req[key];
    if (v === undefined || !custom) return fallback;
    return typeof v === "boolean" ? v : bad(`invalid ${key}`);
  };
  return {
    chip,
    read,
    folders: real,
    blocked: unique(blocked),
    memory: pick("memory", new Set(["none", "copy"]), chip === "memory" || chip === "tryout" ? "copy" : "none"),
    mcp: flag("mcp", false),
    net: flag("net", true),
    erase: pick("erase", new Set(["end", "reboot"]), chip === "memory" || chip === "tryout" ? "reboot" : "end"),
    place,
  };
}

// Rules read back from a session's policy file, held to what tempRules settles (folderOf as when the session was made)
// and to its chip's folders; undefined when they are not.
export function storedRules(v: unknown, folderOf: (p: string) => string): TempRules | undefined {
  try {
    if (!isObject(v) || !CHIPS.has(v.chip) || !Array.isArray(v.folders) || !Array.isArray(v.blocked)) return undefined;
    const blocked = v.blocked as unknown[];
    const folders = (v.folders as unknown[]).map((f) => (isObject(f) ? { path: typeof f.as === "string" ? f.as : f.path, mode: f.mode } : f));
    const rules = tempRules(
      {
        chip: "custom",
        read: v.read,
        folders,
        block: blocked.filter((b) => b !== "HANDOFF.md" && b !== "memory/"),
        keep: { handoff: blocked.includes("HANDOFF.md"), memory: blocked.includes("memory/") },
        memory: v.memory,
        mcp: v.mcp,
        net: v.net,
        erase: v.erase,
        place: v.place,
      },
      folderOf,
    );
    const modes = rules.folders.map((f) => f.mode);
    const chipOk = v.chip === "isolated" ? !modes.length : v.chip === "memory" ? modes.every((m) => m === "read") : v.chip === "tryout" ? modes[0] === "tryout" && modes.slice(1).every((m) => m === "read") : true;
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    if (!chipOk || !same(rules.folders, v.folders) || !same(rules.blocked, v.blocked)) return undefined;
    const hidden = v.gitHidden;
    if (hidden !== undefined && (!Array.isArray(hidden) || hidden.some((h) => !rules.folders.some((f) => f.path === h)))) return undefined;
    return { ...rules, chip: v.chip as TempChip, ...(Array.isArray(hidden) && hidden.length ? { gitHidden: hidden as string[] } : {}) };
  } catch {
    return undefined;
  }
}

// What every temporary session is kept from reading, wherever its rules let it read: the sign-in, the user's Claude Code
// folder (transcripts, memory, settings, instructions) and ccrc's own folders.
function alwaysBlocked(signIn: string): string[] {
  return [signIn, paths.claudeConfigDir, path.join(paths.home, ".claude"), paths.configDir, paths.stateDir].flatMap(spellings);
}

// Where a session's commands run: its own folders (work/ and its temporary folder), the tool folders they read, the
// places every program of the user shares, which they do not see, and the names of this machine they may not reach.
export interface TempPlace {
  signIn: string;
  own: string[];
  tools: string[];
  hide: string[];
  hosts: string[];
}

// Claude Code's flag settings: file tools and commands kept to the session's folders, commands in the sandbox with no
// way out, the sign-in hidden, the blocks as deny rules and read denials, one pattern per folder in every case, as
// Claude Code walks the folder for each pattern of its read denials (Read deny rules included) before every command.
export function tempSettings(rules: TempRules, place: TempPlace): Settings {
  const named = rules.folders.flatMap((f) => [f.path, ...(f.as ? [f.as] : [])]);
  const reads = rules.folders.filter((f) => f.mode === "read").flatMap((f) => [...spellings(f.path), ...(f.as ? [f.as] : [])]);
  const names = rules.blocked.filter((b) => !path.isAbsolute(b)).map((b) => (b.endsWith("/") ? `**/${b}**` : `**/${b}`));
  const gits = (rules.gitHidden ?? []).map((f) => path.join(f, ".git"));
  const denyPaths = unique([...alwaysBlocked(place.signIn), ...rules.blocked.filter((b) => path.isAbsolute(b)).flatMap(spellings), ...gits]);
  const globs = named.flatMap((f) => [...SECRET_GLOBS, ...names].map((g) => `${f}/${anyCase(g)}`));
  const toolSecrets = place.tools.map((t) => path.join(t, "etc", "npmrc"));
  return {
    permissions: {
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
      blockReadsExemptPaths: unique(reads),
      workingDirectoriesExclude: denyPaths,
      allow: unique(reads.map((p) => `Read(/${p}/**)`)),
      deny: unique([...denyPaths.flatMap((p) => [`Read(/${p})`, `Read(/${p}/**)`]), ...globs.map((g) => `Read(/${g})`), ...(rules.net ? [] : ["WebFetch", "WebSearch"])]),
    },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      credentials: { files: spellings(place.signIn).map((p) => ({ path: p, mode: "deny" as const })), envVars: SIGN_IN_ENV.map((name) => ({ name, mode: "deny" as const })) },
      filesystem: { allowRead: unique([...reads, ...place.own, ...place.tools]), denyRead: unique([...place.hide, ...denyPaths, ...toolSecrets, ...globs]) },
      network: { ...(rules.net ? {} : { strictAllowlist: true, allowedDomains: [] }), deniedDomains: place.hosts },
    },
    autoMemoryEnabled: rules.memory === "copy",
  } as Settings;
}

// The names this machine answers to: loopback and its own addresses, which a session's commands may not reach through
// the sandbox's proxy.
export function localHosts(): string[] {
  const hosts = ["localhost", "*.localhost", "127.0.0.1", "::1", "0.0.0.0", "::"];
  const name = os.hostname();
  if (name) hosts.push(name, `${name}.local`);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) hosts.push(a.address.replace(/%.*$/, ""));
  return unique(hosts.filter(Boolean));
}

const LOCAL_RANGES = new net.BlockList();
for (const [address, prefix] of [["127.0.0.0", 8], ["0.0.0.0", 8], ["169.254.0.0", 16]] as const) LOCAL_RANGES.addSubnet(address, prefix, "ipv4");
LOCAL_RANGES.addAddress("::1", "ipv6");
LOCAL_RANGES.addAddress("::", "ipv6");
LOCAL_RANGES.addSubnet("fe80::", 10, "ipv6");

const hostOf = (host: string): string | undefined => {
  try {
    return new URL(`http://${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}/`).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return undefined;
  }
};

// Whether a host the sandbox's proxy asks for is this machine by address, in any form a URL takes (other bases, IPv4 in
// IPv6): loopback, unspecified, link-local or one of its own. The proxy's own list matches addresses as written.
export function thisMachineAddress(host: unknown): boolean {
  const name = typeof host === "string" && host ? hostOf(host) : undefined;
  if (!name) return false;
  const mapped = name.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  const address = mapped ? [mapped[1], mapped[2]].flatMap((h) => [parseInt(h, 16) >> 8, parseInt(h, 16) & 255]).join(".") : name;
  const kind = net.isIP(address);
  if (!kind) return false;
  if (LOCAL_RANGES.check(address, kind === 4 ? "ipv4" : "ipv6")) return true;
  return Object.values(os.networkInterfaces()).some((list) => (list ?? []).some((a) => hostOf(a.address.replace(/%.*$/, "")) === address));
}

// The places every program of the user shares, which a session's commands do not see: the runtime folder, the
// temporary folders, and the roots temporary sessions live under.
export function sharedPlaces(): string[] {
  return unique([paths.runtimeDir, "/tmp", "/var/tmp", os.tmpdir(), tempPaths.memory, tempPaths.disk].filter((p): p is string => Boolean(p)).map(realOrSelf)).filter((p) => p !== "/" && fs.existsSync(p));
}

// Folders of programs the session's commands may run, read only, by their real paths: the broker's own Node, and the
// folders on its PATH that lie in the home folder. A PATH folder that holds or lies in the sign-in, Claude Code's or
// ccrc's folders or a secret is left out, and one on a remote mount farMount names. bin goes first on the session's
// PATH.
export function toolFolders(signIn: string): { dirs: string[]; bin?: string } {
  const home = realOrSelf(paths.home);
  const kept = [
    ...alwaysBlocked(signIn),
    paths.dataDir,
    paths.vscodeExtensionsDir,
    path.join(paths.home, ".vscode-server"),
    path.join(paths.xdgDataHome, "claude"),
    tempPaths.memory,
    tempPaths.disk,
    ...HOME_SECRETS.map((s) => path.join(paths.home, s)),
  ].map((p) => realNear(p) ?? p);
  const holdsKept = (d: string) => d === home || inside(home, d) || kept.some((k) => inside(k, d)) || isSecretPath(d);
  const dirs: string[] = [];
  const add = (d: string) => {
    if (!dirs.some((x) => inside(d, x))) dirs.splice(0, dirs.length, ...dirs.filter((x) => !inside(x, d)), d);
  };
  let bin: string | undefined;
  const node = realOrSelf(process.execPath);
  const prefix = path.dirname(path.dirname(node));
  if (path.basename(path.dirname(node)) === "bin" && inside(prefix, home) && !holdsKept(prefix)) {
    add(prefix);
    bin = path.dirname(node);
  }
  for (const entry of (process.env.PATH ?? "").split(":")) {
    if (!path.isAbsolute(entry) || dirs.length >= TOOLS_MAX || farMount(entry)) continue;
    const real = realOrSelf(entry);
    if (!inside(real, home) || !fs.existsSync(real)) continue;
    const up = ["bin", "sbin", "shims"].includes(path.basename(real)) ? path.dirname(real) : real;
    const pick = up === home || MIXED.has(path.relative(home, up)) ? real : up;
    if (holdsKept(pick) || kept.some((k) => inside(pick, k)) || /^\.claude/.test(path.relative(home, pick))) continue;
    add(pick);
    const rustup = path.join(home, ".rustup");
    if (path.relative(home, real) === ".cargo/bin" && fs.existsSync(rustup)) add(rustup);
  }
  return { dirs, ...(bin ? { bin } : {}) };
}

// The user's own MCP servers (user scope), which a session with MCP on gets; the file sits beside the Claude Code folder.
export function userMcpServers(): Record<string, McpServerConfig> {
  const file = process.env.CLAUDE_CONFIG_DIR ? path.join(paths.claudeConfigDir, ".claude.json") : path.join(paths.home, ".claude.json");
  try {
    const servers = (JSON.parse(fs.readFileSync(file, "utf8")) as { mcpServers?: unknown }).mcpServers;
    return isObject(servers) ? (servers as Record<string, McpServerConfig>) : {};
  } catch {
    return {};
  }
}

// Where a copied file may come from: one of the real folders `roots`, read without a link anywhere on the way, and not
// refused. ahead: those of its files on a remote mount farMount names that were read ahead (remoteInstructions); no
// other there is copied.
interface CopyScope {
  roots: string[];
  refuse: (p: string) => boolean;
  ahead?: Map<string, string>;
}

function readSmall(file: string, scope: CopyScope): string | undefined {
  const abs = path.resolve(file);
  const root = scope.roots.find((r) => abs.startsWith(`${r}/`));
  if (!root || scope.refuse(abs)) return undefined;
  if (scope.ahead && farMount(abs)) return scope.ahead.get(abs);
  try {
    return readUnder(root, abs.slice(root.length + 1), COPY_FILE_MAX).toString("utf8");
  } catch {
    return undefined;
  }
}

const shown = (p: string): string => (inside(p, paths.home) ? `~${p.slice(paths.home.length)}` : p);

// What an instruction file imports with @path.
const importsOf = (file: string, text: string): string[] =>
  [...text.matchAll(/(?:^|\s)@((?:~\/|\/|\.{1,2}\/)[^\s`)]+)/g)].map((m) => path.resolve(path.dirname(file), m[1].replace(/^~(?=\/)/, paths.home)));

// An instruction file with what it imports with @path, one level deep, each part under a line naming where it came from,
// as far as the budget the session's copies share goes.
function instructionCopy(file: string, own: CopyScope, imports: CopyScope, budget: { left: number }): string | undefined {
  const text = readSmall(file, own);
  if (text === undefined || text.length > budget.left) return undefined;
  budget.left -= text.length;
  const parts = [`# Copied from ${shown(file)}\n\n${text.trim()}\n`];
  const seen = new Set<string>([file]);
  for (const p of importsOf(file, text)) {
    if (seen.has(p) || budget.left <= 0) continue;
    seen.add(p);
    const got = readSmall(p, imports);
    if (got === undefined || got.length > budget.left) continue;
    budget.left -= got.length;
    parts.push(`# Imported by it from ${shown(p)}\n\n${got.trim()}\n`);
  }
  return parts.join("\n");
}

// The instruction files Claude Code loads for a folder: those of the folders above it below home, then its own.
function folderInstructions(folder: string): { dir: string; file: string }[] {
  const dirs: string[] = [];
  for (let d = folder; inside(d, paths.home) && d !== paths.home; d = path.dirname(d)) dirs.unshift(d);
  if (!inside(folder, paths.home)) dirs.push(folder);
  return unique(dirs).flatMap((d) => [path.join(d, "CLAUDE.md"), path.join(d, ".claude", "CLAUDE.md")].map((file) => ({ dir: d, file })));
}

// The memory folder Claude Code keeps for a folder.
const memoryDir = (folder: string): string => path.join(paths.claudeProjectsDir, projectDirName(folder), "memory");

// A memory folder's files read ahead off the main thread, from its real folder, or "slow" for one on a mount that does
// not answer.
export type MemoryRead = { real: string; files: { name: string; text: string }[] } | "slow";

// The memory folders of `folders` that lie on a remote mount, read through its lane: each regular file of at most
// COPY_FILE_MAX right in the folder, opened without following a link. Local ones are read as the session is laid out.
export async function remoteMemory(folders: TempFolder[]): Promise<Map<string, MemoryRead>> {
  const out = new Map<string, MemoryRead>();
  for (const f of folders) {
    const dir = memoryDir(f.path);
    if (out.has(dir) || !remoteMount(dir)) continue;
    let real = dir;
    try {
      real = await fsOn.realpath(dir);
      const files: { name: string; text: string }[] = [];
      for (const e of await fsOn.entries(real)) {
        if (!e.isFile()) continue;
        const text = await readAhead(real, e.name);
        if (text !== undefined) files.push({ name: e.name, text });
      }
      out.set(dir, { real, files });
    } catch (err) {
      out.set(dir, err instanceof PathSlow ? "slow" : { real, files: [] });
    }
  }
  return out;
}

// A file readSmall would copy from under `root` on a remote mount, read on the mount's lane: undefined for one it
// would not. Throws PathSlow for a mount that does not answer.
const readAhead = (root: string, rel: string): Promise<string | undefined> =>
  readUnderOn(root, rel, COPY_FILE_MAX).then(
    (b) => b.toString("utf8"),
    (err: unknown) => {
      if (err instanceof PathSlow) throw err;
      return undefined;
    },
  );

// The instruction files of `folders`, and the files of those folders they import, that lie on a remote mount farMount
// names, read ahead for the copies; none on a mount that does not answer.
export async function remoteInstructions(folders: TempFolder[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const roots = folders.map((f) => f.path);
  const ahead = async (root: string | undefined, file: string): Promise<string | undefined> => {
    if (!root || out.has(file) || !farMount(file)) return undefined;
    const text = await readAhead(root, file.slice(root.length + 1)).catch(() => undefined);
    if (text !== undefined) out.set(file, text);
    return text;
  };
  for (const i of folders.flatMap((f) => folderInstructions(f.path))) {
    const text = farMount(i.file) ? await ahead(i.dir, i.file) : readSmall(i.file, { roots: [i.dir], refuse: () => false });
    for (const p of text === undefined ? [] : importsOf(i.file, text)) await ahead(roots.find((r) => p.startsWith(`${r}/`)), p);
  }
  return out;
}

function copyMemoryFolder(from: string, to: string, budget: { left: number }, index: string[], scope: CopyScope, read?: { name: string; text: string }[]): void {
  let files: { name: string; text: string | undefined }[];
  if (read) files = read.map((r) => ({ name: r.name, text: scope.refuse(path.join(from, r.name)) ? undefined : r.text }));
  else {
    try {
      files = fs
        .readdirSync(from, { withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => ({ name: e.name, text: readSmall(path.join(from, e.name), { roots: [from], refuse: scope.refuse }) }));
    } catch {
      return;
    }
  }
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const { name, text } of files) {
    if (text === undefined || text.length > budget.left) continue;
    budget.left -= text.length;
    if (name === "MEMORY.md") index.push(text.trim());
    else if (!fs.existsSync(path.join(to, name))) fs.writeFileSync(path.join(to, name), text, { mode: 0o600 });
  }
}

// The folders whose git keeps a file the rules block (by its name, or as a secret): their .git is hidden from the session,
// as git would show the file's content.
export async function gitHiddenFolders(rules: TempRules): Promise<string[]> {
  const list = (dir: string) =>
    new Promise<string[]>((resolve) =>
      execFile("git", [...SAFE, "-C", dir, "ls-files", "-z"], { timeout: GIT_LIST_MS, maxBuffer: 256 * MiB, encoding: "utf8", env: gitEnv() }, (e, out) => resolve(e ? [] : String(out).split("\0").filter(Boolean))),
    );
  const hidden: string[] = [];
  for (const f of rules.folders) {
    if (!(await fsOn.lstat(path.join(f.path, ".git")).catch(() => undefined))?.isDirectory()) continue;
    const files = await list(f.path);
    if (files.some((rel) => isSecretPath(path.join(f.path, rel)) || blockedBy(path.join(f.path, rel), rules.blocked))) hidden.push(f.path);
  }
  return hidden;
}

export interface TempEntry {
  id: string;
  root: string;
  work: string;
  claude: string;
  // The session's own temporary folder, which Claude Code and its commands use for TMPDIR.
  tmp: string;
  // Where Claude Code starts, and the other folders it may write: tried-out folders after the first, and its own folder
  // when it starts in a tried-out one.
  cwd: string;
  dirs: string[];
  layers: Layer[];
  rules: TempRules;
  createdAt: number;
  limit: number;
  tools: { dirs: string[]; bin?: string };
  // The files this session applied to an original, by "<layer>:<path>", with the original's time after it.
  applied: Record<string, number>;
  // What it goes on with once a message resumes it: the settings it started with, as changed while it ran.
  start?: StartSettings;
  unread?: boolean;
  full?: boolean;
}

interface PolicyFile {
  v: 1;
  rules: TempRules;
  createdAt: number;
  bootId: string;
  limit: number;
  start?: StartSettings;
}

// The machine's boot, which tells a session's folder left from this boot from one left from an earlier one.
export function bootId(): string {
  try {
    return fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    return `up-${Math.round((Date.now() / 1000 - os.uptime()) / 60)}`;
  }
}

export function freeBytes(dir: string): number {
  for (let d = dir; ; d = path.dirname(d)) {
    try {
      const s = fs.statfsSync(d);
      return s.bavail * s.bsize;
    } catch {
      if (d === path.dirname(d)) return 0;
    }
  }
}

// A folder or file only this user may enter or read, not a link: what a temporary session's folders are made as.
function ownedOnly(p: string, dir: boolean): boolean {
  const st = fs.lstatSync(p, { throwIfNoEntry: false });
  return Boolean(st && (dir ? st.isDirectory() : st.isFile()) && st.uid === process.getuid?.() && !(st.mode & 0o077));
}

// A base folder only this user can enter, refusing one another user made or a link put in its place.
function ownBase(base: string): string {
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  for (const d of [path.dirname(base), base]) if (!ownedOnly(d, true)) throw new TempError(`unsafe temp folder: ${d}`);
  return base;
}

const onPath = (name: string): boolean => (process.env.PATH ?? "").split(":").some((d) => d && fs.existsSync(path.join(d, name)));

// The files a login shell reads, which Claude Code's snapshot of the shell runs outside the command sandbox each time it
// starts.
function shellStartupFiles(): string[] {
  const own = [".profile", ".bash_profile", ".bash_login", ".bashrc", ".bash_logout", ".zshenv", ".zprofile", ".zshrc", ".zlogin", ".zlogout"];
  let profiles: string[] = [];
  try {
    profiles = fs.readdirSync("/etc/profile.d").map((n) => path.join("/etc/profile.d", n));
  } catch {}
  return [
    ...unique([paths.home, process.env.ZDOTDIR ?? paths.home]).flatMap((d) => own.map((n) => path.join(d, n))),
    ...["/etc/profile", "/etc/profile.d", "/etc/bash.bashrc", "/etc/zsh", "/etc/zshenv", "/etc/zprofile", "/etc/zshrc", "/etc/zlogin"],
    ...profiles,
  ];
}

// Every place the way to `p` passes: its folders and itself, and where each link on the way leads.
function wayTo(p: string, links = 0): string[] {
  const parts = path.resolve(p).split("/").filter(Boolean);
  const way: string[] = [];
  let at = "/";
  for (const [i, part] of parts.entries()) {
    const next = path.join(at, part);
    way.push(next);
    try {
      if (links < 40 && fs.lstatSync(next).isSymbolicLink()) return [...way, ...wayTo(path.join(path.resolve(at, fs.readlinkSync(next)), ...parts.slice(i + 1)), links + 1)];
    } catch {
      break;
    }
    at = next;
  }
  return way;
}

// A shell startup file that lies in `folder` or is reached through it.
export function startupFileIn(folder: string): string | undefined {
  return shellStartupFiles().find((f) => wayTo(f).some((p) => inside(p, folder)));
}

// The temporary sessions of this broker, running or not, by id. A session's whole life is its folder: work/ where Claude
// Code starts, claude/ its CLAUDE_CONFIG_DIR, tmp/ its TMPDIR, layers/ for tried-out folders and policy.json with the
// rules, the boot and the settings it goes on with.
export class TempSessions {
  private entries = new Map<string, TempEntry>();
  private availability?: { at: number; value: TempAvailability };
  private probing?: Promise<TempAvailability>;

  private boot: () => string;

  constructor(boot: () => string = bootId) {
    this.boot = boot;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  get(id: string): TempEntry | undefined {
    return this.entries.get(id);
  }

  all(): TempEntry[] {
    return [...this.entries.values()];
  }

  mark(id: string): TempMark | undefined {
    const e = this.entries.get(id);
    return e && { chip: e.rules.chip, erase: e.rules.erase, ...(e.full ? { full: true } : {}) };
  }

  private base(place: TempRules["place"]): string {
    return place === "disk" ? tempPaths.disk : tempPaths.memory;
  }

  private entry(id: string, root: string, rules: TempRules, createdAt: number, limit: number, start: StartSettings | undefined): TempEntry {
    const layers: Layer[] = rules.folders
      .filter((f) => f.mode === "tryout")
      .map((f, n) => ({ n, folder: f.path, upper: path.join(root, "layers", String(n), "upper"), work: path.join(root, "layers", String(n), "work") }));
    const work = path.join(root, "work");
    let applied: Record<string, number> = {};
    try {
      const got = JSON.parse(fs.readFileSync(path.join(root, APPLIED), "utf8")) as unknown;
      if (isObject(got) && Object.values(got).every((t) => typeof t === "number")) applied = got as Record<string, number>;
    } catch {}
    return {
      id,
      root,
      work,
      claude: path.join(root, "claude"),
      tmp: path.join(root, "tmp"),
      cwd: layers[0]?.folder ?? work,
      dirs: layers.length ? [...layers.slice(1).map((l) => l.folder), work] : [],
      layers,
      rules,
      createdAt,
      limit,
      tools: toolFolders(claudeSignInDir().dir),
      applied,
      ...(start ? { start } : {}),
    };
  }

  // Lays the session's folder out: its own folders, the user's display settings, its rules and the copies of
  // instructions and memory they ask for as its instructions, the layers' folders and the policy file. `memory` and
  // `instructions`: what lies on a remote mount, read ahead (remoteMemory, remoteInstructions); what is not there is not
  // copied.
  make(id: string, rules: TempRules, start?: StartSettings, memory?: Map<string, MemoryRead>, instructions?: Map<string, string>): TempEntry {
    if (!ID.test(id)) throw new TempError("invalid session id");
    const base = ownBase(this.base(rules.place));
    const root = path.join(base, id);
    fs.mkdirSync(root, { mode: 0o700 });
    try {
      const free = freeBytes(base);
      const limit = Math.max(LIMIT.least, Math.min(LIMIT[rules.place], Math.floor(free / 2)));
      const e = this.entry(id, root, rules, Date.now(), limit, startSettingsOf(start));
      for (const d of [e.work, e.claude, e.tmp, ...e.layers.flatMap((l) => [l.upper, l.work])]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
      this.writeClaudeFolder(e, memory, instructions);
      fs.writeFileSync(path.join(root, POLICY), this.policy(e), { mode: 0o600 });
      this.entries.set(id, e);
      setTempClaudeDir(id, e.claude);
      return e;
    } catch (err) {
      removeTree(root);
      throw err;
    }
  }

  private policy(e: TempEntry): string {
    const policy: PolicyFile = { v: 1, rules: e.rules, createdAt: e.createdAt, bootId: this.boot(), limit: e.limit, ...(e.start ? { start: e.start } : {}) };
    return JSON.stringify(policy) + "\n";
  }

  // Keeps a change of what the session goes on with, replacing its policy file whole inside the folder already there.
  keepStart(e: TempEntry, change: StartSettings): void {
    if (this.entries.get(e.id) !== e) return;
    const start = startSettingsOf({ ...e.start, ...change });
    if (JSON.stringify(start) === JSON.stringify(e.start)) return;
    e.start = start;
    const file = path.join(e.root, POLICY);
    const next = `${file}.next`;
    try {
      fs.rmSync(next, { force: true });
      fs.writeFileSync(next, this.policy(e), { mode: 0o600, flag: "wx" });
      fs.renameSync(next, file);
    } catch {
      try {
        fs.rmSync(next, { force: true });
      } catch {}
    }
  }

  private writeClaudeFolder(e: TempEntry, memory?: Map<string, MemoryRead>, instructions?: Map<string, string>): void {
    const user = (() => {
      try {
        return JSON.parse(fs.readFileSync(path.join(paths.claudeConfigDir, "settings.json"), "utf8")) as { language?: unknown; promptSuggestionEnabled?: unknown };
      } catch {
        return {};
      }
    })();
    const kept = {
      ...(typeof user.language === "string" ? { language: user.language } : {}),
      ...(typeof user.promptSuggestionEnabled === "boolean" ? { promptSuggestionEnabled: user.promptSuggestionEnabled } : {}),
    };
    fs.writeFileSync(path.join(e.claude, "settings.json"), JSON.stringify(kept) + "\n", { mode: 0o600 });
    const parts = [guidance(e)];
    if (e.rules.memory === "copy") parts.push(...this.copies(e, memory, instructions));
    fs.writeFileSync(path.join(e.claude, "CLAUDE.md"), parts.join("\n"), { mode: 0o600 });
  }

  // The user's instructions and the folders' instructions and memory, as copies: each read only where it is meant to
  // lie, never through a link, and never a secret, a blocked file or a record of Claude Code's sessions.
  private copies(e: TempEntry, read?: Map<string, MemoryRead>, ahead = new Map<string, string>()): string[] {
    const signIn = claudeSignInDir().dir;
    const kept = alwaysBlocked(signIn);
    const named = (p: string) => isSecretPath(p) || blockedBy(p, e.rules.blocked);
    const claude = realOrSelf(paths.claudeConfigDir);
    const signInReal = realOrSelf(signIn);
    const global: CopyScope = {
      roots: [claude],
      refuse: (p) => named(p) || !p.endsWith(".md") || CLAUDE_RECORDS.some((r) => inside(p, path.join(claude, r))) || (signInReal !== claude && inside(p, signInReal)),
    };
    const out: string[] = [];
    const instructions = { left: INSTRUCTIONS_COPY_MAX };
    if (e.rules.chip !== "tryout") {
      const text = instructionCopy(path.join(claude, "CLAUDE.md"), { roots: [claude], refuse: named }, global, instructions);
      if (text !== undefined) out.push(text);
    }
    const inFolders: CopyScope = { roots: e.rules.folders.map((f) => f.path), refuse: (p) => named(p) || kept.some((k) => inside(p, k)), ahead };
    const seen = new Set<string>();
    for (const f of e.rules.folders)
      for (const i of folderInstructions(f.path)) {
        if (seen.has(i.file)) continue;
        seen.add(i.file);
        const text = instructionCopy(i.file, { ...inFolders, roots: [i.dir] }, inFolders, instructions);
        if (text !== undefined) out.push(text);
      }
    const budget = { left: MEMORY_COPY_MAX };
    const index: string[] = [];
    const to = path.join(e.claude, "projects", projectDirName(e.cwd), "memory");
    const memory: CopyScope = { roots: [], refuse: (p) => isSecretPath(p) || blockedBy(p, e.rules.blocked.filter((b) => b !== "memory/")) };
    for (const f of e.rules.folders) {
      const dir = memoryDir(f.path);
      const ahead = read?.get(dir);
      if (ahead && ahead !== "slow") copyMemoryFolder(ahead.real, to, budget, index, memory, ahead.files);
      else if (!ahead && !remoteMount(dir)) copyMemoryFolder(realOrSelf(dir), to, budget, index, memory);
    }
    if (index.length) fs.writeFileSync(path.join(to, "MEMORY.md"), index.join("\n\n") + "\n", { mode: 0o600 });
    return out;
  }

  // What Claude Code starts with: where, its environment, and the options that keep it in.
  launch(e: TempEntry): { cwd: string; env: Record<string, string | undefined>; settings: Settings; dirs: string[]; mcpServers: Record<string, McpServerConfig>; wrap?: (command: string, args: string[]) => { command: string; args: string[] }; refuse: (toolName: string, input: Record<string, unknown>) => string | undefined } {
    if (e.layers.some((l) => startupFileIn(l.folder))) bad("folder holds a shell startup file, which Claude Code runs outside the sandbox");
    const signIn = claudeSignInDir();
    fs.mkdirSync(e.tmp, { recursive: true, mode: 0o700 });
    const ignore = path.join(e.tmp, "git-ignore");
    fs.writeFileSync(ignore, SANDBOX_STANDINS.map((n) => `/${n}`).join("\n") + "\n", { mode: 0o600 });
    const git = Number(process.env.GIT_CONFIG_COUNT) || 0;
    // Claude Code runs programs outside the command sandbox by PATH, and sees a tried-out folder with the session's
    // files in it. So PATH lists existing folders by their real paths, as the sandbox shows them, outside the tried-out
    // and temporary folders, and no other variable names a place in those.
    const writable = [...e.layers.map((l) => l.folder), tempPaths.memory, tempPaths.disk].map(realOrSelf);
    const reaches = (p: string) => writable.some((w) => inside(p, w));
    const search = unique(
      [...(e.tools.bin ? [e.tools.bin] : []), ...(process.env.PATH ?? "").split(":")].flatMap((d) => {
        const real = path.isAbsolute(d) ? realOrNone(d) : undefined;
        return real && !reaches(real) ? [real] : [];
      }),
    ).join(":");
    const naming = Object.keys(process.env).filter((k) => k !== "PATH" && (process.env[k] ?? "").split(":").some((p) => path.isAbsolute(p) && (reaches(path.resolve(p)) || reaches(realOrSelf(p)))));
    return {
      cwd: e.cwd,
      env: {
        ...Object.fromEntries(naming.map((k) => [k, undefined])),
        CLAUDE_CONFIG_DIR: e.claude,
        CLAUDE_SECURESTORAGE_CONFIG_DIR: signIn.value,
        TMPDIR: e.tmp,
        CLAUDE_TMPDIR: e.tmp,
        CLAUDE_CODE_TMPDIR: e.tmp,
        GIT_CONFIG_COUNT: String(git + 1),
        [`GIT_CONFIG_KEY_${git}`]: "core.excludesFile",
        [`GIT_CONFIG_VALUE_${git}`]: ignore,
        PATH: search || undefined,
      },
      settings: tempSettings(e.rules, { signIn: signIn.dir, own: [e.work, e.tmp], tools: e.tools.dirs, hide: sharedPlaces(), hosts: localHosts() }),
      dirs: e.dirs,
      mcpServers: e.rules.mcp ? userMcpServers() : {},
      ...(e.layers.length ? { wrap: (command: string, args: string[]) => launchCommand(e.layers, e.cwd, command, args) } : {}),
      refuse: (toolName: string, input: Record<string, unknown>) => (toolName === "SandboxNetworkAccess" && thisMachineAddress(input.host) ? "a temporary session does not reach this machine" : undefined),
    };
  }

  // Notes a file applied to an original, so its own apply does not count as someone else's change.
  applied(e: TempEntry, layer: number, rel: string, mtimeMs: number): void {
    e.applied[`${layer}:${rel}`] = mtimeMs;
    try {
      fs.writeFileSync(path.join(e.root, APPLIED), JSON.stringify(e.applied), { mode: 0o600 });
    } catch {}
  }

  since(e: TempEntry, layer: number): (rel: string) => number {
    return (rel) => Math.max(e.createdAt, e.applied[`${layer}:${rel}`] ?? 0);
  }

  // Removes the session's folder with everything Claude Code wrote there.
  erase(id: string): void {
    const e = this.entries.get(id);
    this.entries.delete(id);
    setTempClaudeDir(id, undefined);
    if (e) removeTree(e.root);
  }

  // At start: folders left from an earlier boot go, and this boot's come back as sessions without a process. Only a base
  // folder of this user's alone is looked in, and only a folder laid out and ruled as make() makes it comes back (folderOf
  // as when it was made); anything else is removed, and one that cannot be does not stop the others.
  load(folderOf: (p: string) => string): void {
    const now = this.boot();
    for (const base of new Set([tempPaths.memory, tempPaths.disk])) {
      if (!fs.existsSync(base) || !ownedOnly(path.dirname(base), true) || !ownedOnly(base, true)) continue;
      let names: string[];
      try {
        names = fs.readdirSync(base);
      } catch {
        continue;
      }
      for (const name of names) {
        const root = path.join(base, name);
        const e = this.loadOne(name, root, now, folderOf);
        if (!e) {
          try {
            if (!name.startsWith(".probe-")) removeTree(root);
          } catch {}
          continue;
        }
        this.entries.set(name, e);
        setTempClaudeDir(name, e.claude);
      }
    }
  }

  private loadOne(name: string, root: string, boot: string, folderOf: (p: string) => string): TempEntry | undefined {
    if (!ID.test(name) || this.entries.has(name) || !ownedOnly(root, true) || !ownedOnly(path.join(root, "claude"), true) || !ownedOnly(path.join(root, POLICY), false)) return undefined;
    let policy: PolicyFile;
    try {
      policy = JSON.parse(readUnder(root, POLICY, 1024 * 1024).toString("utf8")) as PolicyFile;
    } catch {
      return undefined;
    }
    if (!isObject(policy) || policy.v !== 1 || policy.bootId !== boot || typeof policy.createdAt !== "number" || typeof policy.limit !== "number") return undefined;
    const rules = storedRules(policy.rules, folderOf);
    if (!rules) return undefined;
    return this.entry(name, root, rules, policy.createdAt, policy.limit, startSettingsOf(policy.start));
  }

  async usage(e: TempEntry): Promise<{ used: number; files: number; over?: boolean }> {
    const t = await spaceOf(e.root);
    return { used: t.bytes, files: t.files, ...(t.over ? { over: true } : {}) };
  }

  async info(e: TempEntry, running: boolean): Promise<TempInfo> {
    const { used, files } = await this.usage(e);
    return { ...e.rules, work: e.work, used, files, limit: e.limit, free: freeBytes(e.root), createdAt: e.createdAt, running, tools: e.tools.dirs };
  }

  // Whether temporary sessions can start here, measured again when the last measure is a minute old.
  available(fresh = false): Promise<TempAvailability> {
    if (!fresh && this.availability && Date.now() - this.availability.at < AVAILABILITY_MS) return Promise.resolve(this.availability.value);
    this.probing ??= tempAvailability()
      .then((value) => {
        this.availability = { at: Date.now(), value };
        return value;
      })
      .finally(() => (this.probing = undefined));
    return this.probing;
  }
}

// What the session's instructions say first, whatever its rules: where it works, what it reads and may change, what is
// kept from it, and that it goes when it ends.
function guidance(e: TempEntry): string {
  const r = e.rules;
  const reads = r.folders.filter((f) => f.mode === "read");
  const tried = r.folders.filter((f) => f.mode === "tryout");
  const lines = [
    "# Temporary session",
    "",
    "This is a temporary session. Its rules were set when it started and cannot be changed from inside it.",
    "",
    `- Working folder: ${e.cwd}.`,
    ...(tried.length ? [`- Tried-out folder: ${tried.map((f) => f.path).join(", ")}. Change it freely: changes stay in this session and the original stays as it is until the user applies some of them after the session.`] : []),
    ...(reads.length ? [`- Folders you may read, in place and read only: ${reads.map((f) => f.path).join(", ")}. Look there for the user's project and notes.`] : ["- Nothing outside the working folder can be read."]),
    `- You can write only in ${unique([e.cwd, ...e.dirs]).join(", ")}.`,
    `- Kept from you: the user's Claude Code folder and sign-in, and in the folders you read, secret files (keys, tokens, .env files)${r.blocked.includes("HANDOFF.md") ? ", HANDOFF.md files" : ""}${r.blocked.includes("memory/") ? ", memory/ folders" : ""}${r.blocked.some((b) => !["HANDOFF.md", "memory/"].includes(b)) ? " and what else the user blocked" : ""}.${r.gitHidden?.length ? ` Git history is hidden in ${r.gitHidden.join(", ")}.` : ""}${r.memory === "copy" ? " Your own memory is a copy you may read and change." : ""}`,
    `- Commands run in a sandbox that does not show the home folder.${e.tools.dirs.length ? ` Programs from ${e.tools.dirs.join(", ")} are there.` : ""} ${r.net ? "Reaching a host on the internet asks the user first; this machine's own services cannot be reached." : "They cannot reach the network."}`,
    "- Dotfiles such as .bashrc, .gitconfig, .vscode or .mcp.json that point to /dev/null in the working folder are the sandbox's placeholders; leave them alone.",
    `- Everything here is erased ${r.erase === "end" ? "when the session ends" : "when the user erases the session or the computer restarts"}. To keep a file, tell the user to copy it out before the session ends.`,
    "",
  ];
  return lines.join("\n");
}

// Whether temporary sessions can start here: Claude Code's command sandbox, and for tried-out folders a test run of the
// launcher on an empty folder with the sandbox inside it.
export async function tempAvailability(): Promise<TempAvailability> {
  const free = { memory: freeBytes(tempPaths.memory), disk: freeBytes(tempPaths.disk) };
  if (process.platform === "darwin") return { sandbox: true, tryout: false, why: { tryout: "needs Linux" }, code: { tryout: "not_linux" }, free };
  if (process.platform !== "linux") {
    const why = "Claude Code's sandbox does not run on this system";
    return { sandbox: false, tryout: false, why: { sandbox: why, tryout: why }, code: { sandbox: "not_linux", tryout: "not_linux" }, free };
  }
  const missing = ["bwrap", "socat"].filter((n) => !onPath(n));
  if (missing.length) {
    const why = `${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} needed for Claude Code's sandbox`;
    return { sandbox: false, tryout: false, why: { sandbox: why, tryout: why }, code: { sandbox: "missing", tryout: "missing" }, free };
  }
  const sandbox = await probeSandbox();
  if (!sandbox.ok) return { sandbox: false, tryout: false, why: { sandbox: sandbox.why, tryout: sandbox.why }, code: { sandbox: sandbox.code, tryout: sandbox.code }, free };
  let layers: Awaited<ReturnType<typeof probeLayers>>;
  try {
    layers = await probeLayers(ownBase(tempPaths.memory));
  } catch (e) {
    layers = { ok: false, code: "failed", why: e instanceof Error ? e.message : String(e) };
  }
  return { sandbox: true, tryout: layers.ok, ...(layers.ok ? {} : { why: { tryout: layers.why }, code: { tryout: layers.code } }), free };
}
