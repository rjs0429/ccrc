import path from "node:path";
import { ECDH } from "node:crypto";
import { damagedLine, readOwnJson, setAsideCopy, writeFileAtomic } from "../config.ts";
import { isLang } from "../lang.ts";
import type { ClientKeys } from "./encrypt.ts";
import { DEFAULT_PREFS, TURN_END_MODES, VSCODE_DELAYS, type PushPrefs, type TurnEndMode } from "./types.ts";
import { generateVapidKeys, type VapidKeys } from "./vapid.ts";

export interface Subscription {
  endpoint: string;
  keys: ClientKeys;
  // The tailnet machine that subscribed ("local" for this machine).
  device: string;
  // The https origin the app subscribed from; push services get it as the contact for this broker.
  origin?: string;
  createdAt: number;
  prefs: PushPrefs;
}

// A refused request; the message is a code the web client knows. status: the push service's answer.
export class PushError extends Error {
  readonly status: number;

  constructor(code: string, status = 0) {
    super(code);
    this.status = status;
  }
}

const MAX_ENDPOINT = 2048;
const MAX_SUBSCRIPTIONS = 10;
const BASE64 = /^[A-Za-z0-9_+/-]+={0,2}$/;
// The push services of Safari, Chrome, Firefox and Edge. Subscriptions elsewhere are refused, so the
// broker never posts to other hosts.
const SERVICES = [".push.apple.com", ".googleapis.com", ".google.com", ".push.services.mozilla.com", ".notify.windows.com"];

export function isPushService(url: URL): boolean {
  return url.protocol === "https:" && !url.port && !url.username && !url.password && SERVICES.some((s) => url.hostname.endsWith(s));
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

export function parseEndpoint(v: unknown): string {
  if (typeof v !== "string" || !v || v.length > MAX_ENDPOINT || !URL.canParse(v)) throw new PushError("invalid_endpoint");
  return v;
}

function keyBytes(v: unknown, size: number): Buffer | undefined {
  if (typeof v !== "string" || v.length > 128 || !BASE64.test(v)) return undefined;
  const b = Buffer.from(v, "base64url");
  return b.length === size ? b : undefined;
}

function onCurve(point: Buffer): boolean {
  try {
    ECDH.convertKey(point, "prime256v1");
    return point[0] === 4;
  } catch {
    return false;
  }
}

// A browser's PushSubscription JSON: an https endpoint at a known push service, a P-256 public key and a 16-byte auth secret.
export function parseSubscription(v: unknown, allow: (url: URL) => boolean): { endpoint: string; keys: ClientKeys } {
  const o = obj(v);
  const endpoint = parseEndpoint(o?.endpoint);
  if (!allow(new URL(endpoint))) throw new PushError("unsupported_push_service");
  const keys = obj(o?.keys);
  const p256dh = keyBytes(keys?.p256dh, 65);
  const auth = keyBytes(keys?.auth, 16);
  if (!p256dh || !auth || !onCurve(p256dh)) throw new PushError("invalid_subscription");
  return { endpoint, keys: { p256dh: p256dh.toString("base64url"), auth: auth.toString("base64url") } };
}

const isTurnEnd = (v: unknown): v is TurnEndMode => TURN_END_MODES.includes(v as TurnEndMode);

// Applies the fields given in `v` over `base`; unknown fields are ignored. A screen from before the turn-end choice
// sends its on/off switch, turnDone, which stands for "remote" and "off".
export function parsePrefs(v: unknown, base: PushPrefs): PushPrefs {
  if (v === undefined) return base;
  const o = obj(v);
  if (!o) throw new PushError("invalid_prefs");
  const out = { ...base };
  if (o.vscodeDelaySec !== undefined) {
    if (typeof o.vscodeDelaySec !== "number" || !VSCODE_DELAYS.includes(o.vscodeDelaySec)) throw new PushError("invalid_prefs");
    out.vscodeDelaySec = o.vscodeDelaySec;
  }
  if (o.turnEnd !== undefined) {
    if (!isTurnEnd(o.turnEnd)) throw new PushError("invalid_prefs");
    out.turnEnd = o.turnEnd;
  } else if (o.turnDone !== undefined) {
    if (typeof o.turnDone !== "boolean") throw new PushError("invalid_prefs");
    out.turnEnd = o.turnDone ? "remote" : "off";
  }
  for (const key of ["details", "claude"] as const) {
    const v = o[key];
    if (v === undefined) continue;
    if (typeof v !== "boolean") throw new PushError("invalid_prefs");
    out[key] = v;
  }
  if (o.lang !== undefined) {
    if (!isLang(o.lang)) throw new PushError("invalid_prefs");
    out.lang = o.lang;
  }
  return out;
}

// Settings as saved, those from before the turn-end choice included: turnDone on became "remote", off became "off".
// A device saved before it named its language is written to in Korean.
function storedPrefs(p: Partial<PushPrefs> & { turnDone?: unknown } = {}): PushPrefs {
  const { turnDone, ...rest } = p;
  return {
    ...DEFAULT_PREFS,
    ...rest,
    turnEnd: isTurnEnd(rest.turnEnd) ? rest.turnEnd : turnDone === false ? "off" : "remote",
    lang: isLang(rest.lang) ? rest.lang : DEFAULT_PREFS.lang,
  };
}

interface PushFile {
  vapid?: VapidKeys;
  subscriptions: Subscription[];
}

const DAMAGED_TODO = "turn notifications on again on each phone";

const strings = (o: Record<string, unknown> | undefined, keys: string[]): boolean => o !== undefined && keys.every((k) => typeof o[k] === "string");

// An object with a usable key pair when it has one, and a list of subscriptions; an entry that is no object, or has
// no endpoint URL or no device name, is left out when it is read.
function pushShape(v: unknown): v is Partial<PushFile> {
  const o = obj(v);
  return o !== undefined && (o.vapid === undefined || strings(obj(o.vapid), ["publicKey", "privateKey"])) && (o.subscriptions === undefined || Array.isArray(o.subscriptions));
}

// The VAPID key pair and the subscribed devices, in <dir>/push.json readable by this user only. A damaged file
// (readOwnJson) is moved aside (unless setAside is false, for a look that changes nothing) and the store starts without
// it: a new key pair, so each phone turns notifications on again.
export class PushStore {
  readonly file: string;
  private data?: PushFile;
  private o: { log?: (line: string) => void; setAside?: boolean };

  constructor(dir: string, o: { log?: (line: string) => void; setAside?: boolean } = {}) {
    this.file = path.join(dir, "push.json");
    this.o = o;
  }

  private load(): PushFile {
    if (this.data) return this.data;
    const setAside = this.o.setAside ?? true;
    const r = readOwnJson(this.file, pushShape, setAside);
    if (r.damaged && setAside) this.o.log?.(damagedLine(this.file, r.damaged, DAMAGED_TODO));
    const raw = r.value ?? {};
    this.data = {
      vapid: raw.vapid,
      subscriptions: (raw.subscriptions ?? []).filter((s) => strings(obj(s), ["endpoint", "device"]) && URL.canParse(s.endpoint)).map((s) => ({ ...s, prefs: storedPrefs(obj(s.prefs)) })),
    };
    return this.data;
  }

  private save(): void {
    writeFileAtomic(this.file, JSON.stringify(this.data, null, 2) + "\n");
  }

  // Made on first use and then kept: every subscription is bound to this key.
  get vapid(): VapidKeys {
    const data = this.load();
    if (!data.vapid) {
      data.vapid = generateVapidKeys();
      this.save();
    }
    return data.vapid;
  }

  list(): Subscription[] {
    return [...this.load().subscriptions];
  }

  get(endpoint: string): Subscription | undefined {
    return this.load().subscriptions.find((s) => s.endpoint === endpoint);
  }

  // Adds or replaces the subscription for its endpoint; past the limit the oldest ones go.
  put(sub: Subscription): void {
    const data = this.load();
    const rest = data.subscriptions.filter((s) => s.endpoint !== sub.endpoint);
    data.subscriptions = [...rest, sub].sort((a, b) => a.createdAt - b.createdAt).slice(-MAX_SUBSCRIPTIONS);
    this.save();
  }

  remove(endpoint: string): Subscription | undefined {
    const data = this.load();
    const sub = data.subscriptions.find((s) => s.endpoint === endpoint);
    if (!sub) return undefined;
    data.subscriptions = data.subscriptions.filter((s) => s !== sub);
    this.save();
    return sub;
  }
}

// What `ccrc status` says of <dir>/push.json: that it cannot be read, or that a copy was moved aside and no phone has
// turned notifications on since; nothing when neither.
export function pushFileNote(dir: string): string | undefined {
  const file = path.join(dir, "push.json");
  const r = readOwnJson(file, pushShape, false);
  if (r.damaged) return `${file} cannot be read (${r.damaged.reason}); the broker moves it aside when it starts: then ${DAMAGED_TODO}`;
  const aside = setAsideCopy(file);
  return aside && !r.value?.subscriptions?.length ? `${path.join(dir, aside)} could not be read and was moved aside: ${DAMAGED_TODO}` : undefined;
}
