// Reactions as Telegram has them: one per person per message, changed by picking another and
// taken back by picking it again (or by a second double tap).
//
// NIP-25 has no "un-react"; taking one back is a NIP-09 deletion (kind 5) of the reaction event,
// signed by the same key. The relay does not act on deletions, so every client applies them
// itself: a deletion removes the reactions it names ONLY when its author is the reaction's
// author, and one that arrives before the reaction it names still wins.
//
// `byTarget` is what the list renders (message id → emoji → who). It is replaced copy-on-write
// for the one message that moved, never mutated in place: a row re-renders only when its own map
// changes identity (see MessageRow in Chat.tsx).

export const KIND_DELETION = 5;

export interface ReactionEvent {
  id: string;
  pubkey: string;
  content: string;
  tags: string[][];
}

export interface ReactionStore {
  /** message id → emoji → pubkeys. */
  byTarget: Map<string, Map<string, Set<string>>>;
  /** reaction event id → what it was. */
  events: Map<string, { target: string; emoji: string; pubkey: string }>;
  /** `target \n emoji \n pubkey` → the reaction event ids behind it (an old client can send two). */
  ids: Map<string, string[]>;
  /** deleted event id → who deleted it. */
  deleted: Map<string, string>;
}

export function newReactionStore(): ReactionStore {
  return { byTarget: new Map(), events: new Map(), ids: new Map(), deleted: new Map() };
}

const key = (target: string, emoji: string, pubkey: string) => `${target}\n${emoji}\n${pubkey}`;

/** Drop `pubkey` from `emoji` on `target`, copy-on-write. */
function dropLocal(s: ReactionStore, target: string, emoji: string, pubkey: string): boolean {
  const forTarget = s.byTarget.get(target);
  if (!forTarget?.get(emoji)?.has(pubkey)) return false;
  const next = new Map(forTarget);
  const who = new Set(forTarget.get(emoji));
  who.delete(pubkey);
  if (who.size) next.set(emoji, who);
  else next.delete(emoji);
  if (next.size) s.byTarget.set(target, next);
  else s.byTarget.delete(target);
  return true;
}

/** A kind-7 event. Returns true when what the list shows changed. */
export function addReaction(s: ReactionStore, ev: ReactionEvent): boolean {
  const target = ev.tags.find((tg) => tg[0] === "e")?.[1];
  if (!target) return false;
  if (s.deleted.get(ev.id) === ev.pubkey) return false;
  if (!s.events.has(ev.id)) {
    s.events.set(ev.id, { target, emoji: ev.content, pubkey: ev.pubkey });
    const k = key(target, ev.content, ev.pubkey);
    s.ids.set(k, [...(s.ids.get(k) ?? []), ev.id]);
  }
  const forTarget = s.byTarget.get(target);
  if (forTarget?.get(ev.content)?.has(ev.pubkey)) return false;
  const next = new Map(forTarget ?? []);
  next.set(ev.content, new Set([...(forTarget?.get(ev.content) ?? []), ev.pubkey]));
  s.byTarget.set(target, next);
  return true;
}

/** A kind-5 event. Returns true when what the list shows changed. */
export function applyDeletion(s: ReactionStore, ev: ReactionEvent): boolean {
  let changed = false;
  for (const tg of ev.tags) {
    if (tg[0] !== "e" || !tg[1]) continue;
    const id = tg[1];
    s.deleted.set(id, ev.pubkey);
    const info = s.events.get(id);
    // Only the author of a reaction can take it back.
    if (!info || info.pubkey !== ev.pubkey) continue;
    const k = key(info.target, info.emoji, info.pubkey);
    const left = (s.ids.get(k) ?? []).filter((x) => x !== id);
    if (left.length) {
      s.ids.set(k, left);
      continue;
    }
    s.ids.delete(k);
    if (dropLocal(s, info.target, info.emoji, info.pubkey)) changed = true;
  }
  return changed;
}

/** The emojis `me` has on `target`. */
export function mineOn(s: ReactionStore, target: string, me: string): string[] {
  const forTarget = s.byTarget.get(target);
  if (!forTarget || !me) return [];
  return [...forTarget.entries()].filter(([, who]) => who.has(me)).map(([emoji]) => emoji);
}

/** What picking `emoji` does, given what I already have on the message: picking the one I
 *  have takes it back; picking another replaces mine. */
export function planReact(mine: string[], emoji: string): { remove: string[]; add: string | null } {
  if (mine.includes(emoji)) return { remove: [emoji], add: null };
  return { remove: mine, add: emoji };
}

/** Take my reaction back locally, at once. Returns the event ids a deletion must name. */
export function retract(s: ReactionStore, target: string, emoji: string, me: string): string[] {
  const k = key(target, emoji, me);
  const ids = s.ids.get(k) ?? [];
  s.ids.delete(k);
  for (const id of ids) s.deleted.set(id, me);
  dropLocal(s, target, emoji, me);
  return ids;
}

/** NIP-09 deletion tags for my reaction events, kept in the room so the room's reaction
 *  subscription carries them. */
export function deletionTags(ids: string[], room: string): string[][] {
  return [...ids.map((id) => ["e", id]), ["k", "7"], ["t", room]];
}
