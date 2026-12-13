import type { FastifyInstance } from "fastify";
import { MAX_UPLOAD_BYTES, UPLOAD_KEY, UploadError } from "../uploads.ts";
import type { RouteDeps } from "./types.ts";

// The file name travels URI-encoded in a header next to the raw body.
function fileName(v: unknown): string | undefined {
  if (typeof v !== "string" || !v || v.length > 1024) return undefined;
  try {
    return decodeURIComponent(v);
  } catch {
    return undefined;
  }
}

export async function registerUploads(app: FastifyInstance, d: RouteDeps): Promise<void> {
  // Every content type arrives here as raw bytes; the login is checked before the body is read. An upload whose window
  // left before the answer goes at once, as that window never learns its id to take it out of a message, and so does one
  // whose key (x-upload-key) its window deleted while it was saved.
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
    scope.post("/api/upload", { onRequest: d.requireAuth, bodyLimit: MAX_UPLOAD_BYTES }, async (req, reply) => {
      const name = fileName(req.headers["x-file-name"]);
      const mime = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      const key = req.headers["x-upload-key"];
      if (name === undefined || !Buffer.isBuffer(req.body)) return reply.code(400).send({ error: "invalid" });
      try {
        const info = await d.uploads.save(req.body, name, mime);
        if (req.socket.destroyed || (typeof key === "string" && UPLOAD_KEY.test(key) && !d.uploads.claim(key, info.id))) {
          await d.uploads.forget(info.id);
          return reply.code(204).send();
        }
        d.audit.log("upload", { device: req.device, kind: info.kind, size: info.size });
        return info;
      } catch (e) {
        if (!(e instanceof UploadError)) throw e;
        if (e.cause) req.log.warn({ err: e.cause }, "upload not saved");
        return reply.code(e.status).send({ error: e.message });
      }
    });
  });

  // The answer is the same whether the upload was there or not, by its id or by its window's key.
  app.delete<{ Params: { id: string } }>("/api/upload/:id", { onRequest: d.requireAuth }, async (req, reply) => {
    try {
      const removed = await d.uploads.forget(req.params.id);
      if (removed) d.audit.log("upload_removed", { device: req.device, kind: removed.kind, size: removed.size });
      return reply.code(204).send();
    } catch (e) {
      if (e instanceof UploadError) return reply.code(e.status).send({ error: e.message });
      throw e;
    }
  });
  app.delete<{ Params: { key: string } }>("/api/upload/key/:key", { onRequest: d.requireAuth }, async (req, reply) => {
    try {
      const removed = await d.uploads.forgetKey(req.params.key);
      if (removed) d.audit.log("upload_removed", { device: req.device, kind: removed.kind, size: removed.size });
      return reply.code(204).send();
    } catch (e) {
      if (e instanceof UploadError) return reply.code(e.status).send({ error: e.message });
      throw e;
    }
  });
}
