// The Lichess side: signing in, the two live streams, and everything a player can do in a game.
// Uses only the official Board API (https://lichess.org/api#tag/Board), which is made for physical boards.

// The tests put a stand-in server in Lichess's place, which only works when the page itself runs on this machine
const local = ["localhost", "127.0.0.1"].includes(location.hostname);
const HOST = (local && globalThis.woodpusherTest?.lichess) || "https://lichess.org";
const HOME = location.origin + location.pathname.replace(/index\.html$/, "");
const CLIENT = "woodpusher";
const SCOPE = "board:play";
const KEYS = { account: "woodpusher.account", signin: "woodpusher.signin" };

const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const write = (key, value) => { try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } };

let account = read(KEYS.account);
export const me = () => account;

export class LichessError extends Error {
  constructor(status, reason) {
    super(reason || `Lichess answered ${status}`);
    this.status = status;
  }
}

const request = async (path, { method = "GET", form, signal, stream = false } = {}) => {
  const headers = {};
  if (account?.token) headers.Authorization = `Bearer ${account.token}`;
  if (stream) headers.Accept = "application/x-ndjson";
  const body = form && new URLSearchParams(Object.entries(form).filter(([, v]) => v !== undefined && v !== null));
  const response = await fetch(HOST + path, { method, headers, body, signal });
  if (response.ok) return response;
  const text = await response.text().catch(() => "");
  let reason = text;
  try {
    const { error } = JSON.parse(text);
    reason = typeof error === "string" ? error : Object.values(error).flat().join(" ");
  } catch { /* not JSON */ }
  throw new LichessError(response.status, reason.length < 200 ? reason : "");
};

// Worth trying again: the connection dropped, or Lichess is busy
export const isPassing = (error) => !(error instanceof LichessError) || error.status === 429 || error.status >= 500;

export const explain = (error) => {
  if (!(error instanceof LichessError)) return "Can’t reach Lichess. Check your connection.";
  if (error.status === 401) return "Lichess signed you out. Sign in again.";
  if (error.status === 429) return "Lichess asks for a pause. Try again in a minute.";
  if (error.status >= 500) return "Lichess is having trouble. Try again in a moment.";
  return error.message;
};

/* Signing in (OAuth with PKCE, so no password or secret ever reaches this app) */

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export const signIn = async () => {
  const pending = { verifier: random(), state: random(), at: Date.now() };
  write(KEYS.signin, pending);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pending.verifier));
  location.assign(`${HOST}/oauth?${new URLSearchParams({
    response_type: "code",
    client_id: CLIENT,
    redirect_uri: HOME,
    code_challenge_method: "S256",
    code_challenge: base64url(new Uint8Array(digest)),
    scope: SCOPE,
    state: pending.state,
  })}`);
};

// Called on every load: finishes a sign-in if Lichess has just sent the player back here
export const finishSignIn = async () => {
  const query = new URLSearchParams(location.search);
  if (!query.has("code") && !query.has("error")) return;
  const pending = read(KEYS.signin);
  write(KEYS.signin, null);
  for (const key of ["code", "state", "error", "error_description"]) query.delete(key);
  const rest = query.size > 0 ? `?${query}` : "";
  const answer = new URLSearchParams(location.search);
  history.replaceState(null, "", HOME + rest);
  if (answer.has("error")) throw new Error("You didn’t finish signing in.");
  if (pending === null || answer.get("state") !== pending.state) throw new Error("That sign-in had expired. Try again.");
  const response = await request("/api/token", { method: "POST", form: { grant_type: "authorization_code", code: answer.get("code"), code_verifier: pending.verifier, redirect_uri: HOME, client_id: CLIENT } });
  account = { token: (await response.json()).access_token };
  const { id, username } = await (await request("/api/account")).json();
  account = { ...account, id, name: username };
  write(KEYS.account, account);
};

export const signOut = async () => {
  const leaving = request("/api/token", { method: "DELETE" }).catch(() => {});
  account = null;
  write(KEYS.account, null);
  await leaving;
};

/* Streams */

const readLines = async (response, onLine, onBytes) => {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    onBytes?.();
    rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = rest.split("\n");
    rest = done ? "" : lines.pop();
    for (const line of lines) if (line.trim()) onLine(JSON.parse(line));
    if (done) return;
  }
};

// Lichess sends a blank line every few seconds; a stream this quiet has died without telling us
const SILENCE = 25000;

// Keeps a stream open: reconnects when it drops, when the phone wakes and when the network returns.
// `again()` says whether a stream that Lichess closed itself should be reopened.
export const follow = (path, { onLine, onState = () => {}, again = () => true }) => {
  let stopped = false;
  let tries = 0;
  let timer;
  let watchdog;
  let controller;
  const connect = async () => {
    clearTimeout(timer);
    controller?.abort();
    const mine = (controller = new AbortController());
    const alive = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => mine.abort(), SILENCE);
    };
    let wait = 0;
    try {
      const response = await request(path, { signal: mine.signal, stream: true });
      tries = 0;
      onState("open");
      alive();
      await readLines(response, onLine, alive);
      clearTimeout(watchdog);
      if (stopped || mine !== controller) return;
      if (!again()) return onState("ended");
      wait = 500;
    } catch (error) {
      clearTimeout(watchdog);
      if (stopped || mine !== controller) return;
      if (!isPassing(error)) return onState("refused", error);
      onState("broken", error);
      wait = error.status === 429 ? 60000 : Math.min(8000, 700 * 2 ** tries++);
    }
    timer = setTimeout(connect, wait);
  };
  const wake = () => { if (document.visibilityState === "visible" && !stopped) { tries = 0; connect(); } };
  document.addEventListener("visibilitychange", wake);
  addEventListener("online", wake);
  connect();
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(watchdog);
      controller?.abort();
      document.removeEventListener("visibilitychange", wake);
      removeEventListener("online", wake);
    },
  };
};

// Games starting, games already on, and challenges coming in
export const followEvents = (handlers) => follow("/api/stream/event", handlers);
export const followGame = (id, handlers) => follow(`/api/board/game/stream/${id}`, handlers);

/* Starting a game */

const clockForm = (time) => (time ? { "clock.limit": time.minutes * 60, "clock.increment": time.increment } : {});

export const playComputer = async ({ level, time, color }) =>
  (await request("/api/challenge/ai", { method: "POST", form: { level, color, ...clockForm(time) } })).json();

// Both of these wait for someone to accept. They end when the game starts, the other side says no, or `signal` cancels.
export const seekPlayer = async ({ time, color, rated, signal }) => {
  const form = { time: time.minutes, increment: time.increment, rated, color: color === "random" ? undefined : color };
  await readLines(await request("/api/board/seek", { method: "POST", form, signal, stream: true }), () => {});
};
export const challengeFriend = async ({ name, time, color, rated, signal, onSent }) => {
  const form = { rated, color, keepAliveStream: true, ...clockForm(time) };
  const response = await request(`/api/challenge/${encodeURIComponent(name)}`, { method: "POST", form, signal, stream: true });
  let outcome = null;
  await readLines(response, (line) => { line.done ? (outcome = line.done) : onSent?.(line.challenge ?? line); });
  return outcome;
};
export const acceptChallenge = (id) => request(`/api/challenge/${id}/accept`, { method: "POST" });
export const declineChallenge = (id) => request(`/api/challenge/${id}/decline`, { method: "POST" });

/* During a game */

const inGame = (id, action) => request(`/api/board/game/${id}/${action}`, { method: "POST" });
export const sendMove = (id, uci) => inGame(id, `move/${uci}`);
export const resign = (id) => inGame(id, "resign");
export const abort = (id) => inGame(id, "abort");
export const answerDraw = (id, yes) => inGame(id, `draw/${yes ? "yes" : "no"}`);
export const answerTakeback = (id, yes) => inGame(id, `takeback/${yes ? "yes" : "no"}`);
export const claimVictory = (id) => inGame(id, "claim-victory");
export const gameUrl = (id, color) => `https://lichess.org/${id}${color === "black" ? "/black" : ""}`;
