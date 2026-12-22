// How long the input of a request that went away unanswered is kept: one of a VS Code session comes back under its id
// once the session joins a broker that started again.
export const GONE_MS = 60_000;

interface Kept {
  sessionId: string;
  requestId: string;
  parts: Map<string, unknown>;
  answered?: boolean;
  goneAt?: number;
}

// What is typed and picked in the cards of requests, by session, request and part of the card. It is in memory only, as
// an MCP server may ask for a secret, and only while its request waits.
export class CardInputs {
  private kept = new Map<string, Kept>();

  get size(): number {
    return this.kept.size;
  }

  get(sessionId: string, requestId: string, part: string): unknown {
    return this.kept.get(`${sessionId}/${requestId}`)?.parts.get(part);
  }

  // value: undefined when the part holds nothing of the user's.
  set(sessionId: string, requestId: string, part: string, value: unknown): void {
    const key = `${sessionId}/${requestId}`;
    const k = this.kept.get(key) ?? { sessionId, requestId, parts: new Map<string, unknown>() };
    k.answered = false;
    if (value === undefined) k.parts.delete(part);
    else k.parts.set(part, value);
    if (k.parts.size) this.kept.set(key, k);
    else this.kept.delete(key);
  }

  // An answer to the request went out: its input goes with it, and stays if it still waits.
  answered(sessionId: string, requestId: string): void {
    const k = this.kept.get(`${sessionId}/${requestId}`);
    if (k) k.answered = true;
  }

  // Drops the input of requests that no longer wait (waits: undefined when that is not known), and returns how long
  // until one that went away unanswered is due.
  sweep(waits: (sessionId: string, requestId: string) => boolean | undefined, now: number): number | undefined {
    let next: number | undefined;
    for (const [key, k] of this.kept) {
      const w = waits(k.sessionId, k.requestId);
      if (w) k.goneAt = undefined;
      if (w !== false) continue;
      k.goneAt ??= now;
      const left = k.goneAt + GONE_MS - now;
      if (k.answered || left <= 0) this.kept.delete(key);
      else next = Math.min(next ?? left, left);
    }
    return next;
  }
}

// The answer to one question. Of a question that takes one answer, the typed text is it while no option is picked.
export interface Choice {
  picked: string[];
  text: string;
}

export const NO_CHOICE: Choice = { picked: [], text: "" };

export function pickOption(c: Choice, label: string, multi: boolean): Choice {
  const on = c.picked.includes(label);
  return { ...c, picked: on ? c.picked.filter((l) => l !== label) : multi ? [...c.picked, label] : [label] };
}

// The user types an answer of their own, or taps the one they typed.
export function typeAnswer(c: Choice, text: string, multi: boolean): Choice {
  return { picked: !multi && text.trim() ? [] : c.picked, text };
}

export const typedCounts = (c: Choice, multi: boolean): boolean => Boolean(c.text.trim()) && (multi || !c.picked.length);

export function answerOf(c: Choice, multi: boolean): string {
  return [...c.picked, ...(typedCounts(c, multi) ? [c.text.trim()] : [])].join(", ");
}
