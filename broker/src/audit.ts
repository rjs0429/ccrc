import fs from "node:fs";
import path from "node:path";
import { ensureDir, paths } from "./config.ts";

export type AuditEvent =
  | "login"
  | "login_failed"
  | "logout"
  | "lease_revoked"
  | "password_changed"
  | "window_taken"
  | "device_denied"
  | "send"
  | "new_session"
  | "answer"
  | "interrupt"
  | "set_mode"
  | "set_model"
  | "set_effort"
  | "set_ultracode"
  | "set_fast"
  | "set_thinking"
  | "start_settings"
  | "release"
  | "attach"
  | "handoff"
  | "continue"
  | "upload"
  | "upload_removed"
  | "reattach"
  | "file_read"
  | "file_save"
  | "file_create"
  | "file_rename"
  | "file_delete"
  | "file_restore"
  | "agent_transcript"
  | "call"
  | "archive"
  | "worktree_remove"
  | "folder_index"
  | "folder_denied"
  | "claude_settings"
  | "push_subscribe"
  | "push_unsubscribe"
  | "doctor"
  | "fork"
  | "rewind_conversation"
  | "git_changes"
  | "git_diff"
  | "agent_changes"
  | "side_question"
  | "export"
  | "config"
  | "passkey_registered"
  | "passkey_verified"
  | "passkey_failed"
  | "passkey_removed"
  | "passkey_restored"
  | "passkey_reset"
  | "file_root_added"
  | "file_root_removed"
  | "file_root_refused"
  | "terminal_open"
  | "terminal_attach"
  | "terminal_close"
  | "terminal_denied";

const ROTATE_BYTES = 5 * 1024 * 1024;

// The file the log moves to once it grows past ROTATE_BYTES, replacing the one moved before.
export const rotatedAudit = (file: string) => `${file}.1`;

// Records who did what; message text and tool input are not recorded. The size is read from the file each time, as
// commands such as ccrc passkey write to the same log.
export class Audit {
  readonly file: string;
  private rotateBytes: number;
  // A session of which only its start, its end and what it took out are recorded, with no more than who and which
  // (a temporary session).
  bare?: (sessionId: string) => boolean;

  constructor(file = paths.auditFile, rotateBytes = ROTATE_BYTES) {
    this.file = file;
    this.rotateBytes = rotateBytes;
    ensureDir(path.dirname(file));
  }

  log(event: AuditEvent, detail: Record<string, unknown> = {}): void {
    if (typeof detail.sessionId === "string" && this.bare?.(detail.sessionId)) {
      if (event !== "new_session" && !(event === "call" && String(detail.op).startsWith("temp_"))) return;
      detail = Object.fromEntries(Object.entries(detail).filter(([k]) => ["device", "sessionId", "temp", "op"].includes(k)));
    }
    const line = JSON.stringify({ ts: new Date().toISOString(), event, ...detail }) + "\n";
    if (fileSize(this.file) + Buffer.byteLength(line) > this.rotateBytes) {
      try {
        fs.renameSync(this.file, rotatedAudit(this.file));
      } catch {}
    }
    try {
      fs.appendFileSync(this.file, line, { mode: 0o600 });
    } catch {}
  }
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}
