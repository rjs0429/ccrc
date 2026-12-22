import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import readline from "node:readline/promises";
import { readApiKey, writeApiKey } from "./api-key.ts";
import { Audit } from "./audit.ts";
import { credentialsWatch, setCredentials } from "./auth.ts";
import { watchConfig } from "./config-watch.ts";
import {
  BROKER_SESSIONS,
  CONFIG_KEYS,
  ConfigError,
  RESTART_KEYS,
  SWITCH_KEYS,
  brokerSessionsOf,
  damagedLine,
  loadConfig,
  newConfig,
  paths,
  readConfig,
  setAsideCopy,
  setConfigKey,
  type Config,
} from "./config.ts";
import { LOCAL_NAMED_DETAIL } from "./admin-protocol.ts";
import { DeviceGate, deviceAllowed, namesLocal } from "./devices.ts";
import { fileRootUnused } from "./file-roots.ts";
import { Doctor } from "./doctor.ts";
import { Hub } from "./hub.ts";
import { brokerVersion, installKind } from "./install.ts";
import { Leases } from "./lease.ts";
import { linkSocketPath } from "./link/protocol.ts";
import { LinkServer } from "./link/server.ts";
import { migrateConfigFile } from "./migrate.ts";
import { DEFAULT_HOURS, DEFAULT_STEP_UP_MINUTES, Passkeys, passkeysWatch } from "./passkeys.ts";
import { watchProcessErrors } from "./process-errors.ts";
import { Push } from "./push/index.ts";
import { pushFileNote } from "./push/subscriptions.ts";
import { PUSH_TEXT } from "./push/text.ts";
import { RemoteActivity } from "./remote-activity.ts";
import { searched } from "./routes/search.ts";
import { run as runCommand } from "./run.ts";
import { buildServer, closeServer } from "./server.ts";
import { inBrokerService } from "./service-cgroup.ts";
import { retagTranscripts } from "./sessions/entrypoint.ts";
import { sweepKept } from "./sessions/file-items.ts";
import { SessionManager } from "./sessions/manager.ts";
import { SessionSearch } from "./sessions/search.ts";
import { realRunner } from "./setup/io.ts";
import { ensureOomPolicy } from "./setup/service.ts";
import { tcpToBroker } from "./setup/tailscale.ts";
import { Store, type StoredLease } from "./store.ts";
import { TermClient } from "./term/client.ts";
import { TermService } from "./term/service.ts";
import { liveTermHost } from "./term/state.ts";
import { Uploads } from "./uploads.ts";
import { UPDATE_CHANNELS, type UpdateChannel } from "./releases.ts";
import { SettingsHistory } from "./settings-history.ts";
import { UpdateCheck } from "./update-check.ts";
import { rollback, update, updateStatus, type UpdateOptions } from "./update.ts";
import { envLang } from "./wrapper/hold.ts";
import { TurnStore } from "./wrapper/turns.ts";

const WARM_DELAY_MS = 5000;
// How often the trash and the file history drop what is past its days.
const SWEEP_MS = 3_600_000;
// How long a stop waits for requests in flight (an upload, a save) before it drops their connections.
const CLOSE_MS = 5000;
const LOGIN_TODO = "no phone can log in until the login is set again with ccrc passwd on this machine";

const USAGE = `usage: ccrc <command>
  serve                       run the broker
  passwd                      set the login ID and password, and end the current remote login
  status                      show configuration and login state
  logout                      end the current remote login
  version                     show the version (also --version)
  config path                 show where config.json is
  config get [key]            show the config, or one key of it
  config set <key> <value>    change a key; a value that is not JSON is taken as a string, on and off as true and false
  config set-api-key          store the Anthropic API key for brokerSessions "apiKey" (typed hidden, or from stdin)
  migrate [--json]            bring config.json to this version's format (serve does this too), and let VS Code list
                              the sessions of brokers before 0.5 (ccrc update runs it)
  update [--check] [--to <version>] [--channel stable|rc] [--yes] [--from <repository>[@<ref>]]
                              install a newer release beside this one and switch to it, or go back on failure
  rollback [--yes]            go back to the version before the last update
  passkey [list | remove <id> | reset [--yes]]
                              show or remove the passkeys phones confirm remote logins with; reset when one is lost
  setup [options]             check each part of the setup and do what is missing (setup --help)
  uninstall [--purge]         remove the install, VS Code's setting first (uninstall --help)
  term-host                   run the terminal host (serve starts it when a window opens a terminal)`;

// With --json, one line for `ccrc update`: the files changed, as "config/<path>", and the message. The transcripts it
// rewrites are not among the files, as a rollback puts back config and state alone.
function migrate(): void {
  const json = process.argv.slice(3).includes("--json");
  const r = migrateConfigFile();
  const retagged = retagTranscripts();
  const config = !r
    ? `No config yet at ${paths.configFile}; the broker makes one when it starts.`
    : !r.backupDir
      ? `Config is already of format ${r.to}.`
      : `Config moved from format ${r.from} to ${r.to}; the earlier file is in ${r.backupDir}`;
  if (!json) return console.log([config, ...retagged.map((t) => `${t.file} now lists in VS Code (original in ${t.backup})`)].join("\n"));
  const n = retagged.length;
  const message = n ? `${config} ${n === 1 ? "1 transcript" : `${n} transcripts`} of broker sessions before 0.5 now list${n === 1 ? "s" : ""} in VS Code (originals in ${path.dirname(retagged[0].backup)}).` : config;
  const changed = r?.backupDir ? [`config/${path.relative(paths.configDir, paths.configFile)}`] : [];
  console.log(JSON.stringify({ changed, message }));
}

async function serve(): Promise<void> {
  watchProcessErrors();
  const migrated = migrateConfigFile();
  if (migrated?.backupDir) console.log(`ccrc: config moved from format ${migrated.from} to ${migrated.to} (earlier file in ${migrated.backupDir})`);
  const config = loadConfig();
  const store = new Store();
  if (store.damaged) console.log(damagedLine(paths.credentialsFile, store.damaged, LOGIN_TODO));
  const leases = new Leases(store, config.leaseIdleMinutes);
  const audit = new Audit();
  new TurnStore({ dir: path.join(paths.stateDir, "turns") }).prune();
  if (inBrokerService()) void ensureOomPolicy({ xdgConfigHome: paths.xdgConfigHome, run: runCommand, log: (line) => console.log(line) }).catch(() => {});
  const manager = new SessionManager(config, audit);
  manager.pruneArchived();
  await manager.loadTemps();
  audit.bare = (sessionId) => manager.isTemp(sessionId);
  logUnusedFileRoots(config.fileRoots ?? []);
  void sweepKept();
  setInterval(() => void sweepKept(), SWEEP_MS).unref();
  const uploads = new Uploads(path.join(paths.stateDir, "uploads"));
  const hub = new Hub(manager, leases, audit, uploads, new RemoteActivity(path.join(paths.stateDir, "remote-activity.json")));
  const push = new Push(paths.configDir, { allowed: (device) => deviceAllowed(config, device) });
  const pruneSubscriptions = () => {
    for (const sub of push.prune()) audit.log("push_unsubscribe", { service: new URL(sub.endpoint).host, subscribedFrom: sub.device, reason: "not_allowed" });
  };
  pruneSubscriptions();
  push.watch(manager, hub);
  manager.watchOutside();
  manager.remoteReachable = () => hub.connected || push.reaches(leases.current()?.device);
  manager.remoteWatching = () => hub.connected;
  manager.holdLang = () => push.lang(leases.current()?.device) ?? envLang(process.env);
  const doctor = new Doctor({
    brokerCli: () => manager.cli.peek(),
    temp: () => manager.tempAvailable(true),
    servedTcp: () => tcpToBroker(realRunner, config.port),
    localNamed: () => namesLocal(config.allowedDevices) || namesLocal(config.terminalDevices),
  });
  doctor.start();
  const updates = new UpdateCheck({
    config,
    version: () => doctor.brokerVersion(),
    notify: (tag) => push.announce((lang) => ({ title: "ccrc", body: PUSH_TEXT[lang].update(tag), tag: "ccrc-update", data: { url: "/#/settings/status" } })),
  });
  updates.start();
  const links = new LinkServer(linkSocketPath());
  links.on("link", (link) => manager.attachLink(link));
  await links.listen();
  const gate = new DeviceGate(config.allowedDevices, config.allowLocal, undefined, config.host);
  const passkeys = new Passkeys(paths.passkeysFile, config.passkeyHours ?? DEFAULT_HOURS);
  passkeys.setStepUpMinutes(config.stepUpMinutes ?? DEFAULT_STEP_UP_MINUTES);
  hub.passkeyDue = (device) => passkeys.due(leases.current(), device);
  leases.on("revoked", (reason: string) => audit.log("lease_revoked", { reason }));
  leases.endUnless((device) => deviceAllowed(config, device));
  const terminals = new TermService({
    client: new TermClient({ log: (line) => console.log(line) }),
    leases,
    passkeys,
    audit,
    window: () => hub.activeWindow(),
    config: () => config,
    counted: (o) => hub.terminalsChanged(o),
    version: () => doctor.brokerVersion(),
  });
  hub.windowChanged = () => terminals.windowChanged();
  manager.knownTerminal = (id) => terminals.has(id);
  void terminals.start().catch(() => undefined);
  watchConfig(paths.configFile, config, {
    apply: (c, changed) => {
      gate.update(c.allowedDevices, c.allowLocal);
      if (changed.includes("allowedDevices") || changed.includes("allowLocal")) {
        pruneSubscriptions();
        leases.endUnless((device) => deviceAllowed(c, device));
      }
      leases.setIdleMinutes(c.leaseIdleMinutes);
      passkeys.setHours(c.passkeyHours ?? DEFAULT_HOURS);
      passkeys.setStepUpMinutes(c.stepUpMinutes ?? DEFAULT_STEP_UP_MINUTES);
      if (changed.includes("leaseIdleMinutes") || changed.includes("passkeyHours")) hub.loginChanged();
      if (["brokerSessions", "roots", "vscodeArchive", "continueAfterVscode", "fileRoots"].some((k) => changed.includes(k))) manager.emit("options_changed");
      if (changed.includes("fileRoots")) logUnusedFileRoots(c.fileRoots ?? []);
      if (changed.includes("vscodeArchive")) manager.emit("changed");
      if (changed.some((k) => k.startsWith("terminal") || k === "allowedDevices")) void terminals.configChanged(changed).catch(() => undefined);
      updates.configChanged(changed);
    },
    log: (line) => console.log(line),
  });
  // `ccrc config set-api-key` while the broker runs: an open phone learns that broker sessions can start now.
  fs.watchFile(paths.apiKeyFile, { interval: 2000 }, () => manager.emit("options_changed"));

  // `ccrc passwd` and `ccrc logout` edit the credentials file while the broker runs; a login gone from it is revoked by
  // the look at it here, unless a request found it gone first.
  const credentialsChanged = credentialsWatch(store);
  fs.watchFile(paths.credentialsFile, { interval: 2000 }, () => {
    const { passwordSet } = credentialsChanged();
    leases.current();
    if (passwordSet) hub.loginChanged();
  });
  // `ccrc passkey remove` and `reset` edit the passkeys file while the broker runs.
  const passkeysChanged = passkeysWatch(passkeys);
  fs.watchFile(passkeys.file, { interval: 2000 }, () => {
    if (passkeysChanged()) hub.loginChanged();
  });

  const search = new SessionSearch({}, paths.claudeProjectsDir, paths.searchIndexFile);
  const history = new SettingsHistory();
  const app = await buildServer({ store, leases, gate, audit, manager, hub, uploads, push, doctor, updates, search, passkeys, history, terminals, webDir: paths.webDir, logLevel: process.env.CCRC_LOG_LEVEL });
  await app.listen({ host: config.host, port: config.port });
  // The first search after a start finds the transcripts already read: those of the saved index at once, the others
  // once warming has read them. Warming follows the sessions searched after a start and every SWEEP_MS, so one hidden
  // or gone leaves the index within that; the index is saved after each, and on the way out.
  void search.load();
  const warm = async () => {
    await search.prewarm((await manager.list()).filter(searched));
    await search.save();
  };
  setTimeout(() => void warm().catch(() => undefined), WARM_DELAY_MS).unref();
  setInterval(() => void warm().catch(() => undefined), SWEEP_MS).unref();

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    hub.close();
    terminals.close();
    push.close();
    doctor.close();
    updates.close();
    await links.close();
    await manager.closeAll();
    await closeServer(app, CLOSE_MS);
    await search.save().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

function askHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    let value = "";
    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write("\n");
    };
    const onData = (chunk: string) => {
      for (const c of chunk) {
        if (c === "\r" || c === "\n") {
          cleanup();
          return resolve(value);
        }
        if (c === "\u0003") {
          cleanup();
          return reject(Error("cancelled"));
        }
        if (c === "\u007f" || c === "\b") value = Array.from(value).slice(0, -1).join("");
        else if (c >= " ") value += c;
      }
    };
    process.stdout.write(prompt);
    stdin.setEncoding("utf8");
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

async function passwd(): Promise<void> {
  if (!process.stdin.isTTY) throw Error("run this command in a terminal");
  const store = new Store();
  const { damaged } = store;
  if (damaged) console.log(`${paths.credentialsFile} could not be read (${damaged.reason})${damaged.movedTo ? `; moved it to ${path.basename(damaged.movedTo)}` : ""}. Set the login again.`);
  const current = store.state.user?.id;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const id = (await rl.question(current ? `ID [${current}]: ` : "ID: ")).trim() || current || "";
  rl.close();
  const password = await askHidden("Password: ");
  if ((await askHidden("Password again: ")) !== password) throw Error("the passwords do not match");
  const ended = await setCredentials(store, id, password, true);
  console.log(`Saved login for ${id}.`);
  if (ended) console.log("Remote login ended.");
}

function brokerSessionsText(mode: string): string {
  if (mode !== "apiKey") return mode;
  return readApiKey() ? "apiKey (key set)" : `apiKey (no key; run: ccrc config set-api-key)`;
}

function loginText(store: Store): string {
  const { user } = store.state;
  if (store.damaged) return `${paths.credentialsFile} cannot be read (${store.damaged.reason}); run: ccrc passwd, which moves it aside`;
  if (user) return `${user.id} (set ${user.changedAt})`;
  const aside = setAsideCopy(paths.credentialsFile);
  return `not set; run: ccrc passwd${aside ? ` (${path.join(paths.configDir, aside)} could not be read and was moved aside)` : ""}`;
}

function status(): void {
  const config = loadConfig();
  const store = new Store(paths.credentialsFile, false);
  const { lease, lockout } = store.state;
  console.log(`version:     ${brokerVersion() ?? "unknown"} (${KIND_TEXT[installKind()]})`);
  console.log(`config:      ${paths.configFile}`);
  console.log(`listen:      http://${config.host}:${config.port}`);
  console.log(`wrappers:    ${linkSocketPath()}${fs.existsSync(linkSocketPath()) ? "" : " (not listening)"}`);
  console.log(`devices:     ${config.allowedDevices.join(", ") || "(none; local access only)"}`);
  if (namesLocal(config.allowedDevices) || namesLocal(config.terminalDevices)) console.log(`warning:     ${LOCAL_NAMED_DETAIL}`);
  console.log(`update:      ${config.updateCheck !== false ? updateStatus(brokerVersion()) : "not looked for (updateCheck is false)"}`);
  console.log(`broker sessions: ${brokerSessionsText(brokerSessionsOf(config))}`);
  console.log(`login:       ${loginText(store)}`);
  console.log(`remote use:  ${lease ? `${lease.device}, last active ${new Date(lease.lastSeen).toLocaleString()}` : "none"}`);
  const pushNote = pushFileNote(paths.configDir);
  if (pushNote) console.log(`warning:     ${pushNote}`);
  console.log(`passkeys:    ${passkeysText(config.passkeyHours ?? DEFAULT_HOURS)}`);
  console.log(`file roots:  ${fileRootsText(config.fileRoots ?? []) || "(none; each session's own folders only)"}`);
  console.log(`terminals:   ${terminalsText(config)}`);
  if (lockout.lockedUntil > Date.now()) console.log(`locked until ${new Date(lockout.lockedUntil).toLocaleString()}`);
}

function terminalsText(c: Config): string {
  if (c.terminal !== true) return "off (turn on: ccrc config set terminal on)";
  const who = c.terminalDevices ? ["this machine", ...c.terminalDevices].join(", ") : "this machine and every allowed device";
  const host = liveTermHost();
  return `on for ${who}; ${host ? `host pid ${host.pid}${host.unit ? ` in ${host.unit}` : " outside a systemd scope"}` : "no host running"}`;
}

// The fileRoots entries, each the broker leaves out saying why.
function fileRootsText(entries: string[]): string {
  return entries.map((e) => (fileRootUnused(e) ? `${e} (not used: ${fileRootUnused(e)})` : e)).join(", ");
}

function logUnusedFileRoots(entries: string[]): void {
  for (const e of entries) if (fileRootUnused(e)) console.log(`ccrc: fileRoots entry ${e} not used: ${fileRootUnused(e)}`);
}

function passkeysText(hours: number): string {
  const keys = new Passkeys();
  try {
    const n = keys.list().length;
    return n ? `${n}; a remote login is confirmed with one when it starts and every ${hours} hours` : "none (ccrc settings on the phone > Account and security)";
  } catch {
    return `${keys.file} cannot be read; remote logins wait for a passkey (ccrc passkey reset empties it)`;
  }
}

const day = (ms: number) => new Date(ms).toLocaleString();

// The passkeys of the phones, which the broker reads again on its next request once this changes them.
async function passkey(): Promise<void> {
  const [sub = "list", ...rest] = process.argv.slice(3);
  const keys = new Passkeys();
  const listed = () => {
    try {
      return keys.list();
    } catch {
      throw Error(`cannot read ${keys.file}; ccrc passkey reset empties it`);
    }
  };
  if (sub === "list" && !rest.length) {
    const list = listed();
    if (!list.length) return console.log("No passkeys: remote logins are confirmed by the password alone.");
    for (const p of list) console.log(`${p.id.slice(0, 12)}  ${p.device} for ${p.rpId}, registered ${day(p.createdAt)}${p.lastUsedAt ? `, last used ${day(p.lastUsedAt)}` : ""}`);
    return;
  }
  if (sub === "remove" && rest.length === 1) {
    listed();
    const p = keys.find(rest[0]);
    if (!p) throw Error(`no single passkey starts with "${rest[0]}" (ccrc passkey list shows them)`);
    keys.remove(p.id);
    new Audit().log("passkey_removed", { device: "local", passkey: p.id.slice(0, 12), left: keys.list().length });
    console.log(`Removed the passkey ${p.id.slice(0, 12)} of ${p.device}.`);
    if (await endRemoteLogin((lease) => lease.device === p.device || lease.verifiedBy === p.device || lease.verifiedWith === p.id)) console.log("Remote login ended.");
    return;
  }
  if (sub === "reset" && rest.every((a) => a === "--yes" || a === "-y")) {
    if (!rest.length && !(await ask("Remove every passkey and end the remote login? Remote logins are then confirmed by the password alone until a phone registers one again."))) return;
    const n = keys.reset();
    new Audit().log("passkey_reset", { device: "local", ...(n !== undefined ? { removed: n } : {}) });
    console.log(n === undefined ? `Emptied ${keys.file}, which could not be read.` : `Removed ${n} passkey${n === 1 ? "" : "s"}.`);
    if (await endRemoteLogin()) console.log("Remote login ended.");
    return;
  }
  throw Error("usage: ccrc passkey [list | remove <id> | reset [--yes]]");
}

// Ends the current remote login when `ends` says so of it; whether it did. The broker sees its lease go from the file.
// Without a file to read, a running broker goes on with the login it knows, so this throws.
async function endRemoteLogin(ends: (lease: StoredLease) => boolean = () => true): Promise<boolean> {
  const file = paths.credentialsFile;
  const store = new Store(file, false);
  if (store.damaged) throw Error(`${file} cannot be read (${store.damaged.reason}), so a phone may still be logged in; run ccrc passwd, which moves the file aside, sets the login again and ends the remote one`);
  if (!fs.existsSync(file) && fs.existsSync(linkSocketPath())) throw Error(`there is no ${file}, but the running broker may still keep a phone logged in; run ccrc passwd, which sets the login again and ends the remote one`);
  const lease = store.state.lease;
  if (!lease || !ends(lease)) return false;
  delete store.state.lease;
  store.save();
  await store.keep((s) => s.lease !== undefined && delete s.lease);
  return true;
}

async function logout(): Promise<void> {
  console.log((await endRemoteLogin()) ? "Remote login ended." : "No remote login.");
}

const KIND_TEXT = { installed: "installed", git: "development checkout", plain: "unpacked copy" } as const;

function version(): void {
  console.log(`ccrc ${brokerVersion() ?? "unknown"} (${KIND_TEXT[installKind()]})`);
}

// A value as JSON when it reads as JSON, else the text itself.
function configValue(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function readSecret(prompt: string): Promise<string> {
  if (process.stdin.isTTY) return askHidden(prompt);
  let text = "";
  for await (const chunk of process.stdin) text += String(chunk);
  return text;
}

async function config(): Promise<void> {
  const [sub, key, ...rest] = process.argv.slice(3);
  const file = paths.configFile;
  switch (sub) {
    case "path":
      return console.log(file);
    case "get": {
      const c = fs.existsSync(file) ? readConfig(file).config : newConfig();
      if (key === undefined) return console.log(JSON.stringify(c, null, 2));
      if (!CONFIG_KEYS.includes(key)) throw new ConfigError(`unknown key "${key}"`);
      return console.log(JSON.stringify(c[key as keyof typeof c] ?? null));
    }
    case "set": {
      if (!key || rest.length !== 1) throw Error("usage: ccrc config set <key> <value>");
      if (!CONFIG_KEYS.includes(key) || key === "schemaVersion") throw new ConfigError(`unknown key "${key}"; keys: ${CONFIG_KEYS.filter((k) => k !== "schemaVersion").join(", ")}`);
      migrateConfigFile();
      const value = SWITCH_KEYS.includes(key) && (rest[0] === "on" || rest[0] === "off") ? rest[0] === "on" : configValue(rest[0]);
      if ((key === "allowedDevices" || key === "terminalDevices") && Array.isArray(value) && namesLocal(value.filter((n) => typeof n === "string"))) {
        throw new ConfigError(`${key} cannot name "local": ccrc calls this machine local and lets no tailnet machine in by that name`);
      }
      setConfigKey(key, value, file);
      console.log(`${key} = ${JSON.stringify(value)}`);
      if (RESTART_KEYS.includes(key)) console.log("A running broker takes this in after a restart: systemctl --user restart ccrc.service");
      if (key === "port") console.log("Then lead the phone's address to the new port: ccrc setup --only serve (with --https-port, if yours is not 8443)");
      if (key === "brokerSessions" && value === "apiKey" && !readApiKey()) console.log("No API key is stored yet: run ccrc config set-api-key");
      return;
    }
    case "set-api-key": {
      writeApiKey(await readSecret("Anthropic API key: "));
      console.log(`Saved the API key to ${paths.apiKeyFile}.`);
      const c = fs.existsSync(file) ? readConfig(file).config : undefined;
      if (c && brokerSessionsOf(c) !== "apiKey") console.log("Broker sessions use it once brokerSessions is apiKey: ccrc config set brokerSessions apiKey");
      return;
    }
    default:
      throw Error(`usage: ccrc config path | get [key] | set <key> <value> | set-api-key\n  brokerSessions takes ${BROKER_SESSIONS.join(", ")}`);
  }
}

async function ask(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) throw Error("no terminal to ask in: pass --yes");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
  rl.close();
  return answer === "y" || answer === "yes";
}

function updateArgs(args: string[]): UpdateOptions {
  const o: UpdateOptions = {};
  const value = (flag: string, i: number) => {
    if (args[i + 1] === undefined) throw Error(`${flag} needs a value`);
    return args[i + 1];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--check") o.check = true;
    else if (a === "--yes" || a === "-y") o.yes = true;
    else if (a === "--to") o.to = value(a, i++);
    else if (a === "--from") o.from = value(a, i++);
    else if (a === "--channel") {
      const c = value(a, i++);
      if (!UPDATE_CHANNELS.includes(c as UpdateChannel)) throw Error(`--channel takes ${UPDATE_CHANNELS.join(" or ")}`);
      o.channel = c as UpdateChannel;
    } else throw Error(`unknown option ${a}\n${USAGE}`);
  }
  return o;
}

async function updateCommand(): Promise<void> {
  process.exitCode = await update(updateArgs(process.argv.slice(3)), { ask });
}

async function rollbackCommand(): Promise<void> {
  const args = process.argv.slice(3);
  if (args.some((a) => a !== "--yes" && a !== "-y")) throw Error("usage: ccrc rollback [--yes]");
  process.exitCode = await rollback({ yes: args.length > 0 }, { ask });
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`ccrc needs Node.js 22.18 or newer (found ${process.versions.node})`);
  process.exit(1);
}
// Node drops a connection to an address that has not answered in 250 ms and goes to the next; a push service can be
// slower than that on all of its addresses, so each one gets 2 s.
net.setDefaultAutoSelectFamilyAttemptTimeout(2000);

const command = process.argv[2] ?? "serve";
const commands: Record<string, () => unknown> = { serve, passwd, status, logout, version, "--version": version, config, migrate, update: updateCommand, rollback: rollbackCommand, passkey };
commands.setup = async () => (await import("./setup/cli.ts")).setup(process.argv.slice(3));
commands.uninstall = async () => (await import("./setup/cli.ts")).uninstall(process.argv.slice(3));
commands["term-host"] = async () => (await import("./term/host.ts")).runTermHost();
const run = commands[command];
if (!run) {
  console.error(USAGE);
  process.exit(2);
}
try {
  await run();
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
