import fs from "node:fs";
import path from "node:path";

// The calls whose file a session read or wrote once Claude Code reported no error for them.
const TOOLS: Record<string, string> = { Read: "file_path", Write: "file_path", Edit: "file_path", MultiEdit: "file_path", NotebookEdit: "notebook_path" };
const WRITES = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const PATHS_KEEP = 2000;
const WRITES_KEEP = 500;
const WAITING_KEEP = 500;
const SESSIONS_KEEP = 20;
const CHUNK_BYTES = 4 * 1024 * 1024;
const PATH_MAX = 4096;

type Obj = Record<string, unknown>;
const record = (v: unknown): Obj | undefined => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined);

interface Read {
  file: string;
  ino: number;
  offset: number;
  rest: Buffer;
  waiting: Map<string, string>;
  writing: Set<string>;
  // Latest last.
  paths: Map<string, true>;
  // When each file was last written, by the transcript's time of the call's result.
  writes: Map<string, number>;
  // Reads of one transcript go one after another.
  turn: Promise<void>;
}

// What a session's Claude Code read or wrote, by its transcript, read on from where it stopped as the transcript grows.
// The latest PATHS_KEEP absolute paths, latest last.
export class TouchedFiles {
  private reads = new Map<string, Read>();

  async of(transcript: string | undefined): Promise<string[]> {
    if (!transcript) return [];
    let st: fs.Stats;
    try {
      st = await fs.promises.stat(transcript);
    } catch {
      this.reads.delete(transcript);
      return [];
    }
    let r = this.reads.get(transcript);
    if (!r || r.ino !== st.ino || st.size < r.offset)
      r = { file: transcript, ino: st.ino, offset: 0, rest: Buffer.alloc(0), waiting: new Map(), writing: new Set(), paths: new Map(), writes: new Map(), turn: Promise.resolve() };
    this.reads.delete(transcript);
    this.reads.set(transcript, r);
    for (const old of [...this.reads.keys()].slice(0, -SESSIONS_KEEP)) this.reads.delete(old);
    const read = r;
    read.turn = read.turn.then(() => (st.size > read.offset ? this.readOn(read, st.size) : undefined)).catch(() => {});
    await read.turn;
    return [...read.paths.keys()];
  }

  // When the session's Claude Code last wrote the file at `p`, as far as its transcript tells.
  async wroteAt(transcript: string | undefined, p: string): Promise<number | undefined> {
    await this.of(transcript);
    return transcript ? this.reads.get(transcript)?.writes.get(path.normalize(p)) : undefined;
  }

  private async readOn(r: Read, size: number): Promise<void> {
    const fh = await fs.promises.open(r.file, "r");
    try {
      const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, size - r.offset));
      while (r.offset < size) {
        const { bytesRead } = await fh.read(chunk, 0, Math.min(chunk.length, size - r.offset), r.offset);
        if (!bytesRead) break;
        r.offset += bytesRead;
        const buf = r.rest.length ? Buffer.concat([r.rest, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
        const end = buf.lastIndexOf(10) + 1;
        for (const line of buf.subarray(0, end).toString("utf8").split("\n")) this.line(r, line);
        r.rest = Buffer.from(buf.subarray(end));
      }
    } finally {
      await fh.close();
    }
  }

  private line(r: Read, line: string): void {
    if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) return;
    let row: Obj | undefined;
    try {
      row = record(JSON.parse(line));
    } catch {
      return;
    }
    const content = record(row?.message)?.content;
    if (!Array.isArray(content)) return;
    for (const b of content.map(record)) {
      if (b?.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string" && Object.hasOwn(TOOLS, b.name)) {
        const p = record(b.input)?.[TOOLS[b.name]];
        if (typeof p !== "string" || !path.isAbsolute(p) || p.length > PATH_MAX || p.includes("\0")) continue;
        r.waiting.set(b.id, path.normalize(p));
        if (WRITES.has(b.name)) r.writing.add(b.id);
        for (const old of [...r.waiting.keys()].slice(0, -WAITING_KEEP)) {
          r.waiting.delete(old);
          r.writing.delete(old);
        }
      } else if (b?.type === "tool_result" && typeof b.tool_use_id === "string") {
        const p = r.waiting.get(b.tool_use_id);
        if (p === undefined) continue;
        const wrote = r.writing.delete(b.tool_use_id);
        r.waiting.delete(b.tool_use_id);
        if (b.is_error === true) continue;
        r.paths.delete(p);
        r.paths.set(p, true);
        if (r.paths.size > PATHS_KEEP) r.paths.delete(r.paths.keys().next().value!);
        if (!wrote) continue;
        const at = typeof row?.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
        r.writes.delete(p);
        r.writes.set(p, Number.isFinite(at) ? at : Date.now());
        if (r.writes.size > WRITES_KEEP) r.writes.delete(r.writes.keys().next().value!);
      }
    }
  }
}

export const touchedFiles = new TouchedFiles();
