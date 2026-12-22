import type { ClaudeSettingsView } from "../../broker/src/admin-protocol.ts";
import type { SearchResponse, Thread } from "../../broker/src/search-protocol.ts";
import type { HistoryArea, HistoryEntry, HistoryView, PasskeyMark } from "../../broker/src/settings-history.ts";
import type { BrokerSessionsInfo, ModelOption, PermissionModeName, SessionSummary, TempAvailability, UploadInfo } from "../../broker/src/protocol.ts";
import { noteAnswered } from "./offline.ts";

// passkey "due": the login holds until a passkey confirms it, and nothing else answers before that; passkeyLeftMs: how
// long until a passkey has to confirm it again. leaseIdleMinutes and loginSetAt, while logged in: how long the login
// lasts without activity, and when its password was set. The phone's copy of recent conversations goes by them.
export interface Me {
  configured: boolean;
  loggedIn: boolean;
  device: string;
  passkey?: "due";
  passkeyLeftMs?: number;
  leaseIdleMinutes?: number;
  loginSetAt?: string;
}

export interface PasskeyView {
  id: string;
  device: string;
  createdAt: number;
  lastUsedAt?: number;
  backedUp?: boolean;
  here: boolean;
  mine: boolean;
}

export interface PasskeyList {
  passkeys: PasskeyView[];
  hours: number;
  local: boolean;
  verifiedAt?: number;
}

type WebAuthnOptions = { options: Record<string, unknown> };

// A fileRoots entry as config.json holds it, the folder it names, and why the broker leaves it out when it does
// (byLink: for the folder a link in its path leads to); missing: used, but no folder is there; slow: its mount does not
// answer.
export interface FileRootView {
  entry: string;
  path?: string;
  unused?: string;
  byLink?: true;
  missing?: true;
  slow?: true;
}

export type { HistoryArea, HistoryEntry, HistoryView, PasskeyMark };

// The changes of the areas asked for, newest first; for Claude Code's settings also how many backups lie beside the
// file and when the first was made.
export interface HistoryList {
  entries: HistoryView[];
  backups?: number;
  firstBackup?: number;
}

// kept: keys that differ from the backup but stay, as its value may not be written back.
export interface FirstBackupPlan {
  at: number;
  hash: string;
  changes: { key: string; before?: unknown; after?: unknown }[];
  kept?: string[];
}

// suggested: recent session folders not listed that the broker would add.
export interface FileRootList {
  roots: FileRootView[];
  suggested?: string[];
  stepUpMinutes?: number;
  local: boolean;
}

export interface Options {
  models: ModelOption[];
  modes: PermissionModeName[];
  folders: string[];
  // Missing from a broker older than the setting, which always started them.
  brokerSessions?: BrokerSessionsInfo;
  // Whether sessions VS Code archived count as archived in the list, and whether a turn VS Code left goes on in the
  // broker; missing from a broker without the setting.
  vscodeArchive?: boolean;
  continueAfterVscode?: boolean;
  // Folders every session's file viewer opens, set on the laptop; missing from a broker without the setting.
  fileRoots?: string[];
  // The Claude Code extension's chat settings the phone follows; missing from an older broker.
  vscodeChat?: { contextUsageThreshold?: number; pinPrompt?: boolean };
  // Whether temporary sessions start here; missing from a broker without them.
  temp?: TempAvailability;
}

export class ApiError extends Error {
  status: number;
  body: Record<string, unknown>;

  // The broker turns a device it does not let in away before any of its routes, with no error code.
  constructor(status: number, body: Record<string, unknown>) {
    super(typeof body.error === "string" ? body.error : status === 403 ? "not_allowed" : `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

// A login a passkey has to confirm first answers 401 "passkey_required": the page asks for the passkey (onPasskeyDue)
// and the caller gets PASSKEY_DUE in place of 401, so it does not take the login for lost.
export const PASSKEY_DUE = 428;
let passkeyDue: (() => void) | undefined;

export function onPasskeyDue(fn: () => void): void {
  passkeyDue = fn;
}

function failure(status: number, body: Record<string, unknown>): ApiError {
  if (status !== 401 || body.error !== "passkey_required") return new ApiError(status, body);
  passkeyDue?.();
  return new ApiError(PASSKEY_DUE, body);
}

// A request the broker has not answered in this long fails as "no answer", as a network that dropped it says nothing.
const REQUEST_MS = 15_000;

export async function request<T>(method: string, url: string, body?: unknown, signal?: AbortSignal, ms = REQUEST_MS): Promise<T> {
  const at = Date.now();
  const ctl = new AbortController();
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    ctl.abort();
  }, ms);
  const pass = () => ctl.abort(signal?.reason);
  if (signal?.aborted) pass();
  else signal?.addEventListener("abort", pass, { once: true });
  try {
    const res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (late) throw Error("no answer");
    if (!res.ok) throw failure(res.status, data);
    noteAnswered(at);
    return data as T;
  } catch (e) {
    throw late ? Error("no answer") : e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", pass);
  }
}

// Sends a file as the raw body; XMLHttpRequest because fetch cannot report upload progress. Once the browser says the
// body has gone, the signal leaves the upload to its answer, which names the file for the caller to delete. Before that
// (some browsers say so only with the answer) it stops the upload and deletes it by the key sent with it.
function upload(file: Blob, name: string, onProgress: (fraction: number) => void, signal?: AbortSignal): Promise<UploadInfo> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let sent = false;
    const key = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    xhr.open("POST", "/api/upload");
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(name));
    xhr.setRequestHeader("x-upload-key", key);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.upload.onload = () => (sent = true);
    xhr.onload = () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(xhr.responseText) as Record<string, unknown>;
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) {
        noteAnswered(at);
        resolve(body as unknown as UploadInfo);
      } else reject(failure(xhr.status, body));
    };
    xhr.onerror = () => reject(new ApiError(0, { error: "network" }));
    xhr.onabort = () => reject(new DOMException("aborted", "AbortError"));
    signal?.addEventListener(
      "abort",
      () => {
        if (sent || xhr.readyState === XMLHttpRequest.DONE) return;
        xhr.abort();
        request("DELETE", `/api/upload/key/${key}`).catch(() => {});
      },
      { once: true },
    );
    const at = Date.now();
    xhr.send(file);
  });
}

export const api = {
  me: (signal?: AbortSignal) => request<Me>("GET", "/api/me", undefined, signal),
  login: (id: string, password: string, takeover: boolean) => request<{ ok: true; passkey?: "due" }>("POST", "/api/login", { id, password, takeover }),
  logout: () => request<{ ok: true }>("POST", "/api/logout", {}),
  changePassword: (current: string, next: string) => request<{ ok: true }>("POST", "/api/password", { current, next }),
  sessions: () => request<SessionSummary[]>("GET", "/api/sessions"),
  options: () => request<Options>("GET", "/api/options"),
  search: (q: string) => request<SearchResponse>("POST", "/api/search", { q }),
  thread: (sessionId: string, itemId: string) => request<Thread>("POST", "/api/thread", { sessionId, itemId }),
  setVscodeArchive: (on: boolean) => request<{ vscodeArchive: boolean; entry?: HistoryEntry }>("POST", "/api/options/vscode-archive", { on }),
  setContinueAfterVscode: (on: boolean) => request<{ continueAfterVscode: boolean; entry?: HistoryEntry }>("POST", "/api/options/continue-after-vscode", { on }),
  upload,
  forgetUpload: (id: string) => request<unknown>("DELETE", `/api/upload/${encodeURIComponent(id)}`),
  passkeys: () => request<PasskeyList>("GET", "/api/passkeys"),
  passkeyRegisterOptions: (password: string) => request<WebAuthnOptions>("POST", "/api/passkeys/register/options", { password }),
  passkeyRegister: (credential: unknown) => request<{ passkey: PasskeyView; entry?: HistoryEntry }>("POST", "/api/passkeys/register", { credential }),
  passkeyVerifyOptions: () => request<{ options?: Record<string, unknown>; enroll?: true }>("POST", "/api/passkeys/verify/options", {}),
  passkeyVerify: (credential: unknown) => request<{ ok: true }>("POST", "/api/passkeys/verify", { credential }),
  passkeyRemove: (id: string, password: string) => request<{ ok: true; entry?: HistoryEntry }>("POST", "/api/passkeys/remove", { id, password }),
  stepUpOptions: () => request<{ fresh?: true; options?: Record<string, unknown>; enroll?: true }>("POST", "/api/passkeys/step-up/options", {}),
  stepUp: (credential: unknown) => request<{ ok: true }>("POST", "/api/passkeys/step-up", { credential }),
  fileRoots: () => request<FileRootList>("GET", "/api/file-roots"),
  changeFileRoots: (change: { add: string } | { remove: string }) => request<FileRootList & { entries?: HistoryEntry[] }>("POST", "/api/file-roots", change),
  history: (areas: HistoryArea[]) => request<HistoryList>("GET", `/api/settings-history?areas=${areas.join(",")}`),
  undoChange: (id: string) => request<{ entries: HistoryEntry[]; view?: ClaudeSettingsView }>("POST", "/api/settings-history/undo", { id }),
  firstBackup: () => request<FirstBackupPlan>("GET", "/api/settings-history/first"),
  restoreFirst: (hash: string) => request<{ entries: HistoryEntry[]; view: ClaudeSettingsView }>("POST", "/api/settings-history/first", { hash }),
};
