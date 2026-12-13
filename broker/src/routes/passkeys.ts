import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { checkCredentials } from "../auth.ts";
import { LOCAL_DEVICE } from "../devices.ts";
import { DEFAULT_STEP_UP_MINUTES, PasskeyError, type Passkeys, type StoredPasskey } from "../passkeys.ts";
import type { StoredLease } from "../store.ts";
import { WebAuthnError, passkeyOrigin } from "../webauthn.ts";
import type { RouteDeps } from "./types.ts";

// What the phone lists of a passkey; here: made for the host the page is on; mine: registered from the asking device.
export interface PasskeyView {
  id: string;
  device: string;
  createdAt: number;
  lastUsedAt?: number;
  backedUp?: boolean;
  here: boolean;
  mine: boolean;
}

export type PasskeyDeps = RouteDeps & {
  passkeys: Passkeys;
  // Lets in a login that a passkey has yet to confirm.
  requireLogin: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
};

const ID_MAX = 2048;

const host = (req: FastifyRequest): string => String([req.headers["x-forwarded-host"]].flat()[0] || req.headers.host || "").replace(/:\d+$/, "");

function view(p: StoredPasskey, rpId: string, device: string): PasskeyView {
  return {
    id: p.id,
    device: p.device,
    createdAt: p.createdAt,
    ...(p.lastUsedAt ? { lastUsedAt: p.lastUsedAt } : {}),
    ...(p.backedUp ? { backedUp: true } : {}),
    here: p.rpId === rpId,
    mine: p.device === device,
  };
}

// Refuses a request from a device that has to confirm the login with a passkey again first (Passkeys.stepUpDue), with
// 403 "step_up_required"; the page then confirms through /api/passkeys/step-up and asks again. Without passkeys set up
// in the server every remote device is refused.
export function stepUpRequired(d: Pick<RouteDeps, "passkeys" | "leases">, req: FastifyRequest, reply: FastifyReply): boolean {
  const due = d.passkeys ? d.passkeys.stepUpDue(d.leases.current(), req.device) : req.device !== LOCAL_DEVICE;
  if (due) stepUpReply(d, reply);
  return due;
}

export function stepUpReply(d: Pick<RouteDeps, "passkeys">, reply: FastifyReply): FastifyReply {
  return reply.code(403).send({ error: "step_up_required", minutes: d.passkeys?.stepUpMinutes ?? DEFAULT_STEP_UP_MINUTES });
}

// Registering and removing a passkey asks for the password again, so a phone left logged in cannot change them.
export async function registerPasskeys(app: FastifyInstance, d: PasskeyDeps): Promise<void> {
  const auth = { preHandler: d.requireAuth };
  const login = { preHandler: d.requireLogin };
  const lease = (): StoredLease | undefined => d.leases.current();
  const due = (req: FastifyRequest): boolean => d.passkeys.due(lease(), req.device);

  // A device's first passkey confirms the login (each device enrolls once, with the password); a device that has one
  // confirms with it, also after registering another. A login still to be confirmed registers one only from a device
  // with none of its own.
  const enrolling = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!due(req) || !d.passkeys.hasOwn(req.device)) return true;
    reply.code(401).send({ error: "passkey_required" });
    return false;
  };

  const fail = (req: FastifyRequest, reply: FastifyReply, e: unknown, what: string) => {
    if (!(e instanceof PasskeyError) && !(e instanceof WebAuthnError)) throw e;
    d.audit.log("passkey_failed", { device: req.device, step: what, reason: e.message });
    return reply.code(e instanceof WebAuthnError ? 400 : 409).send({ error: e instanceof WebAuthnError ? "passkey_invalid" : e.message, reason: e.message });
  };

  const password = async (req: FastifyRequest<{ Body: { password?: unknown } }>, reply: FastifyReply): Promise<boolean> => {
    const user = d.store.state.user;
    const given = req.body?.password;
    if (!user || typeof given !== "string" || given.length > 1024) {
      reply.code(400).send({ error: "invalid" });
      return false;
    }
    const check = await checkCredentials(d.store, user.id, given);
    if (check.ok) return true;
    d.audit.log("login_failed", { device: req.device, reason: check.reason, for: "passkey" });
    reply.code(check.reason === "locked" ? 429 : 403).send({ error: check.reason === "locked" ? "locked" : "wrong_password", retryAfterSec: check.retryAfterSec });
    return false;
  };

  const where = (req: FastifyRequest, reply: FastifyReply) => {
    if (req.device === LOCAL_DEVICE) {
      reply.code(400).send({ error: "local" });
      return undefined;
    }
    const w = passkeyOrigin(req.headers.origin);
    if (!w) reply.code(400).send({ error: "insecure_origin" });
    return w;
  };

  app.get("/api/passkeys", auth, async (req) => {
    const here = host(req);
    const l = lease();
    return {
      passkeys: d.passkeys.list().map((p) => view(p, here, req.device)),
      hours: d.passkeys.hours,
      local: req.device === LOCAL_DEVICE,
      ...(l?.verifiedAt ? { verifiedAt: l.verifiedAt } : {}),
    };
  });

  app.post<{ Body: { password?: unknown } }>("/api/passkeys/register/options", login, async (req, reply) => {
    if (!enrolling(req, reply)) return reply;
    const w = where(req, reply);
    if (!w || !(await password(req, reply))) return reply;
    try {
      return { options: d.passkeys.registerOptions(lease()!, w, d.store.state.user?.id ?? "ccrc") };
    } catch (e) {
      return fail(req, reply, e, "register");
    }
  });

  app.post<{ Body: { credential?: unknown } }>("/api/passkeys/register", login, async (req, reply) => {
    if (!enrolling(req, reply)) return reply;
    const l = lease()!;
    const first = !d.passkeys.hasOwn(req.device);
    try {
      const p = d.passkeys.register(l, req.body?.credential, req.device);
      if (first) d.leases.verified(req.device, Date.now(), p.id);
      d.audit.log("passkey_registered", { device: req.device, passkey: p.id.slice(0, 12), backedUp: Boolean(p.backedUp) });
      const entry = d.changes.passkeyAdded(req.device, p);
      return { passkey: view(p, p.rpId, req.device), ...(entry ? { entry } : {}) };
    } catch (e) {
      return fail(req, reply, e, "register");
    }
  });

  // enroll: this device has no passkey of its own and may register one instead; options are left out when no passkey
  // is made for this host.
  app.post("/api/passkeys/verify/options", login, async (req, reply) => {
    if (!due(req)) return reply.code(409).send({ error: "not_due" });
    const w = passkeyOrigin(req.headers.origin);
    if (!w) return reply.code(400).send({ error: "insecure_origin" });
    const enroll = !d.passkeys.hasOwn(req.device);
    try {
      return { options: d.passkeys.verifyOptions(lease()!, w), ...(enroll ? { enroll } : {}) };
    } catch (e) {
      if (enroll && e instanceof PasskeyError && e.message === "none_here") return { enroll };
      return fail(req, reply, e, "verify");
    }
  });

  app.post<{ Body: { credential?: unknown } }>("/api/passkeys/verify", login, async (req, reply) => {
    try {
      const p = d.passkeys.verify(lease()!, req.body?.credential);
      d.leases.verified(req.device, Date.now(), p.id);
      d.audit.log("passkey_verified", { device: req.device, passkey: p.id.slice(0, 12) });
      return { ok: true };
    } catch (e) {
      return fail(req, reply, e, "verify");
    }
  });

  // The confirmation stepUpRequired asks for, of a login already confirmed: fresh when none is needed now; enroll and
  // options as for the login's.
  app.post("/api/passkeys/step-up/options", auth, async (req, reply) => {
    if (!d.passkeys.stepUpDue(lease(), req.device)) return { fresh: true };
    const w = passkeyOrigin(req.headers.origin);
    if (!w) return reply.code(400).send({ error: "insecure_origin" });
    const enroll = !d.passkeys.hasOwn(req.device);
    try {
      return { options: d.passkeys.verifyOptions(lease()!, w, Date.now(), "step_up"), ...(enroll ? { enroll } : {}) };
    } catch (e) {
      if (enroll && e instanceof PasskeyError && e.message === "none_here") return { enroll };
      return fail(req, reply, e, "step_up");
    }
  });

  app.post<{ Body: { credential?: unknown } }>("/api/passkeys/step-up", auth, async (req, reply) => {
    try {
      const p = d.passkeys.verify(lease()!, req.body?.credential, Date.now(), "step_up");
      d.leases.verified(req.device, Date.now(), p.id);
      d.audit.log("passkey_verified", { device: req.device, passkey: p.id.slice(0, 12), step: "step_up" });
      return { ok: true };
    } catch (e) {
      return fail(req, reply, e, "step_up");
    }
  });

  app.post<{ Body: { id?: unknown; password?: unknown } }>("/api/passkeys/remove", auth, async (req, reply) => {
    const id = req.body?.id;
    if (typeof id !== "string" || !id || id.length > ID_MAX) return reply.code(400).send({ error: "invalid" });
    if (!(await password(req, reply))) return reply;
    const gone = d.passkeys.remove(id);
    if (!gone) return reply.code(404).send({ error: "not_found" });
    d.audit.log("passkey_removed", { device: req.device, passkey: id.slice(0, 12), left: d.passkeys.list().length });
    const entry = d.changes.passkeyRemoved(req.device, gone);
    return { ok: true, ...(entry ? { entry } : {}) };
  });
}
