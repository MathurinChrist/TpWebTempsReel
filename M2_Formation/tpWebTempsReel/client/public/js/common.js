(() => {
  function socketUrl() {
    const port = window.SALON_CONFIG && window.SALON_CONFIG.socketPort
      ? window.SALON_CONFIG.socketPort
      : "3001";
    return `${location.protocol}//${location.hostname}:${port}`;
  }

  function sessionKey() {
    const name = "salon.sessionKey";
    let key = localStorage.getItem(name);
    if (!key) {
      key = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `s-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      localStorage.setItem(name, key);
    }
    return key;
  }

  function formatDuration(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  function isAuthRefusal(message) {
    return [
      "Pseudo absent ou vide",
      "Pseudo déjà pris",
      "Pseudo trop long",
      "Token animateur invalide",
    ].some((part) => message.includes(part));
  }

  window.Salon = { socketUrl, sessionKey, formatDuration, isAuthRefusal };
})();
