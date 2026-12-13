import { paths, readOwnJson, writeFileAtomic, type Damaged } from "./config.ts";

export interface StoredUser {
  id: string;
  passwordHash: string;
  changedAt: string;
}

// verifiedAt: when a passkey last confirmed the login (passkeys.ts).
export interface StoredLease {
  tokenHash: string;
  device: string;
  createdAt: number;
  lastSeen: number;
  verifiedAt?: number;
  // The device whose passkey confirmed the login last, and the id of that passkey.
  verifiedBy?: string;
  verifiedWith?: string;
}

export interface StoredState {
  user?: StoredUser;
  lockout: { failures: number; lockedUntil: number };
  lease?: StoredLease;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const has = (o: unknown, keys: string[], type: "string" | "number") => isObject(o) && keys.every((k) => typeof o[k] === type);

// An object, with a login that can be checked when it has one.
function stateShape(v: unknown): v is Record<string, unknown> {
  return isObject(v) && (v.user === undefined || has(v.user, ["id", "passwordHash"], "string"));
}

// A lease or lockout of another shape is dropped: the phone logs in again, the failures count from none.
function stateOf(v: Record<string, unknown> | undefined): StoredState {
  const { user, lease, lockout, ...rest } = v ?? {};
  return {
    ...rest,
    ...(user !== undefined ? { user: user as StoredUser } : {}),
    lockout: has(lockout, ["failures", "lockedUntil"], "number") ? (lockout as StoredState["lockout"]) : { failures: 0, lockedUntil: 0 },
    ...(has(lease, ["tokenHash", "device"], "string") && has(lease, ["lastSeen"], "number") ? { lease: lease as StoredLease } : {}),
  };
}

export class Store {
  state: StoredState;
  // Set when the file could not be read as the store was made. Without the file no login is set, so no phone can log
  // in until `ccrc passwd` sets one on this machine.
  readonly damaged?: Damaged;
  private file: string;

  // setAside: a damaged file (readOwnJson) is moved aside and the store starts without it, as the broker and
  // `ccrc passwd` do; without it the file stays for a command that only reports it.
  constructor(file = paths.credentialsFile, setAside = true) {
    this.file = file;
    const r = readOwnJson(file, stateShape, setAside);
    this.state = stateOf(r.value);
    this.damaged = r.damaged;
  }

  // Credentials may change from the `ccrc passwd` command while the server runs. A file that cannot be read leaves the
  // state as it was, and the next save writes it again.
  reload(): void {
    const r = readOwnJson(this.file, stateShape, false);
    if (r.value) this.state = stateOf(r.value);
  }

  save(): void {
    writeFileAtomic(this.file, JSON.stringify(this.state, null, 2) + "\n");
  }
}
