import type { DialogInfo, PeerHoldCause } from "./protocol.ts";

// The dialogs Claude Code asks a host to draw (request_user_dialog), as VS Code draws them. The usage credits consent
// is a billing choice for the account, so it is shown remotely but answered only where the session runs.
export const REFUSAL = "refusal_fallback_prompt";
export const AUTO_FALLBACK = "auto_mode_server_fallback";
export const CREDITS = "fable_overage_consent_prompt";

// The answers a remote user may give to each dialog it may answer, besides closing it ("cancel"), which Claude Code
// takes as the dialog's default.
export const DIALOG_CHOICES: Readonly<Record<string, readonly string[]>> = {
  [REFUSAL]: ["retry_fallback", "edit_prompt"],
  [AUTO_FALLBACK]: ["continue", "interrupt"],
};

// The kinds a session the broker runs declares it renders: Claude Code then asks before ending the turn on a refusal.
// Auto mode's billing notice stays undeclared, so Claude Code goes on in auto mode as it does with no one to ask;
// declared, a notice nobody answers before Claude Code's dialog deadline would stop the turn.
export const BROKER_DIALOGS = [REFUSAL];

export type DialogResult = { behavior: "completed"; result: string } | { behavior: "cancelled" };

const TEXT_MAX = 2000;
const NAME_MAX = 200;
const PARAGRAPHS_MAX = 10;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const text = (v: unknown, max = NAME_MAX): string | undefined => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : undefined);

export function answerable(kind: string): boolean {
  return Object.hasOwn(DIALOG_CHOICES, kind);
}

// What Claude Code is answered for a choice made on the phone; undefined for a choice the dialog does not offer.
export function dialogResult(kind: string, choice: unknown): DialogResult | undefined {
  if (!answerable(kind)) return undefined;
  if (choice === "cancel") return { behavior: "cancelled" };
  return typeof choice === "string" && DIALOG_CHOICES[kind].includes(choice) ? { behavior: "completed", result: choice } : undefined;
}

// A remote answer to a dialog, rebuilt from its known parts: closed, or completed with one of the dialog's choices.
export function dialogAnswer(kind: string, response: unknown): DialogResult | undefined {
  const r = obj(response);
  if (r.behavior === "cancelled" && Object.keys(r).length === 1) return dialogResult(kind, "cancel");
  if (r.behavior !== "completed" || Object.keys(r).length !== 2 || r.result === "cancel") return undefined;
  return dialogResult(kind, r.result);
}

// Help links open only on Claude's own sites, as VS Code allows.
function helpUrl(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > TEXT_MAX) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && ["claude.com", "anthropic.com"].some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`)) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

// The dialog's payload reduced to what the phone shows; undefined when the payload lacks what the dialog needs, which
// VS Code closes unanswered.
export function dialogInfo(kind: string, payload: unknown): DialogInfo | undefined {
  const p = obj(payload);
  if (kind === REFUSAL) {
    const model = text(p.originalModel);
    const fallback = text(p.fallbackModel);
    const category = text(p.apiRefusalCategory, 64);
    return model && fallback ? { kind, model, fallback, ...(category ? { category } : {}) } : undefined;
  }
  if (kind === AUTO_FALLBACK) {
    const title = text(p.title, TEXT_MAX);
    const paragraphs = (Array.isArray(p.paragraphs) ? p.paragraphs : []).map((x) => text(x, TEXT_MAX)).filter((x) => x !== undefined).slice(0, PARAGRAPHS_MAX);
    const help = helpUrl(p.helpUrl);
    const gateway = text(p.gatewayHost);
    return { kind, ...(title ? { title } : {}), paragraphs, ...(help ? { helpUrl: help } : {}), ...(gateway ? { gateway } : {}) };
  }
  if (kind === CREDITS) {
    if (typeof p.overagesEnabled !== "boolean") return undefined;
    const model = text(p.modelName, 60);
    const balance = typeof p.balanceCents === "number" && Number.isFinite(p.balanceCents) ? p.balanceCents : undefined;
    const currency = text(p.currency, 8);
    return { kind, enabled: p.overagesEnabled, ...(model ? { model } : {}), ...(balance !== undefined ? { balanceCents: balance } : {}), ...(currency ? { currency } : {}) };
  }
  return undefined;
}

// A message from another session that Claude Code holds outside the conversation (system/peer_message_hold). A person
// answers it with the control request decide_held_peer_message; it is not a request_user_dialog.
export const PEER_HOLD = "peer_message_hold";
export const PEER_CHOICES = ["deliver", "deliver_always", "drop"] as const;
const HOLD_ID = /^[A-Za-z0-9-]{1,64}$/;
const PEER_CAUSES = new Set<string>(["explicit-setting", "managed-setting", "repo-setting", "invalid-setting", "bypass-default", "mode-mismatch", "no-mode-asserted"]);
const PREVIEW_MAX = 4000;

export interface PeerHold {
  holdId: string;
  info: Extract<DialogInfo, { kind: "peer_message_hold" }>;
  // What "always deliver" names, as the frame offered it: the sender's narrowest scope and this session's kind.
  scope?: "mine" | "anyone";
  madeIn?: "prompting" | "bypass";
}

// A held frame as the phone shows it; undefined for any other state, a frame without a hold id, and a hold that lasts
// only until the session's permission mode is known.
export function peerHold(frame: unknown): PeerHold | undefined {
  const f = obj(frame);
  if (f.state !== "held" || typeof f.hold_id !== "string" || !HOLD_ID.test(f.hold_id) || f.cause === "mode-unknown") return undefined;
  const cause = typeof f.cause === "string" && PEER_CAUSES.has(f.cause) ? (f.cause as PeerHoldCause) : undefined;
  const canDeliver = f.can_deliver === true;
  const madeIn = f.session_class === "prompting" || f.session_class === "bypass" ? f.session_class : undefined;
  const scope = canDeliver && madeIn && (f.always_scope === "mine" || f.always_scope === "anyone") ? f.always_scope : undefined;
  const fromName = typeof f.from_name === "string" ? f.from_name.trim().slice(0, NAME_MAX) : "";
  const p = obj(f.preview);
  const preview = typeof p.text === "string" ? { text: p.text.slice(0, PREVIEW_MAX), whole: p.is_whole === true && p.text.length <= PREVIEW_MAX } : undefined;
  return {
    holdId: f.hold_id,
    ...(scope ? { scope, madeIn } : {}),
    info: {
      kind: PEER_HOLD,
      from: typeof f.from === "string" ? f.from.trim().slice(0, NAME_MAX) : "",
      ...(fromName ? { fromName } : {}),
      ...(cause ? { cause } : {}),
      canDeliver,
      ...(scope ? { always: scope } : {}),
      ...(madeIn === "bypass" ? { bypass: true } : {}),
      ...(preview ? { preview } : {}),
    },
  };
}

// The decide_held_peer_message request for a choice made on the phone; undefined for a choice the hold does not offer.
export function peerDecision(hold: PeerHold, choice: unknown): Record<string, unknown> | undefined {
  const base = { subtype: "decide_held_peer_message", hold_id: hold.holdId };
  if (choice === "drop") return { ...base, decision: "drop" };
  if (!hold.info.canDeliver) return undefined;
  if (choice === "deliver") return { ...base, decision: "deliver" };
  if (choice === "deliver_always" && hold.scope && hold.madeIn) return { ...base, decision: "deliver", always: { scope: hold.scope, made_in: hold.madeIn } };
  return undefined;
}
