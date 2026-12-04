import { io } from "socket.io-client";

const URL = process.env.SOCKET_URL ?? "http://server:3001";
const TOKEN = process.env.ANIMATOR_TOKEN ?? "salon-demo";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function connect(auth) {
  return new Promise((resolve, reject) => {
    const socket = io(URL, {
      transports: ["websocket"],
      reconnection: false,
      timeout: 4000,
      auth,
    });
    socket.ready = null;
    socket.on("session:ready", (payload) => {
      socket.ready = payload;
    });
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("timeout connexion"));
    }, 4000);
    socket.on("connect", () => {
      clearTimeout(timer);
      setTimeout(() => resolve(socket), 120);
    });
    socket.on("connect_error", (err) => {
      clearTimeout(timer);
      socket.close();
      reject(err);
    });
  });
}

function emit(socket, event, payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`pas d'accusé pour ${event}`)), 3000);
    socket.emit(event, payload, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

function once(socket, event, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${event}`)), timeout);
    socket.once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

async function refused(auth) {
  try {
    const socket = await connect(auth);
    socket.close();
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const failures = [];

async function check(name, fn) {
  try {
    await fn();
    console.log(`OK  ${name}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failures.push(`${name} : ${message}`);
    console.error(`ECHEC  ${name} : ${message}`);
  }
}

await check("F1 pseudo vide", async () => {
  const reason = await refused({ pseudo: "   ", sessionKey: "session-vide-01" });
  assert(reason.includes("Pseudo absent ou vide"), reason);
});

await check("F1 pseudo déjà pris", async () => {
  const alice = await connect({ pseudo: "Alice", sessionKey: "session-alice-1" });
  try {
    const reason = await refused({ pseudo: "Alice", sessionKey: "session-autre-9" });
    assert(reason.includes("Pseudo déjà pris"), reason);
  } finally {
    alice.close();
    await wait(120);
  }
});

await check("parcours salles, votes, bonus", async () => {
  const alice = await connect({ pseudo: "Alice", sessionKey: "session-alice-1" });
  const bob = await connect({ pseudo: "Bob", sessionKey: "session-bob-111" });
  const cara = await connect({ pseudo: "Cara", sessionKey: "session-cara-11" });
  const animator = await connect({ role: "animator", token: TOKEN });

  const badToken = await refused({ role: "animator", token: "mauvais" });
  assert(badToken.includes("Token animateur invalide"), badToken);

  assert(alice.ready && alice.ready.rooms.length >= 3, "moins de 3 salles");
  assert(bob.ready && bob.ready.state === null, "Bob ne devrait pas être dans une salle");
  assert(cara.ready && cara.ready.pseudo === "Cara", "session Cara absente");
  assert(alice.ready.state === null, "Alice ne devrait pas être dans une salle");

  let caraSawPoll = false;
  cara.on("poll:opened", () => {
    caraSawPoll = true;
  });
  cara.on("poll:results", () => {
    caraSawPoll = true;
  });

  const bobPresence = once(bob, "room:presence");
  const joinAlice = await emit(alice, "room:join", { room: "Salle A" });
  assert(joinAlice.ok === true, JSON.stringify(joinAlice));
  const joinBob = await emit(bob, "room:join", { room: "Salle A" });
  assert(joinBob.ok === true, "Bob refuse");
  const presence = await bobPresence;
  assert(presence.participants.includes("Alice") && presence.participants.includes("Bob"), JSON.stringify(presence));

  const joinCara = await emit(cara, "room:join", { room: "Salle B" });
  assert(joinCara.ok === true, "Cara refuse");
  const unknown = await emit(alice, "room:join", { room: "Salle Z" });
  assert(unknown.ok === false && unknown.reason === "Salle inconnue", JSON.stringify(unknown));
  const back = await emit(alice, "room:join", { room: "Salle A" });
  assert(back.ok === true && back.state.participants.includes("Bob"), "retour salle A");

  const invalid = await emit(animator, "poll:open", {
    room: "Salle A",
    question: "Une seule réponse ?",
    choices: ["Oui"],
    durationSeconds: null,
  });
  assert(invalid.ok === false, "sondage à 1 choix accepté");

  const duplicate = await emit(animator, "poll:open", {
    room: "Salle A",
    question: "Doublon ?",
    choices: ["Oui", "Oui"],
    durationSeconds: null,
  });
  assert(duplicate.ok === false, "doublons acceptés");

  const openedAlice = once(alice, "poll:opened");
  const openedBob = once(bob, "poll:opened");
  const overviewAfterOpen = once(animator, "rooms:overview");
  const opened = await emit(animator, "poll:open", {
    room: "Salle A",
    question: "Pause ou questions ?",
    choices: ["Pause", "Questions"],
    durationSeconds: null,
  });
  assert(opened.ok === true, JSON.stringify(opened));
  const pollAlice = await openedAlice;
  const pollBob = await openedBob;
  assert(pollAlice.poll.question === "Pause ou questions ?", "Alice n'a pas le sondage");
  assert(pollBob.poll.id === opened.poll.id, "Bob n'a pas le sondage");
  await overviewAfterOpen;
  await wait(150);
  assert(caraSawPoll === false, "Cara a reçu le sondage de la salle A");

  const already = await emit(animator, "poll:open", {
    room: "Salle A",
    question: "Un autre ?",
    choices: ["A", "B"],
    durationSeconds: null,
  });
  assert(already.ok === false && already.reason.includes("déjà ouvert"), JSON.stringify(already));

  const denied = await emit(alice, "poll:open", {
    room: "Salle A",
    question: "Pirate",
    choices: ["A", "B"],
    durationSeconds: null,
  });
  assert(denied.ok === false, "un participant a ouvert un sondage");

  const resultsForBob = once(bob, "poll:results");
  const resultsForAnimator = once(animator, "poll:results");
  const vote = await emit(alice, "vote:cast", { pollId: opened.poll.id, choice: "Pause" });
  assert(vote.ok === true && vote.results.total === 1, JSON.stringify(vote));
  const liveBob = await resultsForBob;
  const liveAnimator = await resultsForAnimator;
  assert(liveBob.results.counts.Pause === 1, "Bob n'a pas le résultat");
  assert(liveAnimator.results.total === 1, "l'animateur n'a pas le résultat");
  await wait(100);
  assert(caraSawPoll === false, "Cara a reçu les résultats");

  const again = await emit(alice, "vote:cast", { pollId: opened.poll.id, choice: "Questions" });
  assert(again.ok === false && again.reason === "Vote déjà fait", JSON.stringify(again));

  const badChoice = await emit(bob, "vote:cast", { pollId: opened.poll.id, choice: "Café" });
  assert(badChoice.ok === false && badChoice.reason === "Choix inconnu", JSON.stringify(badChoice));
  const outside = await emit(cara, "vote:cast", { pollId: opened.poll.id, choice: "Pause" });
  assert(outside.ok === false && outside.reason === "Participant hors de la salle", JSON.stringify(outside));

  const overviewVotePromise = once(animator, "rooms:overview");
  const bobVote = await emit(bob, "vote:cast", { pollId: opened.poll.id, choice: "Questions" });
  assert(bobVote.ok === true && bobVote.results.total === 2, JSON.stringify(bobVote));
  const overviewVote = await overviewVotePromise;
  const roomA = overviewVote.rooms.find((room) => room.room === "Salle A");
  assert(roomA.presentCount === 2, `présents ${roomA.presentCount}`);
  assert(roomA.votedCount === 2, `votants ${roomA.votedCount}`);

  const onlyBob = once(bob, "message:private");
  let aliceGotPrivate = false;
  alice.once("message:private", () => {
    aliceGotPrivate = true;
  });
  const sent = await emit(animator, "message:send", {
    room: "Salle A",
    pseudo: "Bob",
    text: "On commence.",
  });
  assert(sent.ok === true, JSON.stringify(sent));
  const privateMessage = await onlyBob;
  assert(privateMessage.text === "On commence.", JSON.stringify(privateMessage));
  await wait(150);
  assert(aliceGotPrivate === false, "Alice a reçu le message de Bob");

  const missing = await emit(animator, "message:send", {
    room: "Salle A",
    pseudo: "Cara",
    text: "Tu n'es pas là.",
  });
  assert(missing.ok === false, "message à un absent accepté");

  const afterLeavePromise = once(bob, "room:presence");
  alice.close();
  const afterLeave = await afterLeavePromise;
  assert(!afterLeave.participants.includes("Alice"), JSON.stringify(afterLeave));

  const aliceAgain = await connect({ pseudo: "Alice", sessionKey: "autre-session-alice" });
  const restored = aliceAgain.ready;
  assert(restored.state && restored.state.room === "Salle A", JSON.stringify(restored.state));
  assert(restored.state.myVote === "Pause", JSON.stringify(restored.state));
  assert(restored.state.poll.open === true, "sondage perdu");
  const stillOnce = await emit(aliceAgain, "vote:cast", { pollId: opened.poll.id, choice: "Pause" });
  assert(stillOnce.ok === false && stillOnce.reason === "Vote déjà fait", JSON.stringify(stillOnce));

  const late = await connect({ pseudo: "Dina", sessionKey: "session-dina-111" });
  const lateJoin = await emit(late, "room:join", { room: "Salle A" });
  assert(lateJoin.ok === true && lateJoin.state.poll.id === opened.poll.id, "arrivante sans sondage");
  assert(lateJoin.state.results.total === 2, "résultats absents pour l'arrivante");

  const closedForBob = once(bob, "poll:closed");
  const closing = await emit(animator, "poll:close", { room: "Salle A" });
  assert(closing.ok === true && closing.poll.open === false, JSON.stringify(closing));
  const finals = await closedForBob;
  assert(finals.poll.open === false && finals.results.total === 2, JSON.stringify(finals));
  const tooLate = await emit(late, "vote:cast", { pollId: opened.poll.id, choice: "Pause" });
  assert(tooLate.ok === false && tooLate.reason === "Sondage clos", JSON.stringify(tooLate));

  const noSecond = await emit(animator, "poll:close", { room: "Salle A" });
  assert(noSecond.ok === false, "double clôture acceptée");

  const timedOpen = once(bob, "poll:opened");
  const timed = await emit(animator, "poll:open", {
    room: "Salle A",
    question: "Encore une minute ?",
    choices: ["Oui", "Non"],
    durationSeconds: 1,
  });
  assert(timed.ok === true && typeof timed.endsAt === "number", JSON.stringify(timed));
  const timedPayload = await timedOpen;
  assert(typeof timedPayload.endsAt === "number", "pas de fin annoncée");
  const timedClose = await once(bob, "poll:closed", 4000);
  assert(timedClose.poll.id === timed.poll.id && timedClose.poll.open === false, "pas de clôture auto");

  const leftPromise = once(bob, "room:presence");
  const switchAck = await emit(aliceAgain, "room:join", { room: "Salle B" });
  assert(switchAck.ok === true && switchAck.state.room === "Salle B", "changement de salle");
  const left = await leftPromise;
  assert(!left.participants.includes("Alice"), "Alice est encore annoncée en salle A");
  assert(caraSawPoll === false, "Cara a reçu un sondage de la salle A");

  aliceAgain.close();
  bob.close();
  cara.close();
  animator.close();
  late.close();
});

if (failures.length) {
  console.error(`\n${failures.length} échec(s)`);
  process.exit(1);
}
console.log("\nTous les contrôles sont passés.");
