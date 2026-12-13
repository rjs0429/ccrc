import { test } from "node:test";
import assert from "node:assert/strict";
import { DeviceGate, LOCAL_DEVICE, deviceAllowed, namesLocal } from "../src/devices.ts";

const status = async () => ({
  Self: { HostName: "laptop", DNSName: "laptop.example.ts.net.", TailscaleIPs: ["100.64.0.1", "fd7a:115c:a1e0::1"] },
  Peer: {
    a: { HostName: "localhost", DNSName: "phone.example.ts.net.", TailscaleIPs: ["100.64.0.2", "fd7a:115c:a1e0::2"] },
    b: { HostName: "other-host", DNSName: "other-host.example.ts.net.", TailscaleIPs: ["100.64.0.3"] },
  },
});

test("local requests pass only when allowed", async () => {
  assert.deepEqual(await new DeviceGate([], true, status).check("127.0.0.1", undefined, "127.0.0.1:8737"), { ok: true, device: "local" });
  assert.equal((await new DeviceGate([], false, status).check("127.0.0.1", undefined, "127.0.0.1:8737")).ok, false);
});

test("a request without X-Forwarded-For is this machine's only by a loopback Host: by another name a TCP forward passed it on", async () => {
  const gate = new DeviceGate(["phone"], true, status);
  for (const host of ["127.0.0.1:8737", "localhost:8737", "LOCALHOST", "localhost.:80", "[::1]:8737", "127.0.1.1", "[::ffff:127.0.0.1]:8737"]) {
    assert.deepEqual(await gate.check("127.0.0.1", undefined, host), { ok: true, device: LOCAL_DEVICE }, host);
  }
  for (const host of ["laptop.example.ts.net", "Laptop.Example.TS.net.:443", "100.64.0.1:443", "[fd7a:115c:a1e0::1]", "laptop", "0.0.0.0:8737", "192.0.2.10", "127.1", "localhost.example.com", "", undefined]) {
    const check = await gate.check("127.0.0.1", undefined, host);
    assert.deepEqual([check.ok, !check.ok && check.reason], [false, "no_forward"], String(host));
  }
  assert.deepEqual(await gate.check("127.0.0.1", undefined, "Laptop.Example.TS.net.:443"), { ok: false, reason: "no_forward", host: "laptop.example.ts.net" });
  assert.deepEqual(await gate.check("127.0.0.1", undefined, `${"a".repeat(300)}.example.com`), { ok: false, reason: "no_forward", host: "a".repeat(200) });
  assert.deepEqual(await gate.check("127.0.0.1", undefined, undefined), { ok: false, reason: "no_forward" });
  assert.deepEqual(await new DeviceGate(["phone"], false, status).check("127.0.0.1", undefined, "localhost:8737"), { ok: false, reason: "local" });
  assert.deepEqual(await gate.check("127.0.0.1", "100.64.0.2", "laptop.example.ts.net"), { ok: true, device: "phone" }, "through tailscale serve");
});

test("without X-Forwarded-For, the name the broker listens on counts as loopback; an address it listens on does not", async () => {
  const alias = new DeviceGate(["phone"], true, status, "ip6-localhost");
  assert.deepEqual(await alias.check("::1", undefined, "ip6-localhost:8737"), { ok: true, device: LOCAL_DEVICE });
  assert.deepEqual(await alias.check("::1", undefined, "laptop.example.ts.net:8443"), { ok: false, reason: "no_forward", host: "laptop.example.ts.net" });
  assert.deepEqual(await new DeviceGate(["phone"], false, status, "ip6-localhost").check("::1", undefined, "ip6-localhost"), { ok: false, reason: "local" });
  assert.deepEqual(await new DeviceGate(["phone"], true, status, "0.0.0.0").check("127.0.0.1", undefined, "0.0.0.0:8737"), { ok: false, reason: "no_forward", host: "0.0.0.0" });
});

test("requests that do not come through loopback are refused, by the address they came from", async () => {
  assert.deepEqual(await new DeviceGate(["phone"], true, status).check("100.64.0.2", undefined), { ok: false, ip: "100.64.0.2", reason: "not_loopback" });
  assert.deepEqual(await new DeviceGate(["phone"], true, status).check("::ffff:192.0.2.7", "100.64.0.2"), { ok: false, ip: "192.0.2.7", reason: "not_loopback" });
  assert.deepEqual(await new DeviceGate(["phone"], true, status).check(undefined, undefined), { ok: false });
});

test("allowed tailnet machines pass by IPv4 and IPv6", async () => {
  const gate = new DeviceGate(["phone"], false, status);
  assert.deepEqual(await gate.check("127.0.0.1", "100.64.0.2"), { ok: true, device: "phone" });
  assert.deepEqual(await gate.check("::1", "fd7a:115c:a1e0::2"), { ok: true, device: "phone" });
});

test("other machines are refused, judged by the last forwarded address", async () => {
  const gate = new DeviceGate(["phone"], true, status);
  assert.deepEqual(await gate.check("127.0.0.1", "100.64.0.3"), { ok: false, ip: "100.64.0.3" });
  assert.equal((await gate.check("127.0.0.1", "100.64.0.2, 100.64.0.3")).ok, false);
  assert.equal((await gate.check("127.0.0.1", "100.64.0.3, 100.64.0.2")).ok, true);
});

test("a changed device list and allowLocal hold from the next request", async () => {
  const gate = new DeviceGate(["phone"], true, status);
  assert.equal((await gate.check("127.0.0.1", "100.64.0.3")).ok, false);
  gate.update(["phone", "other-host"], false);
  assert.deepEqual(await gate.check("127.0.0.1", "100.64.0.3"), { ok: true, device: "other-host" });
  assert.equal((await gate.check("127.0.0.1", undefined, "127.0.0.1:8737")).ok, false);
  gate.update([], true);
  assert.equal((await gate.check("127.0.0.1", "100.64.0.2")).ok, false);
});

test("only the MagicDNS name of a machine of this tailnet counts, not the host name it reports itself", async () => {
  const st = async () => ({
    Self: { HostName: "laptop", DNSName: "laptop.example.ts.net.", TailscaleIPs: ["100.64.0.1"] },
    Peer: {
      a: { HostName: "phone", DNSName: "phone-1.example.ts.net.", TailscaleIPs: ["100.64.0.2"] },
      b: { HostName: "phone", DNSName: "other-host.other.ts.net.", TailscaleIPs: ["100.64.0.3"] },
      c: { HostName: "x", DNSName: "phone.other.ts.net.", TailscaleIPs: ["100.64.0.4"] },
      d: { HostName: "y", DNSName: "tablet.example.ts.net.", TailscaleIPs: ["100.64.0.5"], ShareeNode: true },
    },
  });
  const gate = new DeviceGate(["phone", "tablet"], false, st);
  assert.deepEqual(await gate.check("127.0.0.1", "100.64.0.2"), { ok: false, ip: "100.64.0.2" }, "a host name of its own choosing");
  assert.deepEqual(await gate.check("127.0.0.1", "100.64.0.3"), { ok: false, ip: "100.64.0.3" }, "shared in from another tailnet");
  assert.deepEqual(await gate.check("127.0.0.1", "100.64.0.4"), { ok: false, ip: "100.64.0.4" }, "the same label in another tailnet");
  assert.deepEqual(await gate.check("127.0.0.1", "100.64.0.5"), { ok: false, ip: "100.64.0.5" }, "a sharee machine");
  assert.equal((await gate.check("127.0.0.1", undefined, "127.0.0.1:8737")).ok, false);
});

test("a tailnet machine named local is never let in, even when allowedDevices names it; this machine's own requests are local", async () => {
  const st = async () => ({
    Self: { HostName: "laptop", DNSName: "laptop.example.ts.net.", TailscaleIPs: ["100.64.0.1"] },
    Peer: { a: { HostName: "phone", DNSName: "phone.example.ts.net.", TailscaleIPs: ["100.64.0.2"] }, b: { HostName: "x", DNSName: "local.example.ts.net.", TailscaleIPs: ["100.64.0.9"] } },
  });
  for (const names of [["phone", "local"], ["phone", "Local"]]) {
    const gate = new DeviceGate(names, true, st);
    assert.deepEqual(await gate.check("127.0.0.1", "100.64.0.9"), { ok: false, ip: "100.64.0.9" }, names.join());
    assert.deepEqual(await gate.check("127.0.0.1", "100.64.0.2"), { ok: true, device: "phone" });
    assert.deepEqual(await gate.check("::1", undefined, "[::1]:8737"), { ok: true, device: LOCAL_DEVICE });
  }
  assert.deepEqual([namesLocal(["phone", "LOCAL"]), namesLocal(["phone", "locally"]), namesLocal(undefined)], [true, false, false]);
});

test("a device is allowed by the config as the gate lets it in: this machine by allowLocal, others by name in any case", () => {
  const config = { allowedDevices: ["Phone"], allowLocal: true };
  assert.deepEqual(["phone", "PHONE", "tablet", LOCAL_DEVICE].map((d) => deviceAllowed(config, d)), [true, true, false, true]);
  assert.equal(deviceAllowed({ allowedDevices: ["phone", "local"], allowLocal: false }, LOCAL_DEVICE), false);
});
