import net from "node:net";
import { LOCAL_DEVICE, inThisTailnet } from "../devices.ts";
import type { Runner } from "./io.ts";

// What setup reads from `tailscale status --json` and `tailscale serve status --json`.

export interface TsNode {
  HostName?: string;
  DNSName?: string;
  OS?: string;
  Online?: boolean;
  UserID?: number;
  Tags?: string[];
  ShareeNode?: boolean;
}

export interface TsStatus {
  BackendState?: string;
  Self?: TsNode;
  Peer?: Record<string, TsNode>;
  User?: Record<string, { LoginName?: string }>;
  CurrentTailnet?: { MagicDNSEnabled?: boolean; MagicDNSSuffix?: string };
  CertDomains?: string[] | null;
}

interface ServeConfig {
  TCP?: Record<string, { HTTPS?: boolean; TCPForward?: string; TerminateTLS?: string } | null>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  // A foreground `tailscale serve`'s config by its session, and a Tailscale Service's by its name.
  Foreground?: Record<string, ServeConfig | null>;
  Services?: Record<string, ServeConfig | null>;
}

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

async function json(run: Runner, args: string[]): Promise<Obj | undefined> {
  const r = await run.run("tailscale", args, { timeoutMs: 10_000 });
  if (r.code !== 0) return undefined;
  try {
    const v: unknown = JSON.parse(r.stdout);
    return isObject(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

// None when Tailscale is missing or its daemon does not answer.
export async function tailscaleStatus(run: Runner): Promise<TsStatus | undefined> {
  return (await json(run, ["status", "--json"])) as TsStatus | undefined;
}

// The machine's first DNS label, the name allowedDevices takes.
export function machineName(n: TsNode): string {
  return (n.DNSName ?? "").split(".")[0] || (n.HostName ?? "").toLowerCase();
}

export function dnsName(n: TsNode | undefined): string | undefined {
  return n?.DNSName?.replace(/\.$/, "") || undefined;
}

export interface Phone {
  name: string;
  os: string;
  online: boolean;
}

export interface Phones {
  // Those of the Tailscale user this machine belongs to.
  mine: Phone[];
  others: Phone[];
  // That user's login name, when the status gives it.
  user?: string;
  // Why no machine can count as that user's, when the status does not tell.
  unknown?: string;
  // A phone named "local" was left out: the broker never lets a tailnet machine in by that name.
  local?: boolean;
}

// A tagged machine belongs to its tags, whatever user the status gives it.
function owner(n: TsNode | undefined): number | undefined {
  return n && !n.Tags?.length && typeof n.UserID === "number" && n.UserID !== 0 ? n.UserID : undefined;
}

// iOS and Android machines of the tailnet that the broker can let in, online ones first, by whose they are.
export function phones(st: TsStatus | undefined): Phones {
  const self = st?.Self;
  const me = owner(self);
  const out: Phones = { mine: [], others: [] };
  const found = Object.values(st?.Peer ?? {})
    .filter((p) => /^(ios|android)$/i.test(p.OS ?? "") && inThisTailnet(p, self) && machineName(p))
    .sort((a, b) => Number(Boolean(b.Online)) - Number(Boolean(a.Online)) || machineName(a).localeCompare(machineName(b)));
  for (const p of found) {
    if (machineName(p).toLowerCase() === LOCAL_DEVICE) out.local = true;
    else (me !== undefined && owner(p) === me ? out.mine : out.others).push({ name: machineName(p), os: p.OS!, online: Boolean(p.Online) });
  }
  const user = me === undefined ? undefined : st?.User?.[String(me)]?.LoginName;
  if (user) out.user = user;
  if (st && self?.Tags?.length) out.unknown = `this machine is tagged (${self.Tags.join(", ")}), so it belongs to no Tailscale user`;
  else if (st && me === undefined) out.unknown = "Tailscale here does not say which user each machine belongs to";
  return out;
}

export function httpsReady(st: TsStatus | undefined): boolean {
  return Boolean(st?.CurrentTailnet?.MagicDNSEnabled) && (st?.CertDomains?.length ?? 0) > 0;
}

export interface Served {
  httpsPort: number;
  proxy: string;
}

// Every HTTPS port `tailscale serve` passes on at "/", with where it goes.
export async function servedPorts(run: Runner): Promise<Served[] | undefined> {
  const v = (await json(run, ["serve", "status", "--json"])) as ServeConfig | undefined;
  if (!v) return undefined;
  const out: Served[] = [];
  for (const [hostPort, web] of Object.entries(v.Web ?? {})) {
    const port = Number(hostPort.split(":").at(-1));
    const proxy = web?.Handlers?.["/"]?.Proxy;
    if (Number.isInteger(port) && proxy) out.push({ httpsPort: port, proxy });
  }
  return out;
}

// Whether a serve proxy target is the broker on this machine.
export function reachesBroker(proxy: string, brokerPort: number): boolean {
  const m = /^(?:https?:\/\/)?(127\.0\.0\.1|localhost|\[::1\]):(\d+)\/?$/.exec(proxy.trim());
  return Boolean(m) && Number(m![2]) === brokerPort;
}

export interface TcpForward {
  port: number;
  // Set up with --tls-terminated-tcp, not --tcp.
  tls: boolean;
}

const LOOPBACK_OR_ANY = new net.BlockList();
LOOPBACK_OR_ANY.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK_OR_ANY.addAddress("0.0.0.0", "ipv4");
LOOPBACK_OR_ANY.addAddress("::1", "ipv6");
LOOPBACK_OR_ANY.addAddress("::", "ipv6");

// Whether a TCP forward's host:port is the broker's port on this machine. The unspecified address and no host connect
// to loopback too, an IPv4 address may come in IPv6 form (::ffff:127.0.0.1), and systemd-resolved and hosts files call
// loopback *.localhost, localhost.localdomain, ip6-localhost, ip6-loopback, localhost4 and localhost6 as well.
function forwardsToBroker(target: string, brokerPort: number): boolean {
  const m = /^(.*):(\d+)$/.exec(target.trim());
  if (!m || Number(m[2]) !== brokerPort) return false;
  const host = m[1].replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "").toLowerCase();
  const kind = net.isIP(host);
  if (kind) return LOOPBACK_OR_ANY.check(host, kind === 4 ? "ipv4" : "ipv6");
  return host === "" || /^(?:(?:.+\.)?localhost(?:\.localdomain)?|localhost([46])(?:\.localdomain\1)?|ip6-(?:localhost|loopback))$/.test(host);
}

// The ports `tailscale serve` passes TCP on from to the broker as it is, without the X-Forwarded-For its HTTPS proxy
// adds.
export function tcpForwards(v: ServeConfig, brokerPort: number): TcpForward[] {
  const out: TcpForward[] = [];
  const visit = (c: ServeConfig | null | undefined) => {
    if (!isObject(c)) return;
    for (const [port, h] of Object.entries(c.TCP ?? {})) {
      if (typeof h?.TCPForward === "string" && forwardsToBroker(h.TCPForward, brokerPort)) out.push({ port: Number(port), tls: Boolean(h.TerminateTLS) });
    }
    for (const inner of [...Object.values(c.Foreground ?? {}), ...Object.values(c.Services ?? {})]) visit(inner);
  };
  visit(v);
  return out;
}

// None when tailscale serve status cannot be read.
export async function tcpToBroker(run: Runner, brokerPort: number): Promise<TcpForward[] | undefined> {
  const v = await json(run, ["serve", "status", "--json"]);
  return v && tcpForwards(v as ServeConfig, brokerPort);
}
