import os from "node:os";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { DEFAULT_STEP_UP_MINUTES } from "../passkeys.ts";
import { folderState } from "../sessions/folder-state.ts";
import { HostUnavailable, type HostAnswer } from "../term/client.ts";
import { TERM_ID, TERM_SESSION, type TermError } from "../term/protocol.ts";
import { termNameOk, termSize, type TermRefusal, type TermService } from "../term/service.ts";
import type { RouteDeps } from "./types.ts";

const CWD_MAX = 4096;

const STATUS: Record<TermError, number> = { not_found: 404, too_many: 409, invalid: 400, bad_cwd: 400, ended: 409, running: 409, spawn_failed: 500, not_attached: 409 };
const REFUSED: Record<Exclude<TermRefusal, "step_up">, [number, string]> = { off: [403, "terminal_off"], device: [403, "terminal_device"], window: [409, "not_window"] };

type Route = { Body: { w?: unknown; cwd?: unknown; cols?: unknown; rows?: unknown; name?: unknown; session?: unknown } | undefined; Params: { id: string } };
type Req = FastifyRequest<Route>;

// The terminals. Every change names the page in `w` and is taken only from the window in use on a device terminals are
// on for. From a remote device, opening a terminal, starting its shell again and getting ready to connect to /ws/term
// ask for a recent passkey (403 step_up_required with minutes, as stepUpRequired answers); closing and renaming do not.
// A shell starts in a folder only once the broker found it answering: the host looks at the folder on its one thread,
// which a mount that does not answer would hold with every terminal (503 folder_slow).
export async function registerTerminals(app: FastifyInstance, d: RouteDeps & { terminals: TermService }): Promise<void> {
  const t = d.terminals;
  const auth = { preHandler: d.requireAuth };
  const slow = async (cwd: string | undefined, reply: FastifyReply): Promise<boolean> => {
    if (cwd === undefined || (await folderState(cwd)) !== "slow") return false;
    reply.code(503).send({ error: "folder_slow" });
    return true;
  };
  const refused = (req: Req, reply: FastifyReply, op: string, stepUp: boolean): boolean => {
    const why = t.refusal(req.device, req.body?.w, stepUp, op);
    if (why === "step_up") reply.code(403).send({ error: "step_up_required", minutes: d.passkeys?.stepUpMinutes ?? DEFAULT_STEP_UP_MINUTES });
    else if (why) reply.code(REFUSED[why][0]).send({ error: REFUSED[why][1] });
    return why !== undefined;
  };
  const answer = async (reply: FastifyReply, asked: () => Promise<HostAnswer>) => {
    try {
      const a = await asked();
      if (a.error) return reply.code(STATUS[a.error] ?? 400).send({ error: a.error });
      return { ok: true, ...(a.terminal ? { terminal: a.terminal } : {}) };
    } catch (e) {
      if (e instanceof HostUnavailable) return reply.code(503).send({ error: "host_unavailable" });
      throw e;
    }
  };
  const termId = (req: Req, reply: FastifyReply): string | undefined => {
    if (TERM_ID.test(req.params.id)) return req.params.id;
    reply.code(404).send({ error: "not_found" });
  };

  app.get("/api/terminals", auth, async (req) => t.view(req.device));

  app.post<Route>("/api/terminals/ready", auth, async (req, reply) => (refused(req, reply, "connect", true) ? reply : { ok: true }));

  app.post<Route>("/api/terminals", auth, async (req, reply) => {
    if (refused(req, reply, "create", true)) return reply;
    const b = req.body ?? {};
    const size = termSize(b);
    const cwd = b.cwd ?? os.homedir();
    if (!size || typeof cwd !== "string" || !cwd.startsWith("/") || cwd.length > CWD_MAX || cwd.includes("\0")) return reply.code(400).send({ error: "invalid" });
    if (b.name !== undefined && !termNameOk(b.name)) return reply.code(400).send({ error: "invalid" });
    if (b.session !== undefined && (typeof b.session !== "string" || !TERM_SESSION.test(b.session))) return reply.code(400).send({ error: "invalid" });
    const name = typeof b.name === "string" && b.name ? { name: b.name } : {};
    const session = typeof b.session === "string" ? { session: b.session.toLowerCase() } : {};
    if (await slow(cwd, reply)) return reply;
    return answer(reply, () => t.ask({ t: "create", cwd, ...size, ...name, ...session, device: req.device }, true));
  });

  app.post<Route>("/api/terminals/:id/close", auth, async (req, reply) => {
    if (refused(req, reply, "close", false)) return reply;
    const id = termId(req, reply);
    return id ? answer(reply, () => t.ask({ t: "kill", id, device: req.device }, false)) : reply;
  });

  app.post<Route>("/api/terminals/:id/rename", auth, async (req, reply) => {
    if (refused(req, reply, "rename", false)) return reply;
    const id = termId(req, reply);
    if (!id) return reply;
    const name = req.body?.name;
    if (!termNameOk(name)) return reply.code(400).send({ error: "invalid" });
    return answer(reply, () => t.ask({ t: "rename", id, name }, false));
  });

  app.post<Route>("/api/terminals/:id/restart", auth, async (req, reply) => {
    if (refused(req, reply, "restart", true)) return reply;
    const id = termId(req, reply);
    if (!id) return reply;
    const size = termSize(req.body ?? {});
    if (!size) return reply.code(400).send({ error: "invalid" });
    if (await slow(t.cwdOf(id), reply)) return reply;
    return answer(reply, () => t.ask({ t: "restart", id, ...size, device: req.device }, false));
  });

  // Hangs up every terminal and ends the host; the next terminal opened starts the ccrc installed now.
  app.post<Route>("/api/terminals/quit", auth, async (req, reply) => {
    if (refused(req, reply, "quit", false)) return reply;
    await t.client.quit("user");
    return { ok: true };
  });
}
