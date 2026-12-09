import type { ChatMessage, GroupRoom, Soul } from '../types/soul';

export const MAX_AUTONOMOUS_TURNS_PER_SOUL = 3;

/**
 * Extracts Soul IDs explicitly referenced via `@SoulName` (longest name match first)
 * without false positives inside email addresses.
 */
export function extractMentionedSoulIds(text: string, souls: Soul[]): string[] {
  if (!text || souls.length === 0) return [];
  const lower = text.toLowerCase();
  const sorted = [...souls].sort((a, b) => b.name.length - a.name.length);
  const found: string[] = [];

  for (const soul of sorted) {
    const cleanName = soul.name.trim().toLowerCase();
    if (!cleanName) continue;
    const escaped = cleanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(^|[^\\w@])@${escaped}(?=$|[\\s.,!?;:)'"\\]])`, 'i');
    if (regex.test(lower)) {
      if (!found.includes(soul.id)) found.push(soul.id);
    }
  }

  return found;
}

/**
 * Counts how many messages `soulId` has sent since the user's most recent message
 * in the room. Enforces the strict 3-message autonomous cap per Soul.
 */
export function countAutonomousTurnsSinceUser(
  messages: ChatMessage[],
  soulId: string
): number {
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role === 'user') break;
    if (msg.role === 'soul' && msg.speakerSoulId === soulId) {
      count += 1;
    }
  }
  return count;
}

/**
 * Returns true if the Soul is strictly below the 3-message consecutive autonomous
 * turn cap since the user's last interaction.
 */
export function canSoulSpeakAutonomously(
  messages: ChatMessage[],
  soulId: string,
  maxTurns = MAX_AUTONOMOUS_TURNS_PER_SOUL
): boolean {
  return countAutonomousTurnsSinceUser(messages, soulId) < maxTurns;
}

/**
 * Filters candidate Souls in a group down to those eligible to reply autonomously
 * right now (within the group roster and under the 3-message cap).
 */
export function getEligibleAutonomousSouls(
  room: GroupRoom,
  allSouls: Soul[],
  maxTurns = MAX_AUTONOMOUS_TURNS_PER_SOUL
): Soul[] {
  const members = allSouls.filter((s) => room.soulIds.includes(s.id));
  return members.filter((s) => canSoulSpeakAutonomously(room.messages, s.id, maxTurns));
}

/**
 * Resolves the priority ordered list of Souls targeted directly by a user message:
 * 1) Explicit @mentions (in appearance order)
 * 2) Quoted/replied-to Soul if replyToId points to a Soul message
 * 3) Focus Soul if room.focusSoulId is set
 */
export function resolveDirectTargetSouls(params: {
  text: string;
  replyToId?: string;
  room: GroupRoom;
  members: Soul[];
}): Soul[] {
  const { text, replyToId, room, members } = params;
  const byId = new Map(members.map((s) => [s.id, s]));
  const targets: Soul[] = [];

  for (const id of extractMentionedSoulIds(text, members)) {
    const s = byId.get(id);
    if (s && !targets.some((t) => t.id === s.id)) {
      targets.push(s);
    }
  }

  if (replyToId) {
    const quoted = room.messages.find((m) => m.id === replyToId);
    if (quoted?.role === 'soul' && quoted.speakerSoulId) {
      const s = byId.get(quoted.speakerSoulId);
      if (s && !targets.some((t) => t.id === s.id)) {
        targets.push(s);
      }
    }
  }

  if (targets.length === 0 && room.focusSoulId) {
    const focused = byId.get(room.focusSoulId);
    if (focused) targets.push(focused);
  }

  return targets;
}

/**
 * Picks the next round-robin speaker among eligible group members.
 */
export function pickNextRoundRobinSoul(
  messages: ChatMessage[],
  eligibleMembers: Soul[]
): Soul | null {
  if (eligibleMembers.length === 0) return null;
  const lastSoulMsg = [...messages]
    .reverse()
    .find((m) => m.role === 'soul' && m.speakerSoulId);
  if (!lastSoulMsg?.speakerSoulId) return eligibleMembers[0];
  const idx = eligibleMembers.findIndex((s) => s.id === lastSoulMsg.speakerSoulId);
  if (idx < 0) return eligibleMembers[0];
  return eligibleMembers[(idx + 1) % eligibleMembers.length];
}
