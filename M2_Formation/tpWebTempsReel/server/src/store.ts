import type { Participant, Poll, PollResults, RoomOverview, Vote } from "./types.js";

export const ROOMS = ["Salle A", "Salle B", "Salle C"] as const;

const participants = new Map<string, Participant>();
const socketIds = new Map<string, string>();
const sessionKeys = new Map<string, string>();
const lastRooms = new Map<string, string>();
const polls: Poll[] = [];
const votes: Vote[] = [];
const pollEndsAt = new Map<number, number>();

let nextPollId = 1;

export function isKnownRoom(room: string): boolean {
  return (ROOMS as readonly string[]).includes(room);
}

export function isPseudoTaken(pseudo: string): boolean {
  return participants.has(pseudo);
}

export function getSessionKey(pseudo: string): string | undefined {
  return sessionKeys.get(pseudo);
}

export function socketIdOf(pseudo: string): string | undefined {
  return socketIds.get(pseudo);
}

export function attachParticipant(pseudo: string, socketId: string, sessionKey: string): Participant {
  const participant: Participant = { pseudo, room: null };
  participants.set(pseudo, participant);
  socketIds.set(pseudo, socketId);
  sessionKeys.set(pseudo, sessionKey);
  return participant;
}

export function detachIfCurrent(pseudo: string, socketId: string): string | null {
  if (socketIds.get(pseudo) !== socketId) return null;
  const room = participants.get(pseudo)?.room ?? null;
  if (room) lastRooms.set(pseudo, room);
  participants.delete(pseudo);
  socketIds.delete(pseudo);
  return room;
}

export function rememberedRoom(pseudo: string): string | null {
  const room = lastRooms.get(pseudo);
  if (!room || !isKnownRoom(room)) return null;
  return room;
}

export function setRoom(pseudo: string, room: string): { previous: string | null } | null {
  const participant = participants.get(pseudo);
  if (!participant) return null;
  const previous = participant.room;
  participant.room = room;
  lastRooms.set(pseudo, room);
  return { previous };
}

export function getParticipant(pseudo: string): Participant | undefined {
  return participants.get(pseudo);
}

export function presentIn(room: string): string[] {
  const names: string[] = [];
  for (const participant of participants.values()) {
    if (participant.room === room) names.push(participant.pseudo);
  }
  names.sort((left, right) => left.localeCompare(right, "fr"));
  return names;
}

export function latestPoll(room: string): Poll | null {
  for (let index = polls.length - 1; index >= 0; index -= 1) {
    const poll = polls[index];
    if (poll && poll.room === room) return poll;
  }
  return null;
}

export function getEndsAt(pollId: number): number | null {
  return pollEndsAt.get(pollId) ?? null;
}

export function setEndsAt(pollId: number, endsAt: number | null): void {
  if (endsAt === null) pollEndsAt.delete(pollId);
  else pollEndsAt.set(pollId, endsAt);
}

export function resultsOf(poll: Poll): PollResults {
  const counts: Record<string, number> = {};
  for (const choice of poll.choices) counts[choice] = 0;
  let total = 0;
  for (const vote of votes) {
    if (vote.pollId !== poll.id) continue;
    if (!(vote.choice in counts)) continue;
    const current = counts[vote.choice] ?? 0;
    counts[vote.choice] = current + 1;
    total += 1;
  }
  return { pollId: poll.id, counts, total };
}

export function voteOf(pseudo: string, pollId: number): string | null {
  const found = votes.find((vote) => vote.pollId === pollId && vote.pseudo === pseudo);
  return found ? found.choice : null;
}

type OpenInput = {
  room: string;
  question: string;
  choices: string[];
  endsAt: number | null;
};

export function tryOpenPoll(input: OpenInput): { ok: true; poll: Poll } | { ok: false; reason: string } {
  if (!isKnownRoom(input.room)) return { ok: false, reason: "Salle inconnue" };
  const question = input.question.trim();
  if (!question) return { ok: false, reason: "La question est absente ou vide" };
  if (question.length > 200) return { ok: false, reason: "La question est trop longue" };

  const choices = input.choices.map((choice) => choice.trim());
  if (choices.length < 2 || choices.length > 4) {
    return { ok: false, reason: "Un sondage comporte entre 2 et 4 choix" };
  }
  if (choices.some((choice) => choice.length === 0)) {
    return { ok: false, reason: "Chaque choix doit être renseigné" };
  }
  if (choices.some((choice) => choice.length > 80)) {
    return { ok: false, reason: "Un choix est trop long" };
  }
  if (new Set(choices).size !== choices.length) {
    return { ok: false, reason: "Les choix doivent être distincts" };
  }
  if (polls.some((poll) => poll.room === input.room && poll.open)) {
    return { ok: false, reason: "Un sondage est déjà ouvert dans cette salle" };
  }

  const poll: Poll = {
    id: nextPollId,
    room: input.room,
    question,
    choices,
    open: true,
  };
  nextPollId += 1;
  polls.push(poll);
  if (input.endsAt !== null) pollEndsAt.set(poll.id, input.endsAt);
  return { ok: true, poll };
}

export function tryClosePoll(room: string): { ok: true; poll: Poll } | { ok: false; reason: string } {
  if (!isKnownRoom(room)) return { ok: false, reason: "Salle inconnue" };
  const poll = polls.find((item) => item.room === room && item.open);
  if (!poll) return { ok: false, reason: "Aucun sondage ouvert dans cette salle" };
  poll.open = false;
  return { ok: true, poll };
}

export function tryVote(
  pseudo: string,
  pollId: number,
  choice: string,
): { ok: true; poll: Poll; choice: string } | { ok: false; reason: string; choice?: string } {
  const participant = participants.get(pseudo);
  if (!participant || participant.room === null) {
    return { ok: false, reason: "Participant hors de la salle" };
  }
  const poll = polls.find((item) => item.id === pollId);
  if (!poll) return { ok: false, reason: "Sondage inconnu" };
  if (participant.room !== poll.room) {
    return { ok: false, reason: "Participant hors de la salle" };
  }
  if (!poll.open) return { ok: false, reason: "Sondage clos" };
  const normalized = choice.trim();
  if (!poll.choices.includes(normalized)) {
    return { ok: false, reason: "Choix inconnu" };
  }
  const previous = votes.find((vote) => vote.pollId === poll.id && vote.pseudo === pseudo);
  if (previous) return { ok: false, reason: "Vote déjà fait", choice: previous.choice };
  const vote: Vote = { pollId: poll.id, pseudo, choice: normalized };
  votes.push(vote);
  return { ok: true, poll, choice: normalized };
}

export function overview(): RoomOverview[] {
  return ROOMS.map((room) => {
    const names = presentIn(room);
    const poll = latestPoll(room);
    return {
      room,
      participants: names,
      presentCount: names.length,
      votedCount: poll ? resultsOf(poll).total : 0,
      poll: poll ? clonePoll(poll) : null,
      endsAt: poll ? getEndsAt(poll.id) : null,
      results: poll ? resultsOf(poll) : null,
    };
  });
}

export function clonePoll(poll: Poll): Poll {
  return {
    id: poll.id,
    room: poll.room,
    question: poll.question,
    choices: [...poll.choices],
    open: poll.open,
  };
}
