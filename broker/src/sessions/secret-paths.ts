import fs from "node:fs";
import path from "node:path";
import { paths } from "../paths.ts";
import { farMount, realNear, shortNamesAt } from "./folder-state.ts";

// Names and paths are compared folded as a file system that folds case may fold them: composition, full case folding
// (ſ to s, ẞ to ss), the characters it may ignore (a zero-width space) and the dots that end a name (exFAT, FAT).
export const foldName = (s: string) =>
  s
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/(?<=[^/.])\.+(?=\/|$)/g, "")
    .normalize("NFC")
    .toLowerCase()
    .toUpperCase()
    .toLowerCase()
    .normalize("NFC");

export function inside(p: string, root: string): boolean {
  const rel = path.relative(root, p);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

const SECRET_DIRS = new Set([".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".password-store", ".gcloud", ".codex", ".terraform.d"]);
const SECRET_NAMES = new Set([
  ".netrc",
  "_netrc",
  ".npmrc",
  ".pypirc",
  ".pgpass",
  ".git-credentials",
  ".htpasswd",
  ".credentials.json",
  "credentials.json",
  ".boto",
  ".s3cfg",
  ".dockercfg",
  ".vault-token",
]);
const SECRET_PATTERNS = [
  /^\.claude\.json(\..*)?$/,
  /^\.env(\..*)?$/,
  /^\.envrc$/,
  /\.env$/,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/,
  /^ssh_host_.*_key$/,
  /^credentials(\.toml)?$/,
  /\.tfstate(\.backup)?$/,
  /\.tfvars(\.json)?$/,
];
const SECRET_SUBPATHS = [
  "/.config/gcloud/",
  "/.config/gh/hosts.yml",
  "/.config/hub/",
  "/.config/github-copilot/",
  "/.config/rclone/rclone.conf/",
  "/.cargo/credentials",
  "/.local/share/keyrings/",
];

// Files that hold keys or tokens, and ccrc's own state, are never shown, wherever they lie; nor is a secret of the
// home folder kept elsewhere, where it lies (linkedSecrets).
export function isSecretPath(p: string): boolean {
  if (named(p)) return true;
  const to = linkedSecrets();
  if (!to.length) return false;
  const f = keyOf(p);
  return to.some((t) => f === t || f.startsWith(`${t}/`));
}

// Folders of the home folder that hold secrets by name, whose entries are looked at besides the home folder's own.
const HOLDERS = [".config", ".config/gh", ".config/rclone", ".cargo", ".local/share", ".claude"];
const LINKED_MS = 1000;
let linked: { at: number; to: string[] } | undefined;

const keyOf = (p: string) => foldName(path.resolve(p));

// Where the home folder's secrets kept elsewhere lie: the real path of each secret by name or place in the home folder,
// in HOLDERS and right in a secret folder of those, when it differs from the path the secret is named by (a link, or a
// linked folder on the way). One that is the home folder or holds it is left out. Read again once a second at most.
// Nothing on a remote mount farMount names is read: a folder there is not looked through, and a link leads as far as it.
function linkedSecrets(): string[] {
  const now = Date.now();
  if (linked && now - linked.at < LINKED_MS) return linked.to;
  const homes = [paths.home, realIfThere(paths.home) ?? paths.home].map(keyOf);
  const to = new Set<string>();
  const seen = new Set<string>();
  const look = (dir: string, deeper: boolean): void => {
    if (seen.has(dir) || farMount(dir)) return;
    seen.add(dir);
    let real: string;
    let entries: fs.Dirent[];
    try {
      real = fs.realpathSync(dir);
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const moved = keyOf(real) !== keyOf(dir);
    for (const e of entries) {
      const link = e.isSymbolicLink();
      if (!link && !moved && !(deeper && e.isDirectory())) continue;
      const p = path.join(dir, e.name);
      const whole = named(path.join(p, "_"));
      if (!whole && !named(p)) continue;
      const at = link ? realNear(p) : path.join(real, e.name);
      if (at === undefined) continue;
      const k = keyOf(at);
      if (homes.some((h) => k === h || inside(h, k))) continue;
      if (k !== keyOf(p)) to.add(k);
      if (whole && deeper) look(p, false);
    }
  };
  look(paths.home, true);
  for (const d of [...HOLDERS.map((h) => path.join(paths.home, h)), paths.claudeConfigDir, path.dirname(paths.configDir), path.dirname(paths.stateDir)]) look(d, true);
  linked = { at: now, to: [...to] };
  return linked.to;
}

// The home folder's secret places are read again at the next check.
export function forgetLinkedSecrets(): void {
  linked = undefined;
}

function realIfThere(p: string): string | undefined {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
}

// Whether a part of `abs` below a mount of a file system that also opens a file by its short 8.3 name is shaped as one
// (`SETTIN~1.JSO`): it may stand for any name in its folder, a secret or a settings file among them.
function shortName(abs: string): boolean {
  const at = shortNamesAt(abs);
  if (at === undefined) return false;
  return abs
    .slice(at.length)
    .split("/")
    .some((part) => {
      const m = /^([^.]{1,8})(\.[^.]{1,3})?$/.exec(part.replace(/\.+$/, "").toLowerCase());
      return Boolean(m && /.~[0-9a-z]/.test(m[1]));
    });
}

// A secret by its name and place.
function named(p: string): boolean {
  if (shortName(path.resolve(p))) return true;
  const lower = keyOf(p);
  const segs = lower.split(path.sep).filter(Boolean);
  const name = segs[segs.length - 1] ?? "";
  if (segs.slice(0, -1).some((s) => SECRET_DIRS.has(s))) return true;
  if (SECRET_NAMES.has(name) || SECRET_PATTERNS.some((r) => r.test(name))) return true;
  if (SECRET_SUBPATHS.some((s) => `${lower}/`.includes(s))) return true;
  if (segs[0] === "proc") return true;
  // The user's Claude Code settings hold env values the settings screen hides, and so do the copies ccrc keeps of them.
  const claudeDirs = [path.join(paths.home, ".claude"), paths.claudeConfigDir].map(keyOf);
  if (/^settings(\.local)?\.json/.test(name) && claudeDirs.includes(path.dirname(lower))) return true;
  return [paths.configDir, paths.stateDir].some((d) => inside(lower, keyOf(d)));
}
