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

// How long a command's change has to stay in the file, well past the time a broker save takes from its read to its
// write, and how many times the change is made again.
const KEPT_MS = 500;
const KEPT_TRIES = 10;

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
  // state as it was, and the next save writes it again. Whether it was read.
  reload(): boolean {
    const r = readOwnJson(this.file, stateShape, false);
    if (r.value) this.state = stateOf(r.value);
    return r.value !== undefined;
  }

  save(): void {
    writeFileAtomic(this.file, JSON.stringify(this.state, null, 2) + "\n");
  }

  // For a command that has just saved a change. A save of the running broker that read the file before that puts back
  // what it read, so this returns once the file has kept the change for KEPT_MS, and throws when it never does. redo
  // makes the change where it is gone; whether it was.
  async keep(redo: (state: StoredState) => boolean): Promise<void> {
    for (let left = KEPT_TRIES; ; left--) {
      await new Promise((r) => setTimeout(r, KEPT_MS));
      if (this.reload() && !redo(this.state)) return;
      if (!left) throw Error(`${this.file} is written over each time, so the change does not hold; stop the broker (systemctl --user stop ccrc), run the command again, then start it`);
      this.save();
    }
  }
}
