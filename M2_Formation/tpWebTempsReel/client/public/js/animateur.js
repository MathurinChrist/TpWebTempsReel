(() => {
  const authScreen = document.querySelector("#auth");
  const appScreen = document.querySelector("#app");
  const authForm = document.querySelector("#auth-form");
  const tokenInput = document.querySelector("#token");
  const authError = document.querySelector("#auth-error");
  const openForm = document.querySelector("#open-form");
  const openFeedback = document.querySelector("#open-feedback");
  const messageForm = document.querySelector("#message-form");
  const messageFeedback = document.querySelector("#message-feedback");
  const cards = document.querySelector("#room-cards");
  const openRoom = document.querySelector("#open-room");
  const messageRoom = document.querySelector("#message-room");
  const messagePseudo = document.querySelector("#message-pseudo");

  let socket = null;
  let overview = [];
  let clockOffset = 0;

  function syncClock(serverNow) {
    if (typeof serverNow === "number") clockOffset = serverNow - Date.now();
  }

  function showAuthError(message) {
    authError.hidden = false;
    authError.textContent = message;
  }

  function feedback(el, ok, message) {
    el.hidden = false;
    el.className = ok ? "ok" : "alert";
    el.textContent = message;
  }

  authForm.addEventListener("submit", (event) => {
    event.preventDefault();
    authError.hidden = true;
    const token = tokenInput.value.trim();
    if (!token) {
      showAuthError("Token animateur invalide");
      return;
    }
    connect(token);
  });

  function connect(token) {
    if (typeof io !== "function") {
      showAuthError("Client socket.io introuvable.");
      return;
    }
    if (socket) socket.disconnect();
    const current = io(window.Salon.socketUrl(), {
      transports: ["websocket"],
      reconnection: true,
      reconnectionAttempts: 12,
      auth: { role: "animator", token },
    });
    socket = current;

    current.on("connect_error", (err) => {
      if (socket !== current) return;
      const reason = err && err.message ? err.message : "Connexion refusée";
      if (window.Salon.isAuthRefusal(reason)) {
        current.disconnect();
        appScreen.hidden = true;
        authScreen.hidden = false;
        showAuthError(reason);
        return;
      }
      feedback(openFeedback, false, reason);
    });

    current.on("connect", () => {
      if (socket !== current) return;
      authScreen.hidden = true;
      appScreen.hidden = false;
      authError.hidden = true;
    });

    current.on("rooms:overview", (payload) => {
      if (socket !== current) return;
      syncClock(payload.serverNow);
      overview = payload.rooms || [];
      render();
    });
  }

  function fillSelect(select, values, placeholder) {
    const current = select.value;
    select.replaceChildren();
    const blank = document.createElement("option");
    blank.value = "";
    blank.textContent = placeholder;
    select.appendChild(blank);
    values.forEach((value) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      select.appendChild(option);
    });
    if (values.includes(current)) select.value = current;
  }

  function render() {
    fillSelect(openRoom, overview.map((room) => room.room), "Choisir une salle");
    fillSelect(messageRoom, overview.map((room) => room.room), "Choisir une salle");
    refillPseudos();
    cards.replaceChildren();
    overview.forEach((room) => cards.appendChild(roomCard(room)));
  }

  function refillPseudos() {
    const room = overview.find((item) => item.room === messageRoom.value);
    const names = room ? room.participants : [];
    fillSelect(messagePseudo, names, names.length ? "Choisir un présent" : "Aucun présent");
  }

  messageRoom.addEventListener("change", refillPseudos);

  function roomCard(room) {
    const card = document.createElement("article");
    card.className = "card";
    const title = document.createElement("h2");
    title.textContent = room.room;

    const stats = document.createElement("div");
    stats.className = "stats";
    stats.append(stat(room.presentCount, "présents"), stat(room.votedCount, "ont voté"));

    const people = document.createElement("ul");
    people.className = "people";
    if (!room.participants.length) {
      const empty = document.createElement("li");
      empty.textContent = "Salle vide";
      people.appendChild(empty);
    } else {
      room.participants.forEach((name) => {
        const item = document.createElement("li");
        item.textContent = name;
        people.appendChild(item);
      });
    }

    card.append(title, stats, people);

    if (room.poll) {
      const badge = document.createElement("p");
      badge.className = room.poll.open ? "pill is-live" : "pill is-closed";
      badge.textContent = room.poll.open ? "Sondage ouvert" : "Sondage clos";
      const question = document.createElement("p");
      question.textContent = room.poll.question;
      const countdown = document.createElement("p");
      countdown.className = "countdown";
      if (room.poll.open && typeof room.endsAt === "number") {
        countdown.dataset.endsAt = String(room.endsAt);
        countdown.textContent = "Temps restant…";
      } else {
        countdown.hidden = true;
      }
      const bars = document.createElement("div");
      bars.className = "bars";
      const total = room.results ? room.results.total : 0;
      room.poll.choices.forEach((choice) => {
        const count = room.results && room.results.counts[choice] ? room.results.counts[choice] : 0;
        const row = document.createElement("div");
        row.className = "bar-row";
        const label = document.createElement("div");
        label.textContent = `${choice} — ${count}`;
        const track = document.createElement("div");
        track.className = "bar";
        const fill = document.createElement("span");
        fill.style.width = `${total === 0 ? 0 : Math.round((count / total) * 100)}%`;
        track.appendChild(fill);
        row.append(label, track);
        bars.appendChild(row);
      });
      const close = document.createElement("button");
      close.type = "button";
      close.className = "danger";
      close.textContent = "Clôturer le sondage";
      close.disabled = !room.poll.open;
      close.addEventListener("click", () => closePoll(room.room));
      card.append(badge, question, countdown, bars, close);
    } else {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "Aucun sondage dans cette salle.";
      card.appendChild(empty);
    }
    return card;
  }

  function stat(value, label) {
    const box = document.createElement("div");
    box.className = "stat";
    const strong = document.createElement("strong");
    strong.textContent = String(value);
    const text = document.createElement("span");
    text.textContent = label;
    box.append(strong, text);
    return box;
  }

  openForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!socket) return;
    const choices = ["choice-1", "choice-2", "choice-3", "choice-4"]
      .map((id) => document.querySelector(`#${id}`).value.trim())
      .filter((choice) => choice.length > 0);
    const rawDuration = document.querySelector("#duration").value.trim();
    let durationSeconds = null;
    if (rawDuration !== "") {
      if (!/^\d+$/.test(rawDuration)) {
        feedback(openFeedback, false, "La durée doit être un nombre entier de secondes");
        return;
      }
      durationSeconds = Number(rawDuration);
    }
    socket.emit(
      "poll:open",
      {
        room: openRoom.value,
        question: document.querySelector("#question").value,
        choices,
        durationSeconds,
      },
      (res) => {
        if (!res || !res.ok) {
          feedback(openFeedback, false, res && res.reason ? res.reason : "Ouverture refusée");
          return;
        }
        feedback(openFeedback, true, `Sondage n°${res.poll.id} ouvert dans ${res.poll.room}.`);
        openForm.reset();
      },
    );
  });

  function closePoll(room) {
    if (!socket) return;
    socket.emit("poll:close", { room }, (res) => {
      if (!res || !res.ok) {
        feedback(openFeedback, false, res && res.reason ? res.reason : "Clôture refusée");
        return;
      }
      feedback(openFeedback, true, `Sondage clos dans ${res.poll.room}. Résultats finaux envoyés à la salle.`);
    });
  }

  messageForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!socket) return;
    socket.emit(
      "message:send",
      {
        room: messageRoom.value,
        pseudo: messagePseudo.value,
        text: document.querySelector("#message-text").value,
      },
      (res) => {
        if (!res || !res.ok) {
          feedback(messageFeedback, false, res && res.reason ? res.reason : "Envoi refusé");
          return;
        }
        feedback(messageFeedback, true, `Message envoyé à ${messagePseudo.value}.`);
        document.querySelector("#message-text").value = "";
      },
    );
  });

  window.setInterval(() => {
    document.querySelectorAll("[data-ends-at]").forEach((el) => {
      const target = Number(el.dataset.endsAt);
      const left = target - (Date.now() + clockOffset);
      el.textContent = left <= 0 ? "Clôture en cours…" : `Temps restant : ${window.Salon.formatDuration(left)}`;
    });
  }, 250);
})();
