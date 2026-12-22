// The cards of the requests that wait take no answer for HOLD_MS after a card comes or goes, moves on the screen by
// anything but the user's own scroll or edit of it, or the page shows again: a tap answers only a card that stood in
// sight where it landed.
export const HOLD_MS = 700;
// A card that moved less than this stood still.
const MOVE_PX = 1;

// Each card's top and bottom on the screen, by request id.
export type Edges = ReadonlyMap<string, readonly [top: number, bottom: number]>;

export class AnswerHold {
  private until = 0;
  private edges: Edges = new Map();

  // Notes where the cards stand now; own: the user's scroll moved them, all by one shift; editing: the card the user is
  // changing, whose bottom may move with what they typed or opened while its top stands. Any other move counts once an
  // edge is MOVE_PX from where it was last counted, so a slow drift adds up. Returns whether a hold starts or extends.
  see(edges: Edges, now: number, own = false, editing?: string): boolean {
    const was = this.edges;
    let changed = edges.size !== was.size;
    let shift: number | undefined;
    const next = new Map<string, readonly [number, number]>();
    for (const [id, at] of edges) {
      const before = was.get(id);
      if (!before) {
        changed = true;
        next.set(id, at);
        continue;
      }
      const by = (shift ??= own ? at[0] - before[0] : 0);
      const from = [before[0] + by, before[1] + by] as const;
      const [top, bottom] = at.map((x, i) => Math.abs(x - from[i]) >= MOVE_PX);
      const edited = id === editing && !top;
      if ((top || bottom) && !edited) changed = true;
      next.set(id, edited ? [from[0], at[1]] : top || bottom ? at : from);
    }
    this.edges = next;
    if (changed) this.until = now + HOLD_MS;
    return changed;
  }

  // The page shows again: the cards that wait, if any, hold as if they had just come, as the user sees them only now.
  // Returns whether that starts or extends a hold.
  again(now: number): boolean {
    if (this.edges.size === 0) return false;
    this.until = Math.max(this.until, now + HOLD_MS);
    return true;
  }

  held(now: number): boolean {
    return now < this.until;
  }

  get ends(): number {
    return this.until;
  }
}
