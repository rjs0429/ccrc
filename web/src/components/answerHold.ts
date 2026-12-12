// The cards of the requests that wait take no answer for HOLD_MS after a card comes or goes, moves on the screen by
// anything but the user's own scroll, or the page shows again: a tap answers only a card that stood in sight where it
// landed.
export const HOLD_MS = 700;
// A card that moved less than this stood still.
const MOVE_PX = 1;

// Each card's top on the screen, by request id.
export type Tops = ReadonlyMap<string, number>;

export class AnswerHold {
  private until = 0;
  private tops: Tops = new Map();

  // Notes where the cards stand now; own: the user's scroll moved them. Returns whether that starts or extends a hold.
  see(tops: Tops, now: number, own = false): boolean {
    const was = this.tops;
    this.tops = tops;
    const changed =
      tops.size !== was.size ||
      [...tops].some(([id, top]) => {
        const before = was.get(id);
        return before === undefined || (!own && Math.abs(top - before) >= MOVE_PX);
      });
    if (changed) this.until = now + HOLD_MS;
    return changed;
  }

  // The page shows again: the cards that wait, if any, hold as if they had just come, as the user sees them only now.
  // Returns whether that starts or extends a hold.
  again(now: number): boolean {
    if (this.tops.size === 0) return false;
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
