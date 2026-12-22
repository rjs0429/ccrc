import { hash, verify } from "@node-rs/argon2";
import { timingSafeEqual } from "node:crypto";
import type { Store } from "./store.ts";

// OWASP minimum for Argon2id (the library default algorithm).
const HASH_OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 };
const FREE_FAILURES = 5;
const BASE_LOCK_MS = 5 * 60_000;
const MAX_LOCK_MS = 60 * 60_000;
// Password checks run one at a time, as each holds one of the threads file reads share; a try that finds this many
// ahead of it is refused without a check.
const LINE_MAX = 8;

export const ID_PATTERN = /^[A-Za-z0-9._-]{3,32}$/;
export const MIN_PASSWORD_LENGTH = 10;

let dummyHash: Promise<string> | undefined;

export function hashPassword(password: string): Promise<string> {
  return hash(password, HASH_OPTIONS);
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export type LoginCheck = { ok: true } | { ok: false; reason: "not_configured" | "invalid" | "locked"; retryAfterSec?: number };

const lockedFor = (until: number, now: number): LoginCheck => ({ ok: false, reason: "locked", retryAfterSec: Math.ceil((until - now) / 1000) });

// How long this many failures in a row lock logins.
const lockMs = (failures: number): number => (failures < FREE_FAILURES ? 0 : Math.min(BASE_LOCK_MS * 2 ** (failures - FREE_FAILURES), MAX_LOCK_MS));

// The checks of one store's logins: the last one in line, and how many are in it, the one running included.
const lines = new WeakMap<Store, { last: Promise<unknown>; size: number }>();

// Verifies ID and password with lockout. Each try counts as a failure before its check, so tries sent at once each
// count; the right password clears the failures but those of tries still in line. A wrong ID still costs one check.
export async function checkCredentials(store: Store, id: string, password: string, now = Date.now()): Promise<LoginCheck> {
  store.reload();
  const { user, lockout } = store.state;
  if (!user) return { ok: false, reason: "not_configured" };
  if (lockout.lockedUntil > now) return lockedFor(lockout.lockedUntil, now);
  store.state.lockout = { failures: lockout.failures + 1, lockedUntil: lockout.lockedUntil };
  store.save();

  let line = lines.get(store);
  if (!line) lines.set(store, (line = { last: Promise.resolve(), size: 0 }));
  if (line.size >= LINE_MAX) return lockedFor(now + Math.max(lockMs(store.state.lockout.failures), 1000), now);
  const held = line;
  held.size++;
  const run = held.last.then(async (): Promise<LoginCheck> => {
    store.reload();
    const at = store.state.lockout;
    const known = store.state.user;
    if (at.lockedUntil > now) return lockedFor(at.lockedUntil, now);
    if (!known) return { ok: false, reason: "not_configured" };
    const idMatches = sameText(id, known.id);
    dummyHash ??= hashPassword("ccrc-dummy-password");
    const passwordMatches = await verify(idMatches ? known.passwordHash : await dummyHash, password);
    store.reload();
    // The password may have been changed during the check.
    if (idMatches && passwordMatches && store.state.user?.passwordHash === known.passwordHash) {
      store.state.lockout = { failures: held.size - 1, lockedUntil: 0 };
      store.save();
      return { ok: true };
    }
    const failures = store.state.lockout.failures;
    const lockedUntil = failures >= FREE_FAILURES ? now + lockMs(failures) : 0;
    store.state.lockout = { failures, lockedUntil };
    store.save();
    return lockedUntil ? lockedFor(lockedUntil, now) : { ok: false, reason: "invalid" };
  });
  held.last = run.catch(() => undefined);
  try {
    return await run;
  } finally {
    held.size--;
  }
}

// Reads the credentials file again after it changed while the broker runs (`ccrc passwd`, `ccrc logout`): whether the
// password was set since the last look. The last look is kept here, since other readers reload the store too; a lease
// gone from the file is for Leases to tell.
export function credentialsWatch(store: Store): () => { passwordSet: boolean } {
  let setAt = store.state.user?.changedAt;
  return () => {
    store.reload();
    const at = store.state.user?.changedAt;
    const passwordSet = at !== setAt;
    setAt = at;
    return { passwordSet };
  };
}

export class LoginGone extends Error {}

// Reads the file once the password is hashed and saves in the same step. endLogin, as for `ccrc passwd`: the remote
// login ends with it, and the file has to keep both (Store.keep); whether there was one. tokenHash: that of the login
// the change comes from, as the phone's; once it is no longer in the file, nothing is saved and this throws LoginGone.
export async function setCredentials(store: Store, id: string, password: string, endLogin = false, tokenHash?: string): Promise<boolean> {
  if (!ID_PATTERN.test(id)) throw Error("ID must be 3-32 characters: letters, digits, . _ -");
  if (password.length < MIN_PASSWORD_LENGTH) throw Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  const passwordHash = await hashPassword(password);
  store.reload();
  if (tokenHash !== undefined && store.state.lease?.tokenHash !== tokenHash) throw new LoginGone("the login ended");
  store.state.user = { id, passwordHash, changedAt: new Date().toISOString() };
  store.state.lockout = { failures: 0, lockedUntil: 0 };
  const ended = endLogin && store.state.lease !== undefined;
  if (endLogin) delete store.state.lease;
  store.save();
  if (endLogin) {
    const { user } = store.state;
    await store.keep((s) => {
      if (s.user?.passwordHash === passwordHash && !s.lease) return false;
      s.user = user;
      s.lockout = { failures: 0, lockedUntil: 0 };
      delete s.lease;
      return true;
    });
  }
  return ended;
}
