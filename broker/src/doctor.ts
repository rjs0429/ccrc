import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { LOCAL_NAMED_DETAIL, REMOTE_SSH_DETAIL, SEND_FILES_CLI, SERVE_TCP_DETAIL, TEMP_NO_SANDBOX, TEMP_NO_TRYOUT, TEMP_READY, type DoctorCheck, type DoctorResult, type HealthInfo } from "./admin-protocol.ts";
import type { TempAvailability } from "./protocol.ts";
import { bundledClaude, extensionFolders, versionBelow, type CliChoice } from "./claude-cli.ts";
import { ensureDir, paths, writeFileAtomic } from "./config.ts";
import { brokerVersion } from "./install.ts";
import { LineSplitter, parseLine } from "./link/lines.ts";
import type { TcpForward } from "./setup/tailscale.ts";
import { readSettings } from "./wrapper/vscode.ts";

// The options VS Code starts a conversation process with, less the ones about the conversation itself.
const LAUNCH_ARGS = [
  "--output-format",
  "stream-json",
  "--verbose",
  "--input-format",
  "stream-json",
  "--permission-prompt-tool=stdio",
  "--setting-sources=user,project,local",
];
// Variables that would make the wrapper step aside or tie Claude Code to a running VS Code or Claude Code.
const DROPPED_ENV = ["CCRC_WRAPPER", "CLAUDE_CODE_CONFIG_PROBE", "VSCODE_CODE_CACHE_PATH", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT"];
const KILL_WAIT_MS = 2000;
// VS Code can hand the wrapper path in the user settings to Remote-SSH windows too, where that file does not exist.
// A remote's own settings come first, so each remote needs the setting empty there; ccrc does not write them.
const REMOTE_SSH = /^ms-vscode-remote\.remote-ssh-\d+\.\d+\.\d+/;

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

export interface DoctorOptions {
  stateDir: string;
  // VS Code's extensions folder and user data folder.
  extensionsDir: string;
  vscodeDir: string;
  // VS Code's name for this platform in extension folder names.
  platform: string;
  repoDir: string;
  wrapper: string;
  // Added to the environment of the processes a check starts.
  env: NodeJS.ProcessEnv;
  stepTimeoutMs: number;
  intervalMs: number;
  startDelayMs: number;
  // The Claude Code a broker session starting now runs.
  brokerCli?: () => CliChoice;
  // The ports `tailscale serve` passes TCP on from to the broker, which only warns; none when it cannot be read.
  servedTcp?: () => Promise<TcpForward[] | undefined>;
  // Whether temporary sessions can start, and try out folders.
  temp?: () => Promise<TempAvailability>;
  // Whether allowedDevices or terminalDevices names "local", which only warns.
  localNamed?: () => boolean;
}

function defaults(): DoctorOptions {
  const repo = paths.codeRoot;
  return {
    stateDir: paths.stateDir,
    extensionsDir: paths.vscodeExtensionsDir,
    vscodeDir: paths.vscodeUserDir,
    platform: `${process.platform}-${process.arch}`,
    repoDir: repo,
    wrapper: path.join(repo, "bin", "ccrc-wrapper"),
    env: {},
    stepTimeoutMs: 30_000,
    intervalMs: 6 * 3600_000,
    startDelayMs: 10_000,
  };
}

function samePath(a: string, b: string): boolean {
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
}

function cliKey(c: HealthInfo["brokerCli"]): string | undefined {
  return c && `${c.version ?? "unknown"} ${c.source}`;
}

// A broker CLI too old to send files still runs everything else, so it only warns.
function brokerCheck(c: NonNullable<HealthInfo["brokerCli"]>): DoctorCheck {
  if (c.path && !fs.existsSync(c.path)) return { name: "broker_cli", ok: false, detail: `missing ${c.source}` };
  return { name: "broker_cli", ok: true, ...(versionBelow(c.version, SEND_FILES_CLI) ? { warn: true } : {}), detail: cliKey(c) };
}

// Temporary sessions are optional, so what keeps them from starting or trying out folders only warns.
function tempCheck(t: TempAvailability): DoctorCheck {
  if (!t.sandbox) return { name: "temp_sessions", ok: true, warn: true, detail: `${TEMP_NO_SANDBOX}: ${t.why?.sandbox ?? ""}` };
  if (!t.tryout) return { name: "temp_sessions", ok: true, warn: true, detail: `${TEMP_NO_TRYOUT}: ${t.why?.tryout ?? ""}` };
  return { name: "temp_sessions", ok: true, detail: TEMP_READY };
}

function isResult(v: unknown): v is DoctorResult {
  return isObject(v) && typeof v.ok === "boolean" && typeof v.at === "string" && Array.isArray(v.checks);
}

// The first of the promises to settle, or the fallback after ms.
function first<T>(promises: Promise<T>[], ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>((resolve) => (timer = setTimeout(() => resolve(fallback), ms)));
  return Promise.race([...promises, late]).finally(() => clearTimeout(timer));
}

// Checks that the wrapper still works with the Claude Code bundled in VS Code's extension, without a
// model call. It runs at start and every intervalMs when the extension or this broker changed since the
// last check, or that check failed; the result is kept in <stateDir>/doctor.json.
export class Doctor {
  private o: DoctorOptions;
  private firstTimer?: NodeJS.Timeout;
  private everyTimer?: NodeJS.Timeout;
  private running?: Promise<DoctorResult>;
  private child?: ChildProcess;
  private result?: DoctorResult | null;
  private broker?: string | null;
  private cli = new Map<string, Promise<string | undefined>>();

  constructor(options: Partial<DoctorOptions> = {}) {
    this.o = { ...defaults(), ...options };
  }

  start(): void {
    this.brokerVersion();
    const tick = () => void this.checkIfDue().catch(() => {});
    this.firstTimer = setTimeout(tick, this.o.startDelayMs);
    this.everyTimer = setInterval(tick, this.o.intervalMs);
    this.firstTimer.unref();
    this.everyTimer.unref();
  }

  close(): void {
    clearTimeout(this.firstTimer);
    clearInterval(this.everyTimer);
    this.child?.kill("SIGTERM");
  }

  async checkIfDue(): Promise<DoctorResult | undefined> {
    const last = this.last();
    const same = last?.ok && last.extensionVersion === this.extension()?.version && last.brokerVersion === this.brokerVersion();
    if (same && last.brokerCli === cliKey(await this.brokerCli())) return undefined;
    return this.run();
  }

  run(): Promise<DoctorResult> {
    this.running ??= this.check().finally(() => (this.running = undefined));
    return this.running;
  }

  async info(): Promise<HealthInfo> {
    const ext = this.extension();
    return {
      brokerVersion: this.brokerVersion(),
      extensionVersion: ext?.version,
      cliVersion: ext ? await this.cliVersion(this.claudeOf(ext.dir)) : undefined,
      wrapper: this.wrapperSetting(),
      brokerCli: await this.brokerCli(),
      last: this.last(),
      running: Boolean(this.running),
    };
  }

  last(): DoctorResult | undefined {
    if (this.result === undefined) {
      try {
        const v: unknown = JSON.parse(fs.readFileSync(this.resultFile(), "utf8"));
        this.result = isResult(v) ? v : null;
      } catch {
        this.result = null;
      }
    }
    return this.result ?? undefined;
  }

  // The newest Claude Code extension for this platform, leaving out versions VS Code marked for removal.
  extension(): { version: string; dir: string } | undefined {
    return extensionFolders(this.o.extensionsDir, this.o.platform)[0];
  }

  private async brokerCli(): Promise<HealthInfo["brokerCli"]> {
    const c = this.o.brokerCli?.();
    if (!c) return undefined;
    const version = c.version ?? (c.path ? await this.cliVersion(c.path) : undefined);
    return { source: c.source, ...(version ? { version } : {}), ...(c.path ? { path: c.path } : {}) };
  }

  // The version the broker started as (see install.ts), read once.
  brokerVersion(): string | undefined {
    if (this.broker === undefined) this.broker = brokerVersion({ root: this.o.repoDir }) ?? null;
    return this.broker ?? undefined;
  }

  wrapperSetting(): HealthInfo["wrapper"] {
    let settings: Obj;
    try {
      settings = readSettings(this.o.vscodeDir);
    } catch {
      return { on: false, thisBroker: false, unreadable: true };
    }
    const setting = settings["claudeCode.claudeProcessWrapper"];
    const wrapper = typeof setting === "string" && setting ? setting : undefined;
    const vars = settings["claudeCode.environmentVariables"];
    const off = Array.isArray(vars) && vars.some((v) => isObject(v) && v.name === "CCRC_WRAPPER" && v.value === "off");
    return { path: wrapper, on: Boolean(wrapper) && !off, thisBroker: Boolean(wrapper) && samePath(wrapper!, this.o.wrapper) };
  }

  private hasRemoteSsh(): boolean {
    let names: string[];
    let obsolete: Obj = {};
    try {
      names = fs.readdirSync(this.o.extensionsDir);
    } catch {
      return false;
    }
    try {
      const v: unknown = JSON.parse(fs.readFileSync(path.join(this.o.extensionsDir, ".obsolete"), "utf8"));
      if (isObject(v)) obsolete = v;
    } catch {}
    return names.some((n) => REMOTE_SSH.test(n) && !obsolete[n]);
  }

  private resultFile(): string {
    return path.join(this.o.stateDir, "doctor.json");
  }

  private claudeOf(extDir: string): string {
    return bundledClaude(extDir);
  }

  private env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    const env = { ...process.env, ...this.o.env, ...extra };
    for (const k of DROPPED_ENV) delete env[k];
    return env;
  }

  private cliVersion(claude: string): Promise<string | undefined> {
    let key: string;
    try {
      key = `${claude}:${fs.statSync(claude).mtimeMs}`;
    } catch {
      return Promise.resolve(undefined);
    }
    let version = this.cli.get(key);
    if (!version) {
      version = new Promise((resolve) => {
        execFile(claude, ["--version"], { env: this.env(), timeout: this.o.stepTimeoutMs }, (err, stdout) => {
          resolve(err ? undefined : /^\s*(\d+\.\d+\.\d+\S*)/.exec(String(stdout))?.[1]);
        });
      });
      this.cli.set(key, version);
      void version.then((v) => {
        if (!v) this.cli.delete(key);
      });
    }
    return version;
  }

  private async check(): Promise<DoctorResult> {
    const ext = this.extension();
    const checks: DoctorCheck[] = [{ name: "extension", ok: Boolean(ext), detail: ext?.version ?? "not found" }];
    let cliVersion: string | undefined;
    if (ext) {
      const claude = this.claudeOf(ext.dir);
      cliVersion = fs.existsSync(claude) ? await this.cliVersion(claude) : undefined;
      checks.push({ name: "cli", ok: Boolean(cliVersion), detail: cliVersion ?? (fs.existsSync(claude) ? "no version" : "not found") });
      if (cliVersion) {
        const smoke = await this.smoke(claude).catch((e: Error) => [{ name: "initialize", ok: false, detail: e.message }]);
        checks.push(...smoke);
      }
    }
    const broker = await this.brokerCli();
    if (broker) checks.push(brokerCheck(broker));
    if ((await this.o.servedTcp?.())?.length) checks.push({ name: "serve_tcp", ok: true, warn: true, detail: SERVE_TCP_DETAIL });
    if (this.wrapperSetting().on && this.hasRemoteSsh()) checks.push({ name: "remote_ssh", ok: true, warn: true, detail: REMOTE_SSH_DETAIL });
    if (this.o.temp) checks.push(tempCheck(await this.o.temp()));
    if (this.o.localNamed?.()) checks.push({ name: "devices", ok: true, warn: true, detail: LOCAL_NAMED_DETAIL });
    const result: DoctorResult = {
      ok: checks.every((c) => c.ok),
      at: new Date().toISOString(),
      extensionVersion: ext?.version,
      cliVersion,
      brokerVersion: this.brokerVersion(),
      ...(broker ? { brokerCli: cliKey(broker) } : {}),
      checks,
    };
    this.result = result;
    try {
      writeFileAtomic(this.resultFile(), JSON.stringify(result, null, 2) + "\n");
    } catch {}
    return result;
  }

  // Asks Claude Code, started through the wrapper, what VS Code asks first, then ends its input and expects
  // a clean exit. It runs in <stateDir>/doctor, the same folder each time as Claude Code keeps a project
  // folder for every folder it starts in; the wrapper's socket path leads nowhere, so no broker sees it.
  private async smoke(claude: string): Promise<DoctorCheck[]> {
    const dir = path.join(this.o.stateDir, "doctor");
    const cwd = path.join(dir, "cwd");
    fs.rmSync(dir, { recursive: true, force: true });
    ensureDir(cwd);
    const child = spawn(this.o.wrapper, [claude, ...LAUNCH_ARGS], {
      cwd,
      env: this.env({ CCRC_LINK_SOCKET: path.join(dir, "none", "link.sock"), CCRC_WRAPPER_LOG: path.join(dir, "wrapper.log"), CCRC_STATE_DIR: dir }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    const replies = new Map<string, (r: Obj) => void>();
    const split = new LineSplitter((line) => {
      const m = parseLine(line);
      const r = m?.type === "control_response" && isObject(m.response) ? m.response : undefined;
      if (r && typeof r.request_id === "string") replies.get(r.request_id)?.(r);
    });
    let stderr = "";
    child.stdout!.on("data", (c: Buffer) => split.push(c));
    child.stderr!.on("data", (c: Buffer) => (stderr = (stderr + c.toString("utf8")).slice(-2000)));
    child.stdin!.on("error", () => {});
    const exit = new Promise<string>((resolve) => {
      child.on("error", (e) => resolve(`cannot start: ${e.message}`));
      child.on("close", (code, signal) => resolve(signal ? `signal ${signal}` : `exit code ${code}`));
    });
    const gone = exit.then(() => undefined);
    const ask = (id: string, request: Obj): Promise<Obj | undefined> => {
      child.stdin!.write(JSON.stringify({ type: "control_request", request_id: id, request }) + "\n");
      return first([new Promise<Obj>((resolve) => replies.set(id, resolve)), gone], this.o.stepTimeoutMs, undefined);
    };
    const failure = (r: Obj | undefined) => (!r ? "no answer" : typeof r.error === "string" ? r.error.slice(0, 300) : String(r.subtype));

    const checks: DoctorCheck[] = [];
    const init = await ask("doctor-1", { subtype: "initialize" });
    const answer = isObject(init?.response) ? init.response : {};
    const models = Array.isArray(answer.models) ? answer.models.length : 0;
    const commands = Array.isArray(answer.commands) ? answer.commands.length : 0;
    const initOk = init?.subtype === "success" && models > 0 && commands > 0;
    checks.push({ name: "initialize", ok: initOk, detail: init?.subtype === "success" ? `${models} models, ${commands} commands` : failure(init) });
    if (initOk) {
      const context = await ask("doctor-2", { subtype: "get_context_usage", detail: "summary" });
      checks.push({ name: "context", ok: context?.subtype === "success", ...(context?.subtype === "success" ? {} : { detail: failure(context) }) });
    }
    child.stdin!.end();
    const ended = await first([exit], this.o.stepTimeoutMs, "timed out");
    if (ended === "timed out") {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), KILL_WAIT_MS).unref();
    }
    const clean = ended === "exit code 0";
    const said = stderr.trim().split("\n").pop()?.slice(0, 300);
    checks.push({ name: "exit", ok: clean, ...(clean ? {} : { detail: said ? `${ended}: ${said}` : ended }) });
    this.child = undefined;
    return checks;
  }
}
