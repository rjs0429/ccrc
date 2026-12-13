import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import type { Audit } from "./audit.ts";
import { LoginGone, checkCredentials, setCredentials } from "./auth.ts";
import { setConfigKey } from "./config.ts";
import { ClaudeSettings } from "./claude-settings.ts";
import { DeviceGate, LOCAL_DEVICE, loopbackHost } from "./devices.ts";
import type { Doctor } from "./doctor.ts";
import type { UpdateCheck } from "./update-check.ts";
import type { Hub, WindowTag } from "./hub.ts";
import { tokenHash, type Leases } from "./lease.ts";
import { PASSKEY_CLOSE, type Passkeys } from "./passkeys.ts";
import { BUILD_META, MAX_WS_BYTES, PAGE_CAPS, PERMISSION_MODES, VIEW_PREFIX } from "./protocol.ts";
import type { Push } from "./push/index.ts";
import { registerAttachments } from "./routes/attachments.ts";
import { registerAudit } from "./routes/audit.ts";
import { registerClaudeSettings } from "./routes/claude-settings.ts";
import { registerFileRoots } from "./routes/file-roots.ts";
import { registerFiles } from "./routes/files.ts";
import { registerGit } from "./routes/git.ts";
import { registerHealth } from "./routes/health.ts";
import { registerPasskeys } from "./routes/passkeys.ts";
import { registerPush } from "./routes/push.ts";
import { registerSearch } from "./routes/search.ts";
import { SettingsChanges, registerSettingsHistory } from "./routes/settings-history.ts";
import { registerTerminals } from "./routes/terminals.ts";
import { registerUploads } from "./routes/upload.ts";
import { TERM_CLOSE } from "./term/protocol.ts";
import type { TermService } from "./term/service.ts";
import type { SessionManager } from "./sessions/manager.ts";
import type { SessionSearch } from "./sessions/search.ts";
import type { SettingsHistory } from "./settings-history.ts";
import type { Store } from "./store.ts";
import type { Uploads } from "./uploads.ts";

declare module "fastify" {
  interface FastifyRequest {
    device: string;
  }
}

const COOKIE = "ccrc";
const COOKIE_MAX_AGE_SEC = 30 * 24 * 3600;
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' wss:",
  // The viewer's frame shows only this origin's pages, wherever a page in it tries to go.
  "frame-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join("; ");

export interface ServerDeps {
  store: Store;
  leases: Leases;
  gate: DeviceGate;
  audit: Audit;
  manager: SessionManager;
  hub: Hub;
  uploads: Uploads;
  push: Push;
  doctor: Doctor;
  updates?: UpdateCheck;
  // Claude Code's settings file; ~/.claude/settings.json unless given.
  claudeSettings?: ClaudeSettings;
  webDir: string;
  logLevel?: string;
  logStream?: NodeJS.WritableStream;
  search?: SessionSearch;
  // The version /api/ping reports; the doctor's unless given.
  version?: () => string | undefined;
  // The phones' passkeys; without them no login waits for one.
  passkeys?: Passkeys;
  // Where settings changes are kept to be undone; without it none are.
  history?: SettingsHistory;
  // The terminals; without them /api/terminals does not answer and /ws/term closes.
  terminals?: TermService;
  // How long a request's body may stop coming before its connection is dropped; BODY_STALL_MS unless given.
  bodyStallMs?: number;
}

// A request body that stops coming for this long ends its connection; one that keeps coming, however slowly, does not.
const BODY_STALL_MS = 60_000;

// Drops the connection of a request whose body stopped coming for `ms`, with what came of the body.
function dropStalled(raw: IncomingMessage, ms: number): void {
  const body = Number(raw.headers["content-length"]) > 0 || raw.headers["transfer-encoding"] !== undefined;
  const socket = raw.socket;
  if (!body || raw.complete || !(socket instanceof net.Socket)) return;
  let read = socket.bytesRead;
  let at = Date.now();
  const timer = setInterval(() => {
    if (raw.complete || socket.destroyed) return clearInterval(timer);
    if (socket.bytesRead !== read) {
      read = socket.bytesRead;
      at = Date.now();
    } else if (Date.now() - at >= ms) {
      clearInterval(timer);
      socket.destroy();
    }
  }, Math.max(Math.round(ms / 6), 20));
  timer.unref();
}

// Closes the server, waiting up to `ms` for requests in flight; past that their connections are dropped, and it
// resolves a second later at most whatever is left.
export async function closeServer(app: { close(): PromiseLike<unknown>; server: { closeAllConnections(): void } }, ms: number): Promise<void> {
  const closed = Promise.resolve(app.close()).then(
    () => true,
    () => true,
  );
  const within = (t: number) => Promise.race([closed, new Promise<false>((r) => setTimeout(() => r(false), t).unref())]);
  if (await within(ms)) return;
  app.server.closeAllConnections();
  await within(1000);
}


// A file ticket or view key in a URL opens files without the login cookie until it expires, so request logs hide it.
export function loggedUrl(url: string): string {
  return url.replace(/^(\/api\/(?:file-ticket|view)\/)[^/?#]+/, "$1[redacted]");
}

// Browsers send Origin on POST and WebSocket requests; it must name this host by the scheme the page has: https through
// `tailscale serve` (X-Forwarded-For) unless the host is loopback, http otherwise. Hosts are compared as URLs, so a
// default port written out on one side still matches.
function sameOrigin(req: FastifyRequest): boolean {
  let origin: URL;
  try {
    origin = new URL(req.headers.origin ?? "");
  } catch {
    return false;
  }
  const forwarded = !DeviceGate.direct(req.socket.remoteAddress, req.headers["x-forwarded-for"]);
  return [req.headers.host, req.headers["x-forwarded-host"]].flat().some((h) => {
    if (!h || origin.protocol !== (forwarded && !loopbackHost(h) ? "https:" : "http:")) return false;
    try {
      return new URL(`${origin.protocol}//${h}`).host === origin.host;
    } catch {
      return false;
    }
  });
}

const WINDOW_ID = /^[A-Za-z0-9-]{8,64}$/;

// A page names itself and numbers its connections in /ws?w=&n=; a page that does not is a window like any other.
function windowTag(q: { w?: unknown; n?: unknown }): WindowTag | undefined {
  const seq = Number(q.n);
  return typeof q.w === "string" && WINDOW_ID.test(q.w) && typeof q.n === "string" && Number.isSafeInteger(seq) && seq >= 0 ? { id: q.w, seq } : undefined;
}

// What a page says it does in /ws?c=, of what this broker knows.
function pageCaps(q: { c?: unknown }): string[] {
  return typeof q.c === "string" ? q.c.split(",").filter((c) => PAGE_CAPS.includes(c)) : [];
}

// The build index.html names, read again whenever the file changes, as a build may replace it while the broker runs.
function webBuild(webDir: string): () => string | undefined {
  const file = path.join(webDir, "index.html");
  const meta = new RegExp(`<meta name="${BUILD_META}" content="([^"]+)"`);
  let last: { mtimeMs: number; build?: string } | undefined;
  return () => {
    try {
      const { mtimeMs } = fs.statSync(file);
      if (last?.mtimeMs !== mtimeMs) last = { mtimeMs, build: fs.readFileSync(file, "utf8").match(meta)?.[1] };
      return last.build;
    } catch {
      return undefined;
    }
  };
}

const COMPRESS_MIN = 1024;
const FRAMED = /^(i?frame|embed|object)$/;
// How often the log tells of requests refused for their host name.
const HOST_LOG_MS = 60_000;
// How often the audit log tells of one address's requests refused for their device, and how many addresses it counts
// one by one, the least lately told making room once its minute is over; while none is, the others count together.
const DENIED_LOG_MS = 60_000;
const DENIED_KEEP = 256;
const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

// The encoding a request accepts, brotli first; q=0 refuses one.
function encodingFor(req: FastifyRequest): "br" | "gzip" | undefined {
  const accepted = new Set(
    String(req.headers["accept-encoding"] ?? "")
      .split(",")
      .map((part) => part.trim().split(";"))
      .filter(([, q]) => !/^\s*q=0(\.0*)?\s*$/.test(q ?? ""))
      .map(([name]) => name.trim().toLowerCase()),
  );
  return accepted.has("br") ? "br" : accepted.has("gzip") ? "gzip" : undefined;
}

export async function buildServer(d: ServerDeps) {
  const app = Fastify({
    logger: {
      level: d.logLevel ?? "info",
      ...(d.logStream ? { stream: d.logStream } : {}),
      serializers: {
        req: (req: FastifyRequest) => ({ method: req.method, url: loggedUrl(req.url), host: req.host, remoteAddress: req.ip, remotePort: req.socket?.remotePort }),
      },
    },
    bodyLimit: 256 * 1024,
  });
  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: MAX_WS_BYTES, perMessageDeflate: { threshold: 1024 } } });
  app.decorateRequest("device", "");

  d.hub.webBuild ??= webBuild(d.webDir);

  // A request must name this machine (DeviceGate.knownHost): a page whose own name was made to lead here does not.
  let hostLogged = 0;
  let hostsRefused = 0;
  app.addHook("onRequest", async (req, reply) => {
    dropStalled(req.raw, d.bodyStallMs ?? BODY_STALL_MS);
    if (await d.gate.knownHost(req.headers.host)) return;
    hostsRefused++;
    if (Date.now() - hostLogged >= HOST_LOG_MS) {
      req.log.warn({ host: String(req.headers.host ?? "").slice(0, 200), refused: hostsRefused }, "refused requests for a host name that is not this machine's");
      hostLogged = Date.now();
      hostsRefused = 0;
    }
    return reply.code(403).header("connection", "close").send({ error: "unknown_host" });
  });

  // By address, or by why for a refusal without one (never by Host, as a request may name any address there): when the
  // audit log last told of its refusals, and how many came since.
  const denied = new Map<string, { at: number; refused: number }>();
  let others = { at: 0, refused: 0 };
  app.addHook("onRequest", async (req, reply) => {
    // The installer and `ccrc update` ask for the version on this machine whether or not allowLocal lets it in.
    if (req.method === "GET" && req.url.split("?")[0] === "/api/ping" && DeviceGate.direct(req.socket.remoteAddress, req.headers["x-forwarded-for"])) {
      req.device = LOCAL_DEVICE;
      return;
    }
    const check = await d.gate.check(req.socket.remoteAddress, req.headers["x-forwarded-for"], req.headers.host);
    if (!check.ok) {
      const key = check.ip ?? check.reason ?? "";
      const now = Date.now();
      const full = !denied.has(key) && denied.size >= DENIED_KEEP && now - denied.values().next().value!.at < DENIED_LOG_MS;
      const told = full ? others : denied.get(key);
      if (told && now - told.at < DENIED_LOG_MS) told.refused++;
      else if (full) {
        d.audit.log("device_denied", { refused: others.refused + 1, reason: "many" });
        others = { at: now, refused: 0 };
      } else {
        d.audit.log("device_denied", { ip: check.ip, refused: (told?.refused ?? 0) + 1, reason: check.reason, host: check.host });
        denied.delete(key);
        denied.set(key, { at: now, refused: 0 });
        if (denied.size > DENIED_KEEP) denied.delete(denied.keys().next().value!);
      }
      return reply.code(403).type("text/plain").send("Forbidden");
    }
    req.device = check.device;
    // The app frames only the pages it views; nothing else of it answers a request for a frame, cookie or not.
    if (FRAMED.test(String(req.headers["sec-fetch-dest"] ?? "")) && !req.url.startsWith(VIEW_PREFIX)) return reply.code(403).send({ error: "framed" });
    const unsafe = req.method !== "GET" && req.method !== "HEAD";
    if ((unsafe || req.routeOptions.url === "/ws" || req.routeOptions.url === "/ws/term") && !sameOrigin(req)) return reply.code(403).send({ error: "bad_origin" });
  });

  app.addHook("onSend", async (req, reply) => {
    if (!reply.hasHeader("Content-Security-Policy")) reply.header("Content-Security-Policy", CSP);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    // An API answer stays out of the browser's cache unless its route says how to keep it.
    if ((req.url.startsWith("/api/") || req.routeOptions.url?.startsWith("/api/")) && !reply.hasHeader("Cache-Control")) reply.header("Cache-Control", "no-store");
  });

  // Answers in JSON go compressed to a browser that takes it; the web app's files are compressed when it is built.
  app.addHook("onSend", async (req, reply, payload) => {
    if (typeof payload !== "string" || payload.length < COMPRESS_MIN || reply.hasHeader("content-encoding")) return payload;
    if (!String(reply.getHeader("content-type") ?? "").startsWith("application/json")) return payload;
    const vary = reply.getHeader("vary");
    reply.header("vary", vary ? `${String(vary)}, Accept-Encoding` : "Accept-Encoding");
    const encoding = encodingFor(req);
    if (!encoding) return payload;
    reply.header("content-encoding", encoding);
    reply.removeHeader("content-length");
    const size = Buffer.byteLength(payload);
    return encoding === "br" ? brotli(payload, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: size } }) : gzip(payload);
  });

  const token = (req: FastifyRequest): string | undefined => req.cookies[COOKIE];
  const loggedIn = (req: FastifyRequest): boolean => d.leases.validate(token(req));
  const passkeyDue = (req: FastifyRequest): boolean => Boolean(d.passkeys?.due(d.leases.current(), req.device));
  const requireAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!loggedIn(req)) return reply.code(401).send({ error: "unauthorized" });
    if (passkeyDue(req)) return reply.code(401).send({ error: "passkey_required" });
  };
  const requireLogin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!loggedIn(req)) return reply.code(401).send({ error: "unauthorized" });
  };

  const version = d.version ?? (() => d.doctor.brokerVersion());
  app.get("/api/ping", async () => ({ ok: true, version: version() ?? null }));

  // passkey "due": the login holds, and a passkey has to confirm it before anything else answers; passkeyLeftMs: how
  // long until one has to confirm it again. While logged in it also says how long the login lasts without activity and
  // when its password was set: the phone's copy of recent conversations shows no longer than the login, nor past a
  // passkey's confirmation, and goes once the password changes.
  app.get("/api/me", async (req) => {
    d.store.reload();
    const user = d.store.state.user;
    const loggedInNow = loggedIn(req);
    const due = loggedInNow && passkeyDue(req);
    const confirmAt = loggedInNow && !due && req.device !== LOCAL_DEVICE ? d.passkeys?.dueAt(d.leases.current()) : undefined;
    return {
      configured: Boolean(user),
      loggedIn: loggedInNow,
      device: req.device,
      ...(due ? { passkey: "due" } : {}),
      ...(confirmAt !== undefined ? { passkeyLeftMs: Math.max(0, confirmAt - Date.now()) } : {}),
      ...(loggedInNow ? { leaseIdleMinutes: d.leases.idleMinutes, ...(user?.changedAt ? { loginSetAt: user.changedAt } : {}) } : {}),
    };
  });

  app.post<{ Body: { id?: unknown; password?: unknown; takeover?: unknown } }>("/api/login", async (req, reply) => {
    const { id, password, takeover } = req.body ?? {};
    if (typeof id !== "string" || typeof password !== "string" || id.length > 64 || password.length > 1024) {
      return reply.code(400).send({ error: "invalid" });
    }
    const check = await checkCredentials(d.store, id, password);
    if (!check.ok) {
      d.audit.log("login_failed", { device: req.device, reason: check.reason });
      return reply.code(check.reason === "locked" ? 429 : 401).send({ error: check.reason, retryAfterSec: check.retryAfterSec });
    }
    const current = d.leases.current();
    if (current && takeover !== true) {
      return reply.code(409).send({ error: "in_use", device: current.device, lastSeen: current.lastSeen });
    }
    const issued = d.leases.issue(req.device);
    d.audit.log("login", { device: req.device, takeover: Boolean(current) });
    reply.setCookie(COOKIE, issued, { httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: COOKIE_MAX_AGE_SEC });
    return { ok: true, ...(d.passkeys?.due(d.leases.current(), req.device) ? { passkey: "due" } : {}) };
  });

  app.post("/api/logout", async (req, reply) => {
    if (loggedIn(req)) {
      d.leases.revoke("logout");
      d.audit.log("logout", { device: req.device });
    }
    reply.clearCookie(COOKIE, { path: "/" });
    return { ok: true };
  });

  app.post<{ Body: { current?: unknown; next?: unknown } }>("/api/password", { preHandler: requireAuth }, async (req, reply) => {
    const { current, next } = req.body ?? {};
    const user = d.store.state.user;
    if (typeof current !== "string" || typeof next !== "string" || !user) return reply.code(400).send({ error: "invalid" });
    const check = await checkCredentials(d.store, user.id, current);
    if (!check.ok) return reply.code(check.reason === "locked" ? 429 : 401).send({ error: check.reason, retryAfterSec: check.retryAfterSec });
    try {
      await setCredentials(d.store, user.id, next, false, tokenHash(token(req) ?? ""));
    } catch (e) {
      if (e instanceof LoginGone) return reply.code(401).send({ error: "unauthorized" });
      return reply.code(400).send({ error: "weak_password", message: e instanceof Error ? e.message : String(e) });
    }
    d.audit.log("password_changed", { device: req.device });
    return { ok: true };
  });

  app.get("/api/sessions", { preHandler: requireAuth }, async () => d.manager.list());

  app.get("/api/options", { preHandler: requireAuth }, async () => ({
    models: await d.manager.modelList(),
    modes: PERMISSION_MODES,
    folders: await d.manager.folders(),
    brokerSessions: d.manager.brokerSessions(),
    vscodeArchive: d.manager.vscodeArchiveOn(),
    continueAfterVscode: d.manager.continueAfterVscode(),
    fileRoots: d.manager.fileRoots(),
    temp: await d.manager.tempAvailable?.(),
    vscodeChat: d.manager.vscodeChat(),
  }));

  // The config keys the phone sets: whether sessions VS Code archived count as archived in the list, and whether a turn
  // VS Code left goes on in the broker.
  const claudeSettings = d.claudeSettings ?? new ClaudeSettings();
  const changes = new SettingsChanges({ ...d, claudeSettings, requireAuth });
  const switches = { vscodeArchive: "/api/options/vscode-archive", continueAfterVscode: "/api/options/continue-after-vscode" } as const;
  for (const [key, url] of Object.entries(switches) as [keyof typeof switches, string][]) {
    app.post<{ Body: { on?: unknown } }>(url, { preHandler: requireAuth }, async (req, reply) => {
      const on = req.body?.on;
      if (typeof on !== "boolean") return reply.code(400).send({ error: "invalid" });
      const before = changes.lookCcrc()[key];
      try {
        setConfigKey(key, on);
      } catch (e) {
        req.log.warn({ err: e }, "config not written");
        return reply.code(500).send({ error: "config_unwritable" });
      }
      if (key === "vscodeArchive") d.manager.setVscodeArchive(on);
      else d.manager.setContinueAfterVscode(on);
      d.audit.log("config", { device: req.device, key, value: on });
      const [entry] = changes.record("ccrc", req.device, before === on ? [] : [{ key, before, after: on }]);
      return { [key]: on, ...(entry ? { entry } : {}) };
    });
  }

  const routes = { ...d, claudeSettings, requireAuth, changes };
  if (d.passkeys) await registerPasskeys(app, { ...routes, passkeys: d.passkeys, requireLogin });
  await registerUploads(app, routes);
  await registerPush(app, routes);
  await registerClaudeSettings(app, routes);
  await registerSettingsHistory(app, routes);
  await registerAudit(app, routes);
  await registerHealth(app, routes);
  await registerFiles(app, routes);
  await registerFileRoots(app, routes);
  await registerAttachments(app, routes);
  await registerSearch(app, routes, d.search);
  if (d.terminals) await registerTerminals(app, { ...routes, terminals: d.terminals });
  await registerGit(app, routes);

  app.get<{ Querystring: { w?: string; n?: string; c?: string } }>("/ws", { websocket: true }, (socket, req) => {
    const t = token(req);
    if (!t || !d.leases.validate(t)) {
      socket.close(4001, "unauthorized");
      return;
    }
    if (passkeyDue(req)) {
      socket.close(PASSKEY_CLOSE, "passkey required");
      return;
    }
    d.hub.attach(socket, req.device, t, windowTag(req.query), pageCaps(req.query));
  });

  app.get<{ Querystring: { w?: string } }>("/ws/term", { websocket: true }, (socket, req) => {
    if (!d.terminals) return socket.close(TERM_CLOSE.off, "terminal off");
    d.terminals.open(socket, req.device, token(req), req.query.w);
  });

  if (fs.existsSync(path.join(d.webDir, "index.html"))) {
    await app.register(fastifyStatic, {
      root: d.webDir,
      prefix: "/",
      preCompressed: true,
      setHeaders: (res, file) => {
        res.header("Cache-Control", file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache");
      },
    });
    // A file under /assets/ that this build does not have is missing, never the page: a page of another build asks for it.
    app.setNotFoundHandler((req, reply) => {
      const route = req.url.split("?")[0];
      if (req.method === "GET" && !route.startsWith("/api/") && !route.startsWith("/assets/")) return reply.header("Cache-Control", "no-cache").sendFile("index.html");
      return reply.code(404).send({ error: "not_found" });
    });
  } else {
    app.get("/", async (_req, reply) => reply.type("text/plain").send("ccrc: the web app is not built (npm run build)"));
  }

  return app;
}
