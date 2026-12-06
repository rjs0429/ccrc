import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { McpServerConfig, Settings } from "@anthropic-ai/claude-agent-sdk";
import { claudeSignInDir, paths, tempPaths } from "../paths.ts";
import type { TempAvailability, TempChip, TempFolder, TempInfo, TempMark, TempRead, TempRequest, TempRules } from "../protocol.ts";
import { projectDirName } from "./history.ts";
import { isSecretPath } from "./secret-paths.ts";
import { setTempClaudeDir } from "./temp-dirs.ts";
import { launchCommand, probeLayers, removeTree, treeSize, unlayerable, type Layer } from "./temp-layers.ts";

const FOLDERS_MAX = 8;
const BLOCK_MAX = 32;
const BLOCK_CHARS = 256;
const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
// The space a session may fill: half of what its place has free when it starts, within these bounds.
const LIMIT = { memory: 1 * GiB, disk: 20 * GiB, least: 64 * MiB };
const COPY_FILE_MAX = 256 * 1024;
const MEMORY_COPY_MAX = 4 * MiB;
const AVAILABILITY_MS = 60_000;
const POLICY = "policy.json";

const CHIPS = new Set<unknown>(["isolated", "memory", "tryout", "custom"]);
const READS = new Set<unknown>(["temp", "allow", "most"]);

// What the secret-path rules of the file viewer keep out, as patterns under a folder the session reads.
const SECRET_GLOBS = [
  ...[".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".password-store", ".gcloud", ".codex", ".terraform.d"].map((d) => `**/${d}/**`),
  ...[".netrc", "_netrc", ".npmrc", ".pypirc", ".pgpass", ".git-credentials", ".htpasswd", ".credentials.json", "credentials.json", ".boto", ".s3cfg", ".dockercfg", ".vault-token"].map((n) => `**/${n}`),
  ...[".claude.json", ".claude.json.*", ".env", ".env.*", ".envrc", "*.env", "id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*", "ssh_host_*_key", "credentials", "credentials.toml"].map((n) => `**/${n}`),
  ...["pem", "key", "p12", "pfx", "jks", "keystore", "kdbx", "ppk", "tfstate", "tfstate.backup", "tfvars", "tfvars.json"].map((x) => `**/*.${x}`),
  ...[".config/gcloud/**", ".config/gh/hosts.yml", ".config/hub/**", ".config/github-copilot/**", ".config/rclone/rclone.conf", ".cargo/credentials", ".local/share/keyrings/**"].map((p) => `**/${p}`),
];
// The same rules for the home folder's own top, which a session that reads all but what is blocked would otherwise see.
const HOME_SECRETS = [".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".password-store", ".gcloud", ".codex", ".terraform.d", ".netrc", ".npmrc", ".pypirc", ".pgpass", ".git-credentials", ".config/gcloud", ".config/gh", ".config/hub", ".config/github-copilot", ".config/rclone", ".cargo/credentials", ".local/share/keyrings", ".claude.json"];

// The environment that signs Claude Code in, which commands in the sandbox do not get.
const SIGN_IN_ENV = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN", "CLAUDE_SECURESTORAGE_CONFIG_DIR"];

export class TempError extends Error {}
const bad = (why: string): never => {
  throw new TempError(why);
};

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const inside = (p: string, root: string): boolean => p === root || p.startsWith(root.endsWith("/") ? root : `${root}/`);
const overlap = (a: string, b: string): boolean => inside(a, b) || inside(b, a);

function realOrSelf(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

// Every spelling a path may be reached by: as given and through its links.
const spellings = (p: string): string[] => [...new Set([p, realOrSelf(p)])];

// A block entry: an absolute path, or a file name (with * for any characters) blocked in every folder the session reads.
function blockEntry(v: unknown): string {
  if (typeof v !== "string" || v.trim() !== v || !v || v.length > BLOCK_CHARS) return bad("invalid block entry");
  if (path.isAbsolute(v)) return v.split("/").includes("..") || v === "/" ? bad("invalid block entry") : path.normalize(v).replace(/\/$/, "");
  return /^[A-Za-z0-9._*-]+$/.test(v) && /[A-Za-z0-9]/.test(v) ? v : bad("invalid block entry");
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
  if (read === "temp" && real.length) bad("folders need read allow or most");
  const block = req.block === undefined ? [] : Array.isArray(req.block) && req.block.length <= BLOCK_MAX ? req.block.map(blockEntry) : bad("invalid block");
  const keep = req.keep === undefined ? {} : isObject(req.keep) ? req.keep : bad("invalid keep");
  for (const k of ["handoff", "memory", "ccrc"]) if (keep[k] !== undefined && typeof keep[k] !== "boolean") bad("invalid keep");
  const on = (k: string) => !custom || keep[k] !== false;
  const blocked = [
    ...(on("handoff") ? ["HANDOFF.md"] : []),
    ...(on("memory") ? ["memory/"] : []),
    ...(on("ccrc") ? [paths.configDir, paths.stateDir] : []),
    ...block.filter((b) => !["HANDOFF.md", "memory/"].includes(b)),
  ];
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
    blocked: [...new Set(blocked)],
    memory: pick("memory", new Set(["none", "copy"]), chip === "memory" || chip === "tryout" ? "copy" : "none"),
    mcp: flag("mcp", false),
    net: flag("net", true),
    erase: pick("erase", new Set(["end", "reboot"]), chip === "memory" || chip === "tryout" ? "reboot" : "end"),
    place,
  };
}

// What every temporary session is kept from reading, wherever its rules let it read: the sign-in, the user's Claude Code
// folder (transcripts, memory, settings, instructions) and, unless turned off, ccrc's own folders.
function alwaysBlocked(signIn: string): string[] {
  return [...spellings(signIn), ...spellings(paths.claudeConfigDir), ...spellings(path.join(paths.home, ".claude"))];
}

// Claude Code's flag settings for the session: file tools and commands kept to its working folders and the folders it
// reads, commands in the sandbox with no way out of it, the sign-in hidden from them, the blocks as deny rules and
// sandbox read denials.
export function tempSettings(rules: TempRules, signIn: string): Settings {
  const named = rules.folders.flatMap((f) => [f.path, ...(f.as ? [f.as] : [])]);
  const reads = rules.folders.filter((f) => f.mode === "read").flatMap((f) => [...spellings(f.path), ...(f.as ? [f.as] : [])]);
  const scoped = [...named, ...(rules.read === "most" ? [paths.home] : [])];
  const names = rules.blocked.filter((b) => !path.isAbsolute(b)).map((b) => (b.endsWith("/") ? `**/${b}**` : `**/${b}`));
  const denyPaths = [
    ...alwaysBlocked(signIn),
    ...rules.blocked.filter((b) => path.isAbsolute(b)).flatMap(spellings),
    ...(rules.read === "most" ? HOME_SECRETS.map((s) => path.join(paths.home, s)) : []),
  ];
  const globs = scoped.flatMap((f) => [...SECRET_GLOBS, ...names].map((g) => `${f}/${g}`));
  const sandboxGlobs = named.flatMap((f) => [...SECRET_GLOBS, ...names].map((g) => `${f}/${g}`));
  const unique = (list: string[]) => [...new Set(list)];
  return {
    permissions: {
      blockReadsOutsideWorkingDirectories: rules.read !== "most",
      blockWritesOutsideWorkingDirectories: true,
      blockReadsExemptPaths: unique(reads),
      workingDirectoriesExclude: unique(denyPaths),
      allow: unique(reads.map((p) => `Read(/${p}/**)`)),
      deny: unique([...denyPaths.flatMap((p) => [`Read(/${p})`, `Read(/${p}/**)`]), ...globs.map((g) => `Read(/${g})`), ...(rules.net ? [] : ["WebFetch", "WebSearch"])]),
    },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      credentials: { files: spellings(signIn).map((p) => ({ path: p, mode: "deny" as const })), envVars: SIGN_IN_ENV.map((name) => ({ name, mode: "deny" as const })) },
      filesystem: { allowRead: unique(reads), denyRead: unique([...denyPaths, ...sandboxGlobs]) },
      ...(rules.net ? {} : { network: { strictAllowlist: true, allowedDomains: [] } }),
    },
    autoMemoryEnabled: rules.memory === "copy",
  } as Settings;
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

function readSmall(p: string): string | undefined {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > COPY_FILE_MAX || isSecretPath(p)) return undefined;
    return fs.readFileSync(p, "utf8");
  } catch {
    return undefined;
  }
}

const shown = (p: string): string => (inside(p, paths.home) ? `~${p.slice(paths.home.length)}` : p);

// An instruction file with what it imports with @path, one level deep, each part under a line naming where it came from.
function instructionCopy(file: string, blocked: string[]): string | undefined {
  const text = readSmall(file);
  if (text === undefined) return undefined;
  const parts = [`# Copied from ${shown(file)}\n\n${text.trim()}\n`];
  const seen = new Set<string>([file]);
  for (const m of text.matchAll(/(?:^|\s)@((?:~\/|\/|\.{1,2}\/)[^\s`)]+)/g)) {
    const p = path.resolve(path.dirname(file), m[1].replace(/^~(?=\/)/, paths.home));
    if (seen.has(p) || blocked.some((b) => inside(p, b))) continue;
    seen.add(p);
    const got = readSmall(p);
    if (got !== undefined) parts.push(`# Imported by it from ${shown(p)}\n\n${got.trim()}\n`);
  }
  return parts.join("\n");
}

// The instruction files Claude Code loads for a folder: the folder's own and those of the folders above it below home.
function folderInstructions(folder: string): string[] {
  const dirs: string[] = [];
  for (let d = folder; inside(d, paths.home) && d !== paths.home; d = path.dirname(d)) dirs.unshift(d);
  if (!inside(folder, paths.home)) dirs.push(folder);
  return [...new Set(dirs)].flatMap((d) => [path.join(d, "CLAUDE.md"), path.join(d, ".claude", "CLAUDE.md")]);
}

function copyMemoryFolder(from: string, to: string, budget: { left: number }, index: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(from, { withFileTypes: true });
  } catch {
    return;
  }
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const e of entries) {
    const src = path.join(from, e.name);
    const dst = path.join(to, e.name);
    if (!e.isFile()) continue;
    const text = readSmall(src);
    if (text === undefined || text.length > budget.left) continue;
    budget.left -= text.length;
    if (e.name === "MEMORY.md") index.push(text.trim());
    else if (!fs.existsSync(dst)) fs.writeFileSync(dst, text, { mode: 0o600 });
  }
}

export interface TempEntry {
  id: string;
  root: string;
  work: string;
  claude: string;
  // Where Claude Code starts, and the other folders it may write: tried-out folders after the first, and its own folder
  // when it starts in a tried-out one.
  cwd: string;
  dirs: string[];
  layers: Layer[];
  rules: TempRules;
  createdAt: number;
  limit: number;
  unread?: boolean;
  full?: boolean;
}

interface PolicyFile {
  v: 1;
  rules: TempRules;
  createdAt: number;
  bootId: string;
  limit: number;
}

// The machine's boot, which tells a session's folder left from this boot from one left from an earlier one.
export function bootId(): string {
  try {
    return fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    return `up-${Math.round((Date.now() / 1000 - os.uptime()) / 60)}`;
  }
}

function freeBytes(dir: string): number {
  for (let d = dir; ; d = path.dirname(d)) {
    try {
      const s = fs.statfsSync(d);
      return s.bavail * s.bsize;
    } catch {
      if (d === path.dirname(d)) return 0;
    }
  }
}

// A base folder only this user can enter, refusing one another user made or a link put in its place.
function ownBase(base: string): string {
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  for (const d of [path.dirname(base), base]) {
    const st = fs.lstatSync(d);
    if (!st.isDirectory() || st.uid !== process.getuid?.() || st.mode & 0o077) throw new TempError(`unsafe temp folder: ${d}`);
  }
  return base;
}

const onPath = (name: string): boolean => (process.env.PATH ?? "").split(":").some((d) => d && fs.existsSync(path.join(d, name)));

// The temporary sessions of this broker, running or not, by id. A session's whole life is its folder: work/ where Claude
// Code starts, claude/ its CLAUDE_CONFIG_DIR, layers/ for tried-out folders and policy.json with the rules and the boot.
export class TempSessions {
  private entries = new Map<string, TempEntry>();
  private availability?: { at: number; value: TempAvailability };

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

  // Lays the session's folder out: its own folders, the user's display settings, the copies of instructions and memory
  // its rules ask for, the layers' folders and the policy file.
  make(id: string, rules: TempRules): TempEntry {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new TempError("invalid session id");
    const base = ownBase(this.base(rules.place));
    const root = path.join(base, id);
    fs.mkdirSync(root, { mode: 0o700 });
    try {
      const work = path.join(root, "work");
      const claude = path.join(root, "claude");
      fs.mkdirSync(work, { mode: 0o700 });
      fs.mkdirSync(claude, { mode: 0o700 });
      const layers: Layer[] = rules.folders
        .filter((f) => f.mode === "tryout")
        .map((f, n) => {
          const l = { n, folder: f.path, upper: path.join(root, "layers", String(n), "upper"), work: path.join(root, "layers", String(n), "work") };
          fs.mkdirSync(l.upper, { recursive: true, mode: 0o700 });
          fs.mkdirSync(l.work, { recursive: true, mode: 0o700 });
          return l;
        });
      const cwd = layers[0]?.folder ?? work;
      const free = freeBytes(base);
      const limit = Math.max(LIMIT.least, Math.min(LIMIT[rules.place], Math.floor(free / 2)));
      const e: TempEntry = { id, root, work, claude, cwd, dirs: dirsOf(layers, work), layers, rules, createdAt: Date.now(), limit };
      this.writeClaudeFolder(e);
      const policy: PolicyFile = { v: 1, rules, createdAt: e.createdAt, bootId: this.boot(), limit };
      fs.writeFileSync(path.join(root, POLICY), JSON.stringify(policy) + "\n", { mode: 0o600 });
      this.entries.set(id, e);
      setTempClaudeDir(id, claude);
      return e;
    } catch (err) {
      removeTree(root);
      throw err;
    }
  }

  private writeClaudeFolder(e: TempEntry): void {
    const user = (() => {
      try {
        return JSON.parse(fs.readFileSync(path.join(paths.claudeConfigDir, "settings.json"), "utf8")) as { language?: unknown };
      } catch {
        return {};
      }
    })();
    fs.writeFileSync(path.join(e.claude, "settings.json"), JSON.stringify(typeof user.language === "string" ? { language: user.language } : {}) + "\n", { mode: 0o600 });
    if (e.rules.memory !== "copy") return;
    const blocked = alwaysBlocked(claudeSignInDir().dir).filter((b) => b !== paths.claudeConfigDir && b !== path.join(paths.home, ".claude"));
    const files = [...(e.rules.chip === "tryout" ? [] : [path.join(paths.claudeConfigDir, "CLAUDE.md")]), ...e.rules.folders.flatMap((f) => folderInstructions(f.path))];
    const copies = [...new Set(files)].map((f) => instructionCopy(f, blocked)).filter((t): t is string => t !== undefined);
    if (copies.length) fs.writeFileSync(path.join(e.claude, "CLAUDE.md"), copies.join("\n"), { mode: 0o600 });
    const budget = { left: MEMORY_COPY_MAX };
    const index: string[] = [];
    const to = path.join(e.claude, "projects", projectDirName(e.cwd), "memory");
    for (const f of e.rules.folders) copyMemoryFolder(path.join(paths.claudeProjectsDir, projectDirName(f.path), "memory"), to, budget, index);
    if (index.length) fs.writeFileSync(path.join(to, "MEMORY.md"), index.join("\n\n") + "\n", { mode: 0o600 });
  }

  // What Claude Code starts with: where, its environment, and the options that keep it in.
  launch(e: TempEntry): { cwd: string; env: Record<string, string>; settings: Settings; dirs: string[]; mcpServers: Record<string, McpServerConfig>; wrap?: (command: string, args: string[]) => { command: string; args: string[] } } {
    const signIn = claudeSignInDir();
    // The sandbox shows a folder read only at its real path, so a PATH entry that reaches one through a link goes by
    // the real path.
    const search = (process.env.PATH ?? "")
      .split(":")
      .map((d) => {
        const real = d ? realOrSelf(d) : d;
        return e.rules.folders.some((f) => inside(real, f.path)) ? real : d;
      })
      .join(":");
    return {
      cwd: e.cwd,
      env: { CLAUDE_CONFIG_DIR: e.claude, CLAUDE_SECURESTORAGE_CONFIG_DIR: signIn.value, ...(process.env.PATH ? { PATH: search } : {}) },
      settings: tempSettings(e.rules, signIn.dir),
      dirs: e.dirs,
      mcpServers: e.rules.mcp ? userMcpServers() : {},
      ...(e.layers.length ? { wrap: (command: string, args: string[]) => launchCommand(e.layers, e.cwd, command, args) } : {}),
    };
  }

  // Removes the session's folder with everything Claude Code wrote there.
  erase(id: string): void {
    const e = this.entries.get(id);
    this.entries.delete(id);
    setTempClaudeDir(id, undefined);
    if (e) removeTree(e.root);
  }

  // At start: folders left from an earlier boot go, and this boot's come back as sessions without a process.
  load(): void {
    const now = this.boot();
    for (const base of new Set([tempPaths.memory, tempPaths.disk])) {
      let names: string[];
      try {
        names = fs.readdirSync(base);
      } catch {
        continue;
      }
      for (const name of names) {
        const root = path.join(base, name);
        let policy: PolicyFile | undefined;
        try {
          policy = JSON.parse(fs.readFileSync(path.join(root, POLICY), "utf8")) as PolicyFile;
        } catch {}
        if (!policy || policy.v !== 1 || policy.bootId !== now || !/^[0-9a-f-]{36}$/.test(name) || this.entries.has(name)) {
          removeTree(root);
          continue;
        }
        const layers = policy.rules.folders
          .filter((f) => f.mode === "tryout")
          .map((f, n) => ({ n, folder: f.path, upper: path.join(root, "layers", String(n), "upper"), work: path.join(root, "layers", String(n), "work") }));
        const work = path.join(root, "work");
        this.entries.set(name, {
          id: name,
          root,
          work,
          claude: path.join(root, "claude"),
          cwd: layers[0]?.folder ?? work,
          dirs: dirsOf(layers, work),
          layers,
          rules: policy.rules,
          createdAt: policy.createdAt,
          limit: policy.limit,
        });
        setTempClaudeDir(name, path.join(root, "claude"));
      }
    }
  }

  usage(e: TempEntry): { used: number; files: number } {
    const t = treeSize(e.root);
    return { used: t.bytes, files: t.files };
  }

  info(e: TempEntry, running: boolean): TempInfo {
    const { used, files } = this.usage(e);
    return { ...e.rules, work: e.work, used, files, limit: e.limit, free: freeBytes(e.root), createdAt: e.createdAt, running };
  }

  // Whether temporary sessions can start here, asked again once a minute.
  available(): TempAvailability {
    const now = Date.now();
    if (this.availability && now - this.availability.at < AVAILABILITY_MS) return this.availability.value;
    const value = tempAvailability();
    this.availability = { at: now, value };
    return value;
  }
}

// Whether temporary sessions can start here: Claude Code's command sandbox, and for tried-out folders a test run of the
// launcher on an empty folder.
export function tempAvailability(): TempAvailability {
  const linux = process.platform === "linux";
  const sandbox = process.platform === "darwin" || (linux && onPath("bwrap") && onPath("socat"));
  const sandboxWhy = sandbox ? undefined : linux ? "bwrap and socat are needed for Claude Code's sandbox" : "Claude Code's sandbox does not run on this system";
  const probe = (): { ok: boolean; why?: string } => {
    if (!linux) return { ok: false, why: "needs Linux" };
    try {
      return probeLayers(ownBase(tempPaths.memory));
    } catch (e) {
      return { ok: false, why: e instanceof Error ? e.message : String(e) };
    }
  };
  const layers = sandbox ? probe() : { ok: false, why: sandboxWhy };
  const why = { ...(sandboxWhy ? { sandbox: sandboxWhy } : {}), ...(layers.ok ? {} : { tryout: layers.why ?? "user namespaces are not available" }) };
  return {
    sandbox,
    tryout: layers.ok,
    ...(Object.keys(why).length ? { why } : {}),
    free: { memory: freeBytes(tempPaths.memory), disk: freeBytes(tempPaths.disk) },
  };
}

function dirsOf(layers: Layer[], work: string): string[] {
  return layers.length ? [...layers.slice(1).map((l) => l.folder), work] : [];
}
