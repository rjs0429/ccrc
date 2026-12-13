import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Store, StoredLease } from "./store.ts";

const TOUCH_SAVE_MS = 60_000;

function digest(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

export const tokenHash = (token: string): string => digest(token).toString("hex");

// The one remote access grant for the whole system. Emits "revoked" with a reason. Each save reads the file first, so
// what commands (`ccrc passwd`, `ccrc logout`) wrote to it since stays.
export class Leases extends EventEmitter {
  private store: Store;
  private idleMs: number;
  // The lease last seen in the store. Commands such as `ccrc logout` remove it from the file, and any reload may take
  // that in first: the first read to find it gone revokes it, once.
  private held?: string;

  constructor(store: Store, idleMinutes: number) {
    super();
    this.store = store;
    this.idleMs = idleMinutes * 60_000;
    this.held = store.state.lease?.tokenHash;
  }

  private stored(): StoredLease | undefined {
    const lease = this.store.state.lease;
    if (this.held !== undefined && lease?.tokenHash !== this.held) {
      this.held = lease?.tokenHash;
      this.emit("revoked", "logout");
    }
    return lease;
  }

  setIdleMinutes(idleMinutes: number): void {
    this.idleMs = idleMinutes * 60_000;
  }

  get idleMinutes(): number {
    return this.idleMs / 60_000;
  }

  current(now = Date.now()): StoredLease | undefined {
    const lease = this.stored();
    if (lease && now - lease.lastSeen > this.idleMs) {
      this.revoke("idle");
      return undefined;
    }
    return lease;
  }

  issue(device: string, now = Date.now()): string {
    this.store.reload();
    if (this.stored()) this.revoke("taken_over");
    const token = randomBytes(32).toString("base64url");
    this.store.state.lease = { tokenHash: digest(token).toString("hex"), device, createdAt: now, lastSeen: now };
    this.held = this.store.state.lease.tokenHash;
    this.store.save();
    return token;
  }

  // touch false: the request checks the login without counting as activity, as a page's own liveness check.
  validate(token: string | undefined, now = Date.now(), touch = true): boolean {
    const lease = this.current(now);
    if (!lease || !token) return false;
    const expected = Buffer.from(lease.tokenHash, "hex");
    if (!timingSafeEqual(digest(token), expected)) return false;
    return touch && now - lease.lastSeen > TOUCH_SAVE_MS ? this.change((l) => (l.lastSeen = now)) : true;
  }

  // A passkey of `device`, by its id when given, confirmed the current login.
  verified(device: string, now = Date.now(), passkey?: string): void {
    this.change((lease) => {
      lease.verifiedAt = now;
      lease.verifiedBy = device;
      if (passkey) lease.verifiedWith = passkey;
      else delete lease.verifiedWith;
      lease.lastSeen = now;
    });
  }

  // Saves a change to the lease; false when the lease went from the file.
  private change(edit: (lease: StoredLease) => void): boolean {
    this.store.reload();
    const lease = this.stored();
    if (!lease) return false;
    edit(lease);
    this.store.save();
    return true;
  }

  revoke(reason: string): void {
    this.store.reload();
    if (!this.stored()) return;
    delete this.store.state.lease;
    this.held = undefined;
    this.store.save();
    this.emit("revoked", reason);
  }

  // Ends the login, and so its open windows, once its device may no longer come in; whether it did.
  endUnless(allowed: (device: string) => boolean): boolean {
    const lease = this.current();
    if (!lease || allowed(lease.device)) return false;
    this.revoke("not_allowed");
    return true;
  }
}
