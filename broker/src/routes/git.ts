import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { claudeSettingsFile } from "../claude-settings.ts";
import { LOGGED_PATH_MAX, additionalDirectoriesOf } from "../sessions/file-read.ts";
import { folderState } from "../sessions/folder-state.ts";
import { GitSlow, SHA, gitCommit, gitCommitFile, gitLog, gitState } from "../sessions/git-graph.ts";
import { gitRepos, repoDir } from "../sessions/git-repos.ts";
import type { RouteDeps } from "./types.ts";

const ID = /^[\w-]{1,128}$/;
const INDEX = /^\d{1,4}$/;
const NUMBER = /^\d{1,7}$/;
const REPO_MAX = 4096;

type Params = { id: string; sha?: string; n?: string };
type Query = { repo?: unknown };
// dir: the repository's folder, the session's own or one under it (sub) that the look of the session's folder lists.
type Place = { cwd: string; dir: string; sub: boolean; roots: string[] };
type Where = Place | { status: number; error: string };

// The Git graph of a session: read only, of the repository its folder belongs to or one found under that folder, and
// never of one a request names otherwise. A temporary session's git is the sandbox's, which the broker cannot see.
export async function registerGit(app: FastifyInstance, d: RouteDeps): Promise<void> {
  const settings = () => d.claudeSettings?.file ?? claudeSettingsFile();
  const where = async (id: string, repo: unknown): Promise<Where> => {
    if (!ID.test(id)) return { status: 400, error: "invalid" };
    if (repo !== undefined && (typeof repo !== "string" || repo.length > REPO_MAX || repo.includes("\0"))) return { status: 400, error: "invalid" };
    if (d.manager.isTemp(id)) return { status: 409, error: "temp_session" };
    const cwd = await d.manager.sessionCwd(id).catch(() => undefined);
    if (!cwd) return { status: 404, error: "unknown_session" };
    const state = await folderState(cwd);
    if (state === "slow") return { status: 503, error: "folder_slow" };
    if (state === "missing") return { status: 404, error: "folder_missing" };
    const roots = [cwd, ...(await additionalDirectoriesOf(settings(), cwd))];
    if (!repo) return { cwd, dir: cwd, sub: false, roots };
    const dir = await repoDir(cwd, repo);
    return dir ? { cwd, dir, sub: true, roots } : { status: 404, error: "unknown_repo" };
  };
  const answer = async <T>(req: FastifyRequest<{ Params: Params; Querystring: Query }>, reply: FastifyReply, read: (w: Place) => Promise<T | undefined>) => {
    reply.header("Cache-Control", "no-store");
    const w = await where(req.params.id, req.query.repo);
    if ("error" in w) return reply.code(w.status).send({ error: w.error });
    try {
      const found = await read(w);
      return found === undefined ? reply.code(404).send({ error: "not_found" }) : found;
    } catch (e) {
      req.log.warn({ err: e }, "git read failed");
      return reply.code(500).send({ error: e instanceof GitSlow ? "git_slow" : "git_failed" });
    }
  };
  const auth = { preHandler: d.requireAuth };

  app.get<{ Params: Params; Querystring: Query & { fresh?: unknown } }>("/api/sessions/:id/git/repos", auth, async (req, reply) => {
    const { fresh } = req.query;
    if (fresh !== undefined && fresh !== "0" && fresh !== "1") return reply.code(400).send({ error: "invalid" });
    return answer(req, reply, ({ cwd }) => gitRepos(cwd, fresh === "1"));
  });

  app.get<{ Params: Params; Querystring: Query & { skip?: unknown; limit?: unknown; remote?: unknown } }>("/api/sessions/:id/git/log", auth, async (req, reply) => {
    const { skip, limit, remote } = req.query;
    const num = (v: unknown) => (typeof v === "string" && NUMBER.test(v) ? Number(v) : undefined);
    if ((skip !== undefined && num(skip) === undefined) || (limit !== undefined && !num(limit)) || (remote !== undefined && remote !== "0" && remote !== "1")) {
      return reply.code(400).send({ error: "invalid" });
    }
    return answer(req, reply, ({ dir, sub }) => gitLog(dir, { skip: num(skip), limit: num(limit), remote: remote === "1", exact: sub }));
  });

  app.get<{ Params: Params; Querystring: Query }>("/api/sessions/:id/git/state", auth, (req, reply) => answer(req, reply, ({ dir, sub }) => gitState(dir, sub)));

  app.get<{ Params: Params; Querystring: Query }>("/api/sessions/:id/git/commits/:sha", auth, async (req, reply) => {
    const sha = req.params.sha ?? "";
    if (!SHA.test(sha)) return reply.code(400).send({ error: "invalid" });
    return answer(req, reply, ({ dir, sub, roots }) => gitCommit(dir, sha, roots, sub));
  });

  // A file's lines are a read of the file as that commit had it, recorded as the file viewer's are.
  app.get<{ Params: Params; Querystring: Query }>("/api/sessions/:id/git/commits/:sha/files/:n", auth, async (req, reply) => {
    const { sha = "", n = "" } = req.params;
    if (!SHA.test(sha) || !INDEX.test(n)) return reply.code(400).send({ error: "invalid" });
    return answer(req, reply, async ({ dir, sub, roots }) => {
      const file = await gitCommitFile(dir, sha, Number(n), roots, sub);
      if (file) {
        const outcome = file.hidden ? "hidden" : file.large ? "large" : file.binary ? "binary" : "ok";
        const repo = sub ? { repo: String(req.query.repo).slice(0, LOGGED_PATH_MAX) } : {};
        d.audit.log("git_diff", { device: req.device, sessionId: req.params.id, ...repo, commit: sha.slice(0, 12), path: (file.newPath ?? file.path).slice(0, LOGGED_PATH_MAX), outcome });
      }
      return file;
    });
  });
}
