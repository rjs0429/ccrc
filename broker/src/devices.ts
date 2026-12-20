import { execFile } from "node:child_process";
import net from "node:net";

// A refusal names the tailnet address, else why: this machine's own page while allowLocal is off ("local"), a request
// that came to loopback without `tailscale serve` (with its Host), or one from another address ("not_loopback").
export type DeviceCheck = { ok: true; device: string } | { ok: false; ip?: string; reason?: "local" | "no_forward" | "not_loopback"; host?: string };

interface TailscaleNode {
  HostName?: string;
  DNSName?: string;
  TailscaleIPs?: string[];
  // A machine of another tailnet that this one was shared with.
  ShareeNode?: boolean;
}

interface TailscaleStatus {
  Self?: TailscaleNode;
  Peer?: Record<string, TailscaleNode>;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const REFRESH_MS = 60_000;
const MISS_REFRESH_MS = 10_000;
const HOST = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9.-]+))(?::\d{1,5})?$/i;
const HOST_KEPT = 200;

// The name a Host header gives, lowercased, without brackets or a final dot; undefined for one that is not a host.
function hostName(host: string | undefined): string | undefined {
  const m = HOST.exec(host ?? "");
  return (m && normalizeIp(m[1] ?? m[2]).replace(/\.$/, "")) || undefined;
}

// Whether a Host names this machine by loopback, by any port: 127.0.0.0/8, [::1] or localhost.
export function loopbackHost(host: string | undefined): boolean {
  const name = hostName(host);
  return name === "localhost" || name === "::1" || (name !== undefined && net.isIPv4(name) && name.startsWith("127."));
}

// The device name of a request this machine makes itself. No tailnet machine is let in by it, whatever the lists say.
export const LOCAL_DEVICE = "local";

export const namesLocal = (list: readonly string[] | undefined): boolean => Boolean(list?.some((n) => n.toLowerCase() === LOCAL_DEVICE));

// Whether the config lets a device in now: this machine by allowLocal, a tailnet machine by its name in allowedDevices.
export function deviceAllowed(config: { allowedDevices: readonly string[]; allowLocal: boolean }, device: string): boolean {
  return device === LOCAL_DEVICE ? config.allowLocal : config.allowedDevices.some((n) => n.toLowerCase() === device.toLowerCase());
}

export function runTailscaleStatus(): Promise<TailscaleStatus> {
  return new Promise((resolve, reject) => {
    execFile("tailscale", ["status", "--json"], { timeout: 5000, maxBuffer: 8 << 20 }, (err, stdout) => {
      if (err) return reject(err);
      try {
        resolve(JSON.parse(stdout) as TailscaleStatus);
      } catch (e) {
        reject(e);
      }
    });
  });
}

function normalizeIp(ip: string): string {
  const v = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return v.startsWith("::ffff:") && v.includes(".") ? v.slice(7) : v;
}

const tailnetOf = (n: { DNSName?: string }) => (n.DNSName ?? "").toLowerCase().replace(/\.$/, "").split(".").slice(1).join(".");

// Whether DeviceGate can let a machine of `tailscale status` in. Machines shared in from another tailnet carry that
// tailnet's name, and sharee machines are listed only so they can reach this one.
export function inThisTailnet(node: { DNSName?: string; ShareeNode?: boolean }, self: { DNSName?: string } | undefined): boolean {
  if (node.ShareeNode) return false;
  const tailnet = self ? tailnetOf(self) : "";
  return !tailnet || tailnetOf(node) === tailnet;
}

// Requests through `tailscale serve` arrive from loopback with the tailnet client address as the
// last X-Forwarded-For entry. Only allowed machines get through, named by the first label of their
// MagicDNS name in this tailnet: unlike the host name a machine reports itself, the tailnet keeps
// that unique. A request without the header comes from this machine when its Host is loopback or the name it listens on; by
// another name it came through a proxy that passes TCP on, as `tailscale serve` can, and is refused.
// Any local process can add the header, so allowLocal does not keep out other users of this machine.
export class DeviceGate {
  private names: Set<string>;
  private allowLocal: boolean;
  private status: () => Promise<TailscaleStatus>;
  private ipToName = new Map<string, string>();
  private refreshedAt = 0;
  // This machine's MagicDNS name, from the last look at `tailscale status` that gave one: a look that fails or names
  // none keeps it.
  private self = "";
  private lookedAt = 0;
  private looking?: Promise<void>;
  // The name the broker listens on (config `host`), when it is one.
  private listening: string | undefined;

  constructor(names: string[], allowLocal: boolean, status = runTailscaleStatus, host?: string) {
    this.names = new Set(names.map((n) => n.toLowerCase()));
    this.allowLocal = allowLocal;
    this.status = status;
    this.listening = hostName(host);
  }

  // Takes a changed config: the next request maps addresses to names again.
  update(names: string[], allowLocal: boolean): void {
    this.names = new Set(names.map((n) => n.toLowerCase()));
    this.allowLocal = allowLocal;
    this.ipToName = new Map();
    this.refreshedAt = 0;
  }

  // A request this machine made itself, not one `tailscale serve` passed on.
  static direct(remoteAddress: string | undefined, forwardedFor: string | string[] | undefined): boolean {
    return Boolean(remoteAddress && LOOPBACK.has(remoteAddress)) && !(Array.isArray(forwardedFor) ? forwardedFor.join("") : forwardedFor);
  }

  refresh(): Promise<void> {
    this.looking ??= this.look().finally(() => (this.looking = undefined));
    return this.looking;
  }

  private async look(): Promise<void> {
    this.lookedAt = Date.now();
    const st = await this.status();
    const map = new Map<string, string>();
    for (const node of [st.Self, ...Object.values(st.Peer ?? {})]) {
      if (!node || !inThisTailnet(node, st.Self)) continue;
      const label = (node.DNSName ?? "").split(".")[0].toLowerCase();
      const name = this.names.has(label) && label !== LOCAL_DEVICE ? label : undefined;
      if (!name) continue;
      for (const ip of node.TailscaleIPs ?? []) map.set(normalizeIp(ip), name);
    }
    this.ipToName = map;
    this.refreshedAt = Date.now();
    const self = (st.Self?.DNSName ?? "").trim().toLowerCase().replace(/\.$/, "");
    if (self) this.self = self;
  }

  // Whether a request's Host names this machine, by any port: an address (a page is made to lead here only under a
  // name, never an address), localhost, the name it listens on, or its tailnet name.
  namesThis(host: string | undefined): boolean {
    const name = hostName(host);
    return name !== undefined && (net.isIP(name) !== 0 || name === "localhost" || name === this.listening || name === this.self);
  }

  // Whether a Host is the name the broker listens on (config `host`) when that is a name, as a loopback alias such as
  // ip6-localhost is: a page of this machine opens it by that name.
  private listensAt(host: string | undefined): boolean {
    const name = hostName(host);
    return name !== undefined && name === this.listening && net.isIP(name) === 0;
  }

  // The same, with `tailscale status` looked at again for a name not known once the last look is MISS_REFRESH_MS old, and
  // the look under way awaited.
  async knownHost(host: string | undefined): Promise<boolean> {
    if (this.namesThis(host)) return true;
    if (hostName(host) === undefined || (!this.looking && Date.now() - this.lookedAt < MISS_REFRESH_MS)) return false;
    await this.refresh().catch(() => {});
    return this.namesThis(host);
  }

  async check(remoteAddress: string | undefined, forwardedFor: string | string[] | undefined, host?: string): Promise<DeviceCheck> {
    if (!remoteAddress) return { ok: false };
    if (!LOOPBACK.has(remoteAddress)) return { ok: false, ip: normalizeIp(remoteAddress), reason: "not_loopback" };
    const header = Array.isArray(forwardedFor) ? forwardedFor.join(",") : forwardedFor;
    if (!header) {
      if (loopbackHost(host) || this.listensAt(host)) return this.allowLocal ? { ok: true, device: LOCAL_DEVICE } : { ok: false, reason: "local" };
      const name = hostName(host);
      return { ok: false, reason: "no_forward", ...(name ? { host: name.slice(0, HOST_KEPT) } : {}) };
    }

    const ip = normalizeIp(header.split(",").filter((s) => s.trim()).at(-1) ?? "");
    const age = Date.now() - this.refreshedAt;
    if (age > REFRESH_MS || (!this.ipToName.has(ip) && age > MISS_REFRESH_MS)) {
      await this.refresh().catch(() => {});
    }
    const name = this.ipToName.get(ip);
    return name ? { ok: true, device: name } : { ok: false, ip };
  }
}
