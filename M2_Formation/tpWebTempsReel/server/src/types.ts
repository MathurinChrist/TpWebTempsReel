export type Participant = {
  pseudo: string;
  room: string | null;
};

export type Poll = {
  id: number;
  room: string;
  question: string;
  choices: string[];
  open: boolean;
};

export type Vote = {
  pollId: Poll["id"];
  pseudo: Participant["pseudo"];
  choice: string;
};

export type PollResults = {
  pollId: number;
  counts: Record<string, number>;
  total: number;
};

export type RoomState = {
  room: string;
  participants: string[];
  poll: Poll | null;
  endsAt: number | null;
  results: PollResults | null;
  myVote: string | null;
  serverNow: number;
};

export type PollEvent = {
  poll: Poll;
  endsAt: number | null;
  results: PollResults;
  serverNow: number;
};

export type RoomOverview = {
  room: string;
  participants: string[];
  presentCount: number;
  votedCount: number;
  poll: Poll | null;
  endsAt: number | null;
  results: PollResults | null;
};

export type Fail = {
  ok: false;
  reason: string;
};

export type JoinAck =
  | { ok: true; state: RoomState }
  | Fail;

export type VoteAck =
  | { ok: true; choice: string; results: PollResults }
  | (Fail & { choice?: string });

export type OpenAck =
  | { ok: true; poll: Poll; endsAt: number | null }
  | Fail;

export type CloseAck =
  | { ok: true; poll: Poll; results: PollResults }
  | Fail;

export type MessageAck = { ok: true } | Fail;
