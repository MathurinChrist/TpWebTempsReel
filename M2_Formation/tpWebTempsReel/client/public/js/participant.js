(() => {
  const authScreen = document.querySelector("#auth");
  const appScreen = document.querySelector("#app");
  const authForm = document.querySelector("#auth-form");
  const pseudoInput = document.querySelector("#pseudo");
  const authError = document.querySelector("#auth-error");
  const roomsEl = document.querySelector("#rooms");
  const roomError = document.querySelector("#room-error");
  const peopleEl = document.querySelector("#people");
  const pollEl = document.querySelector("#poll");
  const messagesEl = document.querySelector("#messages");
  const messagesEmpty = document.querySelector("#messages-empty");
  const meEl = document.querySelector("#me");
  const toastEl = document.querySelector("#toast");

  let socket = null;
  let pseudo = "";
  let rooms = [];
  let currentRoom = null;
  let currentPoll = null;
  let currentResults = null;
  let myVote = null;
  let endsAt = null;
  let clockOffset = 0;
  let joinGen = 0;
  let toastTimer = 0;

  function syncClock(serverNow) {
    if (typeof serverNow === "number") clockOffset = serverNow - Date.now();
  }

  function now() {
    return Date.now() + clockOffset;
  }

  function showAuthError(message) {
    authError.hidden = false;
    authError.textContent = message;
  }

  function toast(message) {
    toastEl.hidden = false;
    toastEl.textContent = message;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastEl.hidden = true;
    }, 8000);
  }

  function setConnected(isConnected) {
    authScreen.hidden = isConnected;
    appScreen.hidden = !isConnected;
  }

  authForm.addEventListener("submit", (event) => {
    event.preventDefault();
    authError.hidden = true;
    const next = pseudoInput.value.trim();
    if (!next) {
      showAuthError("Pseudo absent ou vide");
      return;
    }
    connect(next);
  });

  document.querySelector("#leave").addEventListener("click", () => {
    localStorage.removeItem("salon.pseudo");
    if (socket) socket.disconnect();
    socket = null;
    currentRoom = null;
    pseudo = "";
    setConnected(false);
  });

  function connect(nextPseudo) {
    if (typeof io !== "function") {
      showAuthError("Client socket.io introuvable.");
      return;
    }
    if (socket) socket.disconnect();
    pseudo = nextPseudo;
    const current = io(window.Salon.socketUrl(), {
      transports: ["websocket"],
      reconnection: true,
      reconnectionAttempts: 12,
      auth: { pseudo, sessionKey: window.Salon.sessionKey() },
    });
    socket = current;

    current.on("connect_error", (err) => {
      if (socket !== current) return;
      const reason = err && err.message ? err.message : "Connexion refusée";
      if (window.Salon.isAuthRefusal(reason)) {
        current.disconnect();
        setConnected(false);
        showAuthError(reason);
        return;
      }
      toast(reason);
    });

    current.on("connect", () => {
      if (socket !== current) return;
      localStorage.setItem("salon.pseudo", pseudo);
      meEl.textContent = pseudo;
      authError.hidden = true;
      setConnected(true);
    });

    current.on("session:ready", (payload) => {
      if (socket !== current) return;
      syncClock(payload.serverNow);
      rooms = Array.isArray(payload.rooms) ? payload.rooms : [];
      renderRooms();
      applyState(payload.state);
    });

    current.on("room:presence", (payload) => {
      if (socket !== current || !payload || payload.room !== currentRoom) return;
      renderPeople(payload.participants || []);
    });

    current.on("poll:opened", (payload) => {
      if (socket !== current || !payload || !payload.poll || payload.poll.room !== currentRoom) return;
      showPoll(payload, { known: true, value: null });
      toast("Nouveau sondage");
    });

    current.on("poll:results", (payload) => {
      if (socket !== current || !payload || !payload.poll || payload.poll.room !== currentRoom) return;
      showPoll(payload, null);
    });

    current.on("poll:closed", (payload) => {
      if (socket !== current || !payload || !payload.poll || payload.poll.room !== currentRoom) return;
      showPoll(payload, null);
      toast("Sondage clos — résultats finaux");
    });

    current.on("message:private", (payload) => {
      if (socket !== current) return;
      const text = payload && payload.text ? payload.text : "";
      if (!text) return;
      messagesEmpty.hidden = true;
      const item = document.createElement("li");
      item.textContent = text;
      messagesEl.prepend(item);
      toast(`Message de l'animateur : ${text}`);
    });
  }

  function renderRooms() {
    roomsEl.replaceChildren();
    rooms.forEach((room) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `room${room === currentRoom ? " is-current" : ""}`;
      button.textContent = room;
      button.addEventListener("click", () => joinRoom(room));
      roomsEl.appendChild(button);
    });
  }

  function joinRoom(room) {
    if (!socket) return;
    const gen = ++joinGen;
    roomError.hidden = true;
    socket.emit("room:join", { room }, (res) => {
      if (gen !== joinGen) return;
      if (!res || !res.ok) {
        roomError.hidden = false;
        roomError.textContent = res && res.reason ? res.reason : "Salle refusée";
        return;
      }
      applyState(res.state);
    });
  }

  function applyState(state) {
    if (!state) {
      currentRoom = null;
      currentPoll = null;
      currentResults = null;
      myVote = null;
      endsAt = null;
      renderRooms();
      renderPeople([]);
      drawLobby();
      return;
    }
    syncClock(state.serverNow);
    currentRoom = state.room;
    renderRooms();
    renderPeople(state.participants || []);
    if (!state.poll) {
      currentPoll = null;
      currentResults = null;
      myVote = null;
      endsAt = null;
      drawLobby();
      return;
    }
    showPoll(
      {
        poll: state.poll,
        endsAt: state.endsAt,
        results: state.results,
        serverNow: state.serverNow,
      },
      { known: true, value: state.myVote || null },
    );
  }

  function showPoll(payload, voteUpdate) {
    syncClock(payload.serverNow);
    const poll = payload.poll;
    const isNew = !currentPoll || currentPoll.id !== poll.id;
    currentPoll = poll;
    currentResults = payload.results;
    if (isNew) myVote = voteUpdate && voteUpdate.known ? voteUpdate.value : null;
    else if (voteUpdate && voteUpdate.known) myVote = voteUpdate.value;
    endsAt = poll.open && typeof payload.endsAt === "number" ? payload.endsAt : null;
    drawPoll();
  }

  function renderPeople(names) {
    peopleEl.replaceChildren();
    if (!names.length) {
      const empty = document.createElement("li");
      empty.textContent = currentRoom ? "Personne dans cette salle" : "Rejoignez une salle";
      peopleEl.appendChild(empty);
      return;
    }
    names.forEach((name) => {
      const item = document.createElement("li");
      item.textContent = name === pseudo ? `${name} (vous)` : name;
      peopleEl.appendChild(item);
    });
  }

  function drawLobby() {
    pollEl.replaceChildren();
    const title = document.createElement("h2");
    title.textContent = currentRoom || "Aucune salle";
    const text = document.createElement("p");
    text.className = "muted";
    text.textContent = currentRoom
      ? "En attente d'un sondage. Les résultats s'afficheront ici."
      : "Choisissez une salle pour commencer.";
    pollEl.append(title, text);
  }

  function drawPoll() {
    const poll = currentPoll;
    const results = currentResults || { counts: {}, total: 0 };
    pollEl.replaceChildren();

    const head = document.createElement("div");
    head.className = "who";
    const title = document.createElement("h2");
    title.textContent = currentRoom || poll.room;
    const badge = document.createElement("span");
    badge.className = poll.open ? "pill is-live" : "pill is-closed";
    badge.textContent = poll.open ? "Sondage ouvert" : "Sondage clos";
    head.append(title, badge);

    const question = document.createElement("p");
    question.textContent = poll.question;

    const countdown = document.createElement("p");
    countdown.id = "countdown";
    countdown.className = "countdown";
    countdown.hidden = !endsAt;

    const choices = document.createElement("div");
    choices.className = "choices";
    poll.choices.forEach((choice) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `choice${myVote === choice ? " is-mine" : ""}`;
      button.textContent = myVote === choice ? `${choice} — votre vote` : choice;
      button.disabled = !poll.open || Boolean(myVote);
      button.addEventListener("click", () => castVote(poll.id, choice));
      choices.appendChild(button);
    });

    const note = document.createElement("p");
    note.id = "vote-error";
    note.className = "alert";
    note.hidden = true;

    const bars = document.createElement("div");
    bars.className = "bars";
    const total = results.total || 0;
    poll.choices.forEach((choice) => {
      const count = results.counts && results.counts[choice] ? results.counts[choice] : 0;
      const row = document.createElement("div");
      row.className = "bar-row";
      const label = document.createElement("div");
      label.textContent = `${choice} — ${count} voix`;
      const track = document.createElement("div");
      track.className = "bar";
      const fill = document.createElement("span");
      fill.style.width = `${total === 0 ? 0 : Math.round((count / total) * 100)}%`;
      track.appendChild(fill);
      row.append(label, track);
      bars.appendChild(row);
    });

    const totalLine = document.createElement("p");
    totalLine.className = "muted";
    totalLine.textContent = total === 1 ? "1 vote au total" : `${total} votes au total`;
    if (myVote) {
      const mine = document.createElement("p");
      mine.textContent = `Votre choix : ${myVote}`;
      pollEl.append(head, question, countdown, choices, note, mine, bars, totalLine);
      return;
    }
    pollEl.append(head, question, countdown, choices, note, bars, totalLine);
  }

  function castVote(pollId, choice) {
    if (!socket) return;
    socket.emit("vote:cast", { pollId, choice }, (res) => {
      const note = document.querySelector("#vote-error");
      if (!res || !res.ok) {
        const reason = res && res.reason ? res.reason : "Vote refusé";
        if (note) {
          note.hidden = false;
          note.textContent = reason;
        }
        if (res && res.choice) {
          myVote = res.choice;
          drawPoll();
          const again = document.querySelector("#vote-error");
          if (again) {
            again.hidden = false;
            again.textContent = reason;
          }
        }
        toast(reason);
        return;
      }
      myVote = res.choice;
      if (currentPoll && currentResults) {
        currentResults = res.results;
        drawPoll();
      }
      toast("Vote accepté");
    });
  }

  window.setInterval(() => {
    const el = document.querySelector("#countdown");
    if (!el) return;
    if (!endsAt || !currentPoll || !currentPoll.open) {
      el.hidden = true;
      return;
    }
    const left = endsAt - now();
    el.hidden = false;
    el.textContent = left <= 0 ? "Clôture en cours…" : `Temps restant : ${window.Salon.formatDuration(left)}`;
  }, 250);

  const saved = localStorage.getItem("salon.pseudo");
  if (saved) {
    pseudoInput.value = saved;
    connect(saved);
  }
})();
