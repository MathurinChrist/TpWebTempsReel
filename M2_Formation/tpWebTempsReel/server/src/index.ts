import { timingSafeEqual } from "node:crypto";
import express from "express";
import { createServer } from "node:http";
import { Server, type Socket } from "socket.io";
import {
  ROOMS,
  attachParticipant,
  clonePoll,
  detachIfCurrent,
  getEndsAt,
  getParticipant,
  getSessionKey,
  isKnownRoom,
  isPseudoTaken,
  latestPoll,
  overview,
  presentIn,
  rememberedRoom,
  resultsOf,
  setEndsAt,
  setRoom,
  socketIdOf,
  tryClosePoll,
  tryOpenPoll,
  tryVote,
  voteOf,
} from "./store.js";
import type {
  CloseAck,
  JoinAck,
  MessageAck,
  OpenAck,
  Poll,
  PollEvent,
  PollResults,
  RoomOverview,
  RoomState,
  VoteAck,
} from "./types.js";

const animatorToken = (process.env.ANIMATOR_TOKEN ?? "").trim();
const port = Number(process.env.PORT ?? "3001");

if (!animatorToken) {
  console.error("ANIMATOR_TOKEN manquant");
  process.exit(1);
}

if (!Number.isInteger(port) || port <= 0) {
  console.error("PORT invalide");
  process.exit(1);
}

interface ClientToServer {
  "room:join": (payload: { room: string }, ack: (res: JoinAck) => void) => void;
  "vote:cast": (payload: { pollId: number; choice: string }, ack: (res: VoteAck) => void) => void;
  "poll:open": (
    payload: { room: string; question: string; choices: string[]; durationSeconds: number | null },
    ack: (res: OpenAck) => void,
  ) => void;
  "poll:close": (payload: { room: string }, ack: (res: CloseAck) => void) => void;
  "message:send": (
    payload: { room: string; pseudo: string; text: string },
    ack: (res: MessageAck) => void,
  ) => void;
}

interface ServerToClient {
  "session:ready": (payload: {
    pseudo: string;
    rooms: string[];
    state: RoomState | null;
    serverNow: number;
  }) => void;
  "room:presence": (payload: { room: string; participants: string[] }) => void;
  "poll:opened": (payload: PollEvent) => void;
  "poll:results": (payload: PollEvent) => void;
  "poll:closed": (payload: PollEvent) => void;
  "rooms:overview": (payload: { rooms: RoomOverview[]; serverNow: number }) => void;
  "message:private": (payload: { text: string }) => void;
}

interface InterServerEvents {
  ping: () => void;
}

interface SocketData {
  role: "participant" | "animator";
  pseudo: string;
  sessionKey: string;
}

const app = express();
app.get("/health", (_req, res) => {
  res.json({ ok: true });
});
app.get("/", (_req, res) => {
  res.type("text/plain; charset=utf-8").send("Serveur socket.io des sondages. Client : http://localhost:3000\n");
});

const httpServer = createServer(app);
const io = new Server<ClientToServer, ServerToClient, InterServerEvents, SocketData>(httpServer, {
  cors: { origin: "*" },
  transports: ["websocket"],
});

const timers = new Map<number, ReturnType<typeof setTimeout>>();

function reply<T>(ack: unknown, payload: T): void {
  if (typeof ack === "function") {
    (ack as (value: T) => void)(payload);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readAuth(auth: unknown): { role: string; pseudo: string; token: string; sessionKey: string } {
  if (!isRecord(auth)) return { role: "", pseudo: "", token: "", sessionKey: "" };
  return {
    role: typeof auth.role === "string" ? auth.role : "",
    pseudo: typeof auth.pseudo === "string" ? auth.pseudo : "",
    token: typeof auth.token === "string" ? auth.token : "",
    sessionKey: typeof auth.sessionKey === "string" ? auth.sessionKey : "",
  };
}

function readPseudo(value: string): { ok: true; pseudo: string } | { ok: false; reason: string } {
  const pseudo = value.trim();
  if (!pseudo) return { ok: false, reason: "Pseudo absent ou vide" };
  if (pseudo.length > 24) return { ok: false, reason: "Pseudo trop long (24 caractères maximum)" };
  return { ok: true, pseudo };
}

function cleanSessionKey(value: string): string {
  const key = value.trim();
  if (key.length < 8 || key.length > 80) return "";
  return key;
}

function tokenOk(given: string, expected: string): boolean {
  const left = Buffer.from(given.trim());
  const right = Buffer.from(expected);
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function roomState(pseudo: string, room: string): RoomState {
  const poll = latestPoll(room);
  const safePoll = poll ? clonePoll(poll) : null;
  return {
    room,
    participants: presentIn(room),
    poll: safePoll,
    endsAt: poll ? getEndsAt(poll.id) : null,
    results: poll ? resultsOf(poll) : null,
    myVote: poll ? voteOf(pseudo, poll.id) : null,
    serverNow: Date.now(),
  };
}

function emitPresence(room: string): void {
  io.to(room).emit("room:presence", { room, participants: presentIn(room) });
}

function pushOverview(): void {
  io.to("animators").emit("rooms:overview", { rooms: overview(), serverNow: Date.now() });
}

function pollEvent(poll: Poll): PollEvent {
  return {
    poll: clonePoll(poll),
    endsAt: getEndsAt(poll.id),
    results: resultsOf(poll),
    serverNow: Date.now(),
  };
}

function emitPoll(event: "poll:opened" | "poll:results" | "poll:closed", poll: Poll): void {
  const payload = pollEvent(poll);
  io.to(poll.room).emit(event, payload);
  io.to("animators").emit(event, payload);
  pushOverview();
}

function clearTimer(pollId: number): void {
  const handle = timers.get(pollId);
  if (handle) clearTimeout(handle);
  timers.delete(pollId);
}

function closeRoom(room: string): { ok: true; poll: Poll; results: PollResults } | { ok: false; reason: string } {
  const closed = tryClosePoll(room);
  if (!closed.ok) return closed;
  clearTimer(closed.poll.id);
  setEndsAt(closed.poll.id, null);
  emitPoll("poll:closed", closed.poll);
  return { ok: true, poll: clonePoll(closed.poll), results: resultsOf(closed.poll) };
}

function armTimer(poll: Poll): void {
  clearTimer(poll.id);
  const endsAt = getEndsAt(poll.id);
  if (endsAt === null) return;
  const delay = Math.max(0, endsAt - Date.now());
  const handle = setTimeout(() => {
    timers.delete(poll.id);
    closeRoom(poll.room);
  }, delay);
  timers.set(poll.id, handle);
}

function readDuration(value: unknown): { ok: true; endsAt: number | null } | { ok: false; reason: string } {
  if (value === null || value === undefined) return { ok: true, endsAt: null };
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return { ok: false, reason: "La durée doit être un nombre entier de secondes" };
  }
  if (value < 1 || value > 3600) {
    return { ok: false, reason: "La durée doit être comprise entre 1 et 3600 secondes" };
  }
  return { ok: true, endsAt: Date.now() + value * 1000 };
}

function readChoices(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const choices: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    choices.push(item);
  }
  return choices;
}

io.use((socket, next) => {
  const auth = readAuth(socket.handshake.auth);
  if (auth.role === "animator") {
    if (!tokenOk(auth.token, animatorToken)) {
      next(new Error("Token animateur invalide"));
      return;
    }
    socket.data.role = "animator";
    socket.data.pseudo = "";
    socket.data.sessionKey = "";
    next();
    return;
  }

  const parsed = readPseudo(auth.pseudo);
  if (!parsed.ok) {
    next(new Error(parsed.reason));
    return;
  }

  const pseudo = parsed.pseudo;
  const sessionKey = cleanSessionKey(auth.sessionKey);
  if (isPseudoTaken(pseudo)) {
    const oldId = socketIdOf(pseudo);
    const old = oldId ? io.sockets.sockets.get(oldId) : undefined;
    const alive = Boolean(old && old.connected);
    const samePerson = sessionKey.length > 0 && getSessionKey(pseudo) === sessionKey;
    if (alive && !samePerson) {
      next(new Error("Pseudo déjà pris"));
      return;
    }
    if (old && alive) old.disconnect(true);
    if (oldId && socketIdOf(pseudo) === oldId) detachIfCurrent(pseudo, oldId);
  }

  attachParticipant(pseudo, socket.id, sessionKey);
  socket.data.role = "participant";
  socket.data.pseudo = pseudo;
  socket.data.sessionKey = sessionKey;
  next();
});

io.on("connection", (socket) => {
  if (socket.data.role === "animator") {
    void Promise.resolve(socket.join("animators")).then(() => {
      pushOverview();
      console.log("animateur connecté");
    });
  } else {
    void welcomeParticipant(socket);
  }

  socket.on("disconnect", () => {
    if (socket.data.role !== "participant") return;
    const pseudo = socket.data.pseudo;
    const room = detachIfCurrent(pseudo, socket.id);
    if (room) emitPresence(room);
    pushOverview();
    console.log(`participant parti : ${pseudo}`);
  });

  socket.on("room:join", (payload, ack) => {
    void handleJoin(socket, payload, ack);
  });

  socket.on("vote:cast", (payload, ack) => {
    handleVote(socket, payload, ack);
  });

  socket.on("poll:open", (payload, ack) => {
    handleOpen(socket, payload, ack);
  });

  socket.on("poll:close", (payload, ack) => {
    handleClose(socket, payload, ack);
  });

  socket.on("message:send", (payload, ack) => {
    handleMessage(socket, payload, ack);
  });
});

async function welcomeParticipant(
  socket: Socket<ClientToServer, ServerToClient, InterServerEvents, SocketData>,
): Promise<void> {
  const pseudo = socket.data.pseudo;
  const room = rememberedRoom(pseudo);
  if (room) {
    setRoom(pseudo, room);
    await socket.join(room);
    emitPresence(room);
  }
  socket.emit("session:ready", {
    pseudo,
    rooms: [...ROOMS],
    state: room ? roomState(pseudo, room) : null,
    serverNow: Date.now(),
  });
  pushOverview();
  console.log(`participant connecté : ${pseudo}${room ? ` (${room})` : ""}`);
}

async function handleJoin(
  socket: Socket<ClientToServer, ServerToClient, InterServerEvents, SocketData>,
  payload: unknown,
  ack: unknown,
): Promise<void> {
  if (socket.data.role !== "participant") {
    reply<JoinAck>(ack, { ok: false, reason: "Action réservée aux participants" });
    return;
  }
  const raw: unknown = payload;
  const room = isRecord(raw) && typeof raw.room === "string" ? raw.room.trim() : "";
  if (!isKnownRoom(room)) {
    reply<JoinAck>(ack, { ok: false, reason: "Salle inconnue" });
    return;
  }
  const pseudo = socket.data.pseudo;
  if (!getParticipant(pseudo)) {
    reply<JoinAck>(ack, { ok: false, reason: "Participant inconnu" });
    return;
  }
  const moved = setRoom(pseudo, room);
  if (!moved) {
    reply<JoinAck>(ack, { ok: false, reason: "Participant inconnu" });
    return;
  }
  if (moved.previous && moved.previous !== room) {
    await socket.leave(moved.previous);
    emitPresence(moved.previous);
  }
  await socket.join(room);
  emitPresence(room);
  pushOverview();
  reply<JoinAck>(ack, { ok: true, state: roomState(pseudo, room) });
}

function handleVote(
  socket: Socket<ClientToServer, ServerToClient, InterServerEvents, SocketData>,
  payload: unknown,
  ack: unknown,
): void {
  if (socket.data.role !== "participant") {
    reply<VoteAck>(ack, { ok: false, reason: "Action réservée aux participants" });
    return;
  }
  const raw: unknown = payload;
  if (!isRecord(raw) || typeof raw.pollId !== "number" || typeof raw.choice !== "string") {
    reply<VoteAck>(ack, { ok: false, reason: "Requête invalide" });
    return;
  }
  const result = tryVote(socket.data.pseudo, raw.pollId, raw.choice);
  if (!result.ok) {
    reply<VoteAck>(ack, result.choice ? { ok: false, reason: result.reason, choice: result.choice } : { ok: false, reason: result.reason });
    return;
  }
  const results = resultsOf(result.poll);
  reply<VoteAck>(ack, { ok: true, choice: result.choice, results });
  emitPoll("poll:results", result.poll);
}

function handleOpen(
  socket: Socket<ClientToServer, ServerToClient, InterServerEvents, SocketData>,
  payload: unknown,
  ack: unknown,
): void {
  if (socket.data.role !== "animator") {
    reply<OpenAck>(ack, { ok: false, reason: "Action réservée à l'animateur" });
    return;
  }
  const raw: unknown = payload;
  if (!isRecord(raw) || typeof raw.room !== "string" || typeof raw.question !== "string") {
    reply<OpenAck>(ack, { ok: false, reason: "Sondage invalide" });
    return;
  }
  const choices = readChoices(raw.choices);
  if (!choices) {
    reply<OpenAck>(ack, { ok: false, reason: "Sondage invalide" });
    return;
  }
  const duration = readDuration(raw.durationSeconds);
  if (!duration.ok) {
    reply<OpenAck>(ack, duration);
    return;
  }
  const opened = tryOpenPoll({
    room: raw.room.trim(),
    question: raw.question,
    choices,
    endsAt: duration.endsAt,
  });
  if (!opened.ok) {
    reply<OpenAck>(ack, opened);
    return;
  }
  armTimer(opened.poll);
  emitPoll("poll:opened", opened.poll);
  reply<OpenAck>(ack, { ok: true, poll: clonePoll(opened.poll), endsAt: getEndsAt(opened.poll.id) });
  console.log(`sondage ${opened.poll.id} ouvert dans ${opened.poll.room}`);
}

function handleClose(
  socket: Socket<ClientToServer, ServerToClient, InterServerEvents, SocketData>,
  payload: unknown,
  ack: unknown,
): void {
  if (socket.data.role !== "animator") {
    reply<CloseAck>(ack, { ok: false, reason: "Action réservée à l'animateur" });
    return;
  }
  const raw: unknown = payload;
  const room = isRecord(raw) && typeof raw.room === "string" ? raw.room.trim() : "";
  const closed = closeRoom(room);
  reply<CloseAck>(ack, closed);
  if (closed.ok) console.log(`sondage ${closed.poll.id} clos dans ${closed.poll.room}`);
}

function handleMessage(
  socket: Socket<ClientToServer, ServerToClient, InterServerEvents, SocketData>,
  payload: unknown,
  ack: unknown,
): void {
  if (socket.data.role !== "animator") {
    reply<MessageAck>(ack, { ok: false, reason: "Action réservée à l'animateur" });
    return;
  }
  const raw: unknown = payload;
  if (!isRecord(raw) || typeof raw.room !== "string" || typeof raw.pseudo !== "string" || typeof raw.text !== "string") {
    reply<MessageAck>(ack, { ok: false, reason: "Message invalide" });
    return;
  }
  const room = raw.room.trim();
  const pseudo = raw.pseudo.trim();
  const text = raw.text.trim();
  if (!isKnownRoom(room)) {
    reply<MessageAck>(ack, { ok: false, reason: "Salle inconnue" });
    return;
  }
  if (!text) {
    reply<MessageAck>(ack, { ok: false, reason: "Message vide" });
    return;
  }
  if (text.length > 500) {
    reply<MessageAck>(ack, { ok: false, reason: "Message trop long" });
    return;
  }
  const participant = getParticipant(pseudo);
  if (!participant || participant.room !== room) {
    reply<MessageAck>(ack, { ok: false, reason: "Ce participant n'est pas dans la salle" });
    return;
  }
  const targetId = socketIdOf(pseudo);
  if (!targetId) {
    reply<MessageAck>(ack, { ok: false, reason: "Ce participant n'est pas dans la salle" });
    return;
  }
  io.to(targetId).emit("message:private", { text });
  reply<MessageAck>(ack, { ok: true });
}

httpServer.listen(port, "0.0.0.0", () => {
  console.log(`serveur socket.io sur le port ${port}`);
});
