function clock(timestamp) {
  return new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" }).format(new Date(timestamp * 1000));
}

export function createChat({ send, nickname }) {
  const feed = document.getElementById("chat-feed");
  const input = document.getElementById("chat-input");
  const count = document.getElementById("chat-character-count");

  function appendMessage({ nickname: author, message, timestamp = Date.now() / 1000, system = false, mine = false }) {
    const row = document.createElement("article");
    row.className = `chat-message ${system ? "system-message" : ""}`;
    if (!system) {
      const meta = document.createElement("div");
      meta.className = "message-meta";
      const name = document.createElement("strong");
      name.textContent = author;
      if (author === nickname) name.classList.add("self-name");
      const time = document.createElement("time");
      time.textContent = clock(timestamp);
      meta.append(name, time);
      row.append(meta);
    }
    const body = document.createElement("p");
    body.textContent = system ? `> ${message}` : message;
    row.append(body);
    feed.append(row);
    feed.scrollTop = feed.scrollHeight;
  }

  document.getElementById("chat-form").addEventListener("submit", event => {
    event.preventDefault();
    const message = input.value.trim();
    if (!message) return;
    send({ type: "chat", message });
    input.value = "";
    count.textContent = "0";
  });
  input.addEventListener("input", () => { count.textContent = String(input.value.length); });

  return {
    receive: event => appendMessage(event),
    systemMessage: message => appendMessage({ message, system: true }),
  };
}
