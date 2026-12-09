import type { ReactNode } from "react";

export interface StripKey {
  // The key's name in the strip's data attribute.
  id: string;
  label: ReactNode;
  aria?: string;
  // A modifier held for the next key only, or until tapped again.
  held?: "once" | "lock";
  // Whether a key that turns something on or off is on; undefined for a key that only presses.
  pressed?: boolean;
  // A word beside an icon rather than a key's sign.
  wide?: boolean;
  run: () => void;
}

// Keys a phone's keyboard lacks, in a row above it that slides sideways. A tap keeps the keyboard where it is. name
// names the data attributes: data-<name>-keys on the row, data-<name>-key on each key.
export function KeyStrip({ name, keys }: { name: string; keys: StripKey[] }) {
  return (
    <div
      className="pb-safe flex shrink-0 touch-pan-x items-center gap-1 overflow-x-auto overscroll-x-contain bg-bg pt-1 pr-2 pl-5 [scrollbar-width:none]"
      {...{ [`data-${name}-keys`]: true }}
    >
      {keys.map((k, i) => (
        <button
          key={i}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={k.run}
          aria-label={k.aria}
          aria-pressed={k.pressed}
          className={`flex h-9.5 shrink-0 items-center rounded-lg text-[13px] ${k.wide ? "gap-1 px-2.5" : "min-w-10 justify-center px-2 font-mono"} ${k.held === "lock" || (k.wide && k.pressed) ? "bg-accent text-white" : k.held === "once" ? "bg-accent-soft text-accent" : "bg-surface-2"}`}
          {...{ [`data-${name}-key`]: k.id }}
          data-held={k.held}
        >
          {k.label}
        </button>
      ))}
    </div>
  );
}
