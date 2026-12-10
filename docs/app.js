"use strict";

const $ = (s) => document.querySelector(s);
const MIN = 60e3, DAY = 864e5;
const LS_PROGRESS = "fc.progress", LS_TOKEN = "fc.token", LS_REPO = "fc.repo";
const SYNC_BRANCH = "progress", SYNC_PATH = "progress.json";

let data = { cards: [], files: [] };
// progress = { cards: { [id]: { due, ivl, ease, reps, lapses, last } }, updatedAt }
let progress = { cards: {}, updatedAt: 0 };
let remoteSha = null;
let session = null;

/* ---------- Markdown-ish rendering ---------- */
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function inline(s) {
  return s
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>")
    .replace(/==([^=]+)==/g, "<mark>$1</mark>");
}
function md(text) {
  const lines = esc(text).split("\n");
  let html = "", list = null;
  for (const line of lines) {
    const ul = line.match(/^\s*[-*+]\s+(.*)$/), ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const kind = ul ? "ul" : ol ? "ol" : null;
    if (list && kind !== list) { html += `</${list}>`; list = null; }
    if (kind) {
      if (!list) { html += `<${kind}>`; list = kind; }
      html += `<li>${inline((ul || ol)[1])}</li>`;
    } else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  if (list) html += `</${list}>`;
  return html;
}
function clozeHtml(text, k, reveal) {
  let i = 0;
  // Mark the target with control chars (they survive md's escaping), show other clozes as plain text.
  const marked = text.replace(/==([^=]+)==/g, (_, t) =>
    i++ === k ? (reveal ? `\u0001${t}\u0002` : "\u0003") : t);
  return md(marked)
    .replace(/\u0001(.*?)\u0002/g, '<span class="cloze-ans">$1</span>')
    .replace(/\u0003/g, '<span class="cloze-gap">[…]</span>');
}
function typeset(el) {
  if (window.renderMathInElement) {
    renderMathInElement(el, { delimiters: [
      { left: "$$", right: "$$", display: true }, { left: "$", right: "$", display: false }], throwOnError: false });
  }
}

/* ---------- Time helpers ---------- */
function ago(ts) {
  if (!ts) return "never";
  const d = Date.now() - ts;
  if (d < MIN) return "just now";
  if (d < 3600e3) return `${Math.round(d / MIN)} min ago`;
  if (d < DAY) return `${Math.round(d / 3600e3)} h ago`;
  const days = Math.round(d / DAY);
  if (days < 30) return `${days} day${days > 1 ? "s" : ""} ago`;
  return new Date(ts).toLocaleDateString();
}
function fmtIvl(ms) {
  if (ms < 3600e3) return `${Math.max(1, Math.round(ms / MIN))}m`;
  if (ms < DAY) return `${Math.round(ms / 3600e3)}h`;
  const d = ms / DAY;
  if (d < 30) return `${Math.round(d)}d`;
  if (d < 365) return `${(d / 30).toFixed(1)}mo`;
  return `${(d / 365).toFixed(1)}y`;
}

/* ---------- Scheduling (SM-2 style) ---------- */
function schedule(state, rating, now = Date.now()) {
  const s = state ? { ...state } : { ivl: 0, ease: 2.5, reps: 0, lapses: 0 };
  if (rating === 1) {
    s.lapses += s.reps ? 1 : 0;
    s.ease = Math.max(1.3, s.ease - 0.2);
    s.ivl = 0;
    s.due = now + 10 * MIN;
  } else {
    let ivl;
    if (!s.ivl) ivl = rating === 2 ? 0.5 : rating === 3 ? 1 : 4;
    else if (rating === 2) { ivl = s.ivl * 1.2; s.ease = Math.max(1.3, s.ease - 0.15); }
    else if (rating === 3) ivl = s.ivl * s.ease;
    else { ivl = s.ivl * s.ease * 1.3; s.ease += 0.15; }
    s.ivl = Math.max(ivl, 0.5);
    s.due = now + s.ivl * DAY;
  }
  s.reps += 1;
  s.last = now;
  return s;
}
const isNew = (c) => !progress.cards[c.id];
const isDue = (c, now = Date.now()) => !isNew(c) && progress.cards[c.id].due <= now;
const lastOf = (cards) => cards.reduce((m, c) => Math.max(m, progress.cards[c.id]?.last || 0), 0);

/* ---------- Persistence & GitHub sync ---------- */
function saveLocal() { localStorage.setItem(LS_PROGRESS, JSON.stringify(progress)); }
function loadLocal() {
  try { const p = JSON.parse(localStorage.getItem(LS_PROGRESS)); if (p?.cards) progress = p; } catch {}
}
function mergeProgress(a, b) {
  const cards = { ...a.cards };
  for (const [id, s] of Object.entries(b.cards || {})) {
    if (!cards[id] || (s.last || 0) > (cards[id].last || 0)) cards[id] = s;
  }
  return { cards, updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0) };
}
function defaultRepo() {
  const m = location.hostname.match(/^([^.]+)\.github\.io$/);
  const seg = location.pathname.split("/").filter(Boolean)[0];
  return m && seg ? `${m[1]}/${seg}` : "";
}
const repo = () => localStorage.getItem(LS_REPO) || defaultRepo();
const token = () => localStorage.getItem(LS_TOKEN) || "";
const b64enc = (s) => btoa(unescape(encodeURIComponent(s)));
const b64dec = (s) => decodeURIComponent(escape(atob(s.replace(/\s/g, ""))));

function setSync(cls, text) { const el = $("#sync-status"); el.className = `sync ${cls}`; el.textContent = text; }

async function gh(method, body) {
  const url = `https://api.github.com/repos/${repo()}/contents/${SYNC_PATH}` + (method === "GET" ? `?ref=${SYNC_BRANCH}&t=${Date.now()}` : "");
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token()}`, Accept: "application/vnd.github+json" },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  return res;
}
async function pull() {
  if (!token() || !repo()) { setSync("local", "Local only"); return; }
  setSync("", "Syncing…");
  try {
    const res = await gh("GET");
    if (res.status === 404) { remoteSha = null; setSync("ok", "Synced"); return; }
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    const j = await res.json();
    remoteSha = j.sha;
    progress = mergeProgress(progress, JSON.parse(b64dec(j.content)));
    saveLocal();
    setSync("ok", "Synced");
  } catch (e) { console.error(e); setSync("err", "Sync failed"); }
}
let pushTimer = null, pushing = false, dirty = false;
function schedulePush(delay = 4000) {
  dirty = true;
  clearTimeout(pushTimer);
  if (token() && repo()) { setSync("", "Unsaved"); pushTimer = setTimeout(push, delay); }
}
async function push(retry = true) {
  if (!dirty || pushing || !token() || !repo()) return;
  pushing = true; dirty = false;
  setSync("", "Saving…");
  try {
    progress.updatedAt = Date.now();
    const res = await gh("PUT", {
      message: `Rehearsal ${new Date().toISOString().slice(0, 16).replace("T", " ")}`,
      content: b64enc(JSON.stringify(progress, null, 1)),
      branch: SYNC_BRANCH,
      ...(remoteSha ? { sha: remoteSha } : {}),
    });
    if ((res.status === 409 || res.status === 422) && retry) {
      pushing = false; dirty = true;
      await pull();
      return push(false);
    }
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    remoteSha = (await res.json()).content.sha;
    setSync("ok", "Synced");
  } catch (e) { console.error(e); dirty = true; setSync("err", "Save failed, will retry"); }
  finally { pushing = false; }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") push(); });

/* ---------- Home ---------- */
function groupBy(arr, key) {
  const m = new Map();
  for (const x of arr) { const k = x[key]; if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
}
function counts(cards) {
  const now = Date.now();
  return { total: cards.length, due: cards.filter((c) => isDue(c, now)).length, fresh: cards.filter(isNew).length, last: lastOf(cards) };
}
function metaLine(c, extra = "") {
  const parts = [`${c.total} cards`];
  if (c.fresh) parts.push(`${c.fresh} new`);
  parts.push(c.last ? `rehearsed ${ago(c.last)}` : "not rehearsed yet");
  if (extra) parts.push(extra);
  const stale = c.last && Date.now() - c.last > 7 * DAY;
  return `<span${stale ? ' class="stale"' : ""}>${parts.map(esc).join(" · ")}</span>`;
}
function row(name, c, filter, extra, cls = "") {
  return `<div class="row ${cls}">
    <div class="row-main"><div class="name">${esc(name)}</div><div class="meta">${metaLine(c, extra)}</div></div>
    <div class="row-side">${c.due ? `<span class="due">${c.due} due</span>` : ""}${studyBtns(filter)}</div>
  </div>`;
}
function renderHome() {
  show("home");
  const all = counts(data.cards);
  const deckCount = new Set(data.cards.map((c) => c.deck)).size;
  const headline = !data.cards.length ? "No cards yet."
    : all.due ? `${all.due} card${all.due === 1 ? "" : "s"} due.`
    : all.fresh ? "Nothing due. Time to learn something new."
    : "All caught up.";
  $("#summary").innerHTML = `
    <h1>${headline}</h1>
    <p class="lede">${all.last ? `Last rehearsal ${ago(all.last)}.` : "You haven't rehearsed yet."} ${all.total} cards across ${deckCount} deck${deckCount === 1 ? "" : "s"}.</p>
    <div class="stats">${[[all.due, "Due"], [all.fresh, "New"], [all.total, "Total"], [ago(all.last), "Last rehearsal"]]
      .map(([v, l]) => `<div class="stat"><div class="l">${l}</div><div class="v">${v}</div></div>`).join("")}</div>`;

  const decksEl = $("#decks");
  if (!data.cards.length) {
    decksEl.innerHTML = `<p class="lede">Finish a chapter and ask Claude to make cards, then run <code>scripts/publish.sh</code>.</p>`;
    return;
  }
  let html = renderTopics(), first = true;
  for (const [deck, cards] of groupBy(data.cards, "deck")) {
    html += `<section class="group"><div class="label">${first ? "Decks" : "&nbsp;"}</div><div class="list">`; first = false;
    html += row(deck, counts(cards), { deck }, "", "row-head");
    for (const [chapter, chCards] of groupBy(cards, "chapter")) {
      html += row(chapter, counts(chCards), { deck, chapter }, chCards[0].source || "");
    }
    html += `</div></section>`;
  }
  decksEl.innerHTML = html;
}
const topicName = (t) => { const s = t.replace(/[-_/]+/g, " "); return s[0].toUpperCase() + s.slice(1); };
const matches = (c, f) => f.topic
  ? (c.topics || []).includes(f.topic)
  : c.deck === f.deck && (!f.chapter || c.chapter === f.chapter);
function renderTopics() {
  const byTopic = new Map();
  for (const c of data.cards) for (const t of c.topics || []) {
    if (!byTopic.has(t)) byTopic.set(t, []);
    byTopic.get(t).push(c);
  }
  if (!byTopic.size) return "";
  let html = `<section class="group"><div class="label">Topics <span>Across all decks</span></div><div class="list">`;
  for (const [t, cards] of [...byTopic].sort((a, b) => b[1].length - a[1].length)) {
    const decks = [...new Set(cards.map((x) => x.deck))];
    html += row(topicName(t), counts(cards), { topic: t }, decks.join(", "));
  }
  return html + `</div></section>`;
}
function studyBtns(filter) {
  const f = esc(JSON.stringify(filter));
  return `<button data-study="${f}" data-mode="due" class="btn dark">Study</button>
          <button data-study="${f}" data-mode="all" class="btn">Cram</button>`;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-study]");
  if (b) startSession(JSON.parse(b.dataset.study), b.dataset.mode);
});

/* ---------- Study session ---------- */
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function startSession(filter, mode) {
  let cards = data.cards.filter((c) => matches(c, filter));
  const label = filter.topic ? topicName(filter.topic) : filter.chapter || filter.deck;
  if (mode === "due") {
    const now = Date.now();
    const due = cards.filter((c) => isDue(c, now)).sort((a, b) => progress.cards[a.id].due - progress.cards[b.id].due);
    cards = [...due, ...shuffle(cards.filter(isNew))];
    if (!cards.length) { alertInline(`Nothing due in ${label}. Use "Cram all" to review anyway.`); return; }
  } else shuffle(cards);
  session = { title: filter.topic ? `Topic · ${label}` : filter.chapter ? `${filter.deck} · ${filter.chapter}` : filter.deck, queue: cards.slice(), total: cards.length, done: 0, reviewed: 0, again: 0 };
  show("study");
  nextCard();
}
function alertInline(msg) {
  const el = document.createElement("div");
  el.className = "toast"; el.textContent = msg;
  document.body.appendChild(el); setTimeout(() => el.remove(), 3500);
}
function nextCard() {
  if (!session.queue.length) return finishSession();
  const c = session.queue[0];
  session.revealed = false;
  $("#study-title").textContent = session.title;
  $("#study-count").textContent = `${session.queue.length} left`;
  $("#progress-bar").style.width = `${(session.done / session.total) * 100}%`;
  const st = progress.cards[c.id];
  $("#card-meta").textContent = `${session.title.startsWith("Topic") ? `${c.deck} · ` : ""}${c.chapter} · ${c.type}${st ? ` · last seen ${ago(st.last)}` : " · new"}`;
  const front = $("#card-front"), back = $("#card-back");
  if (c.type === "cloze") { front.innerHTML = clozeHtml(c.text, c.cloze, false); back.innerHTML = clozeHtml(c.text, c.cloze, true); }
  else { front.innerHTML = md(c.front); back.innerHTML = md(c.back); }
  back.hidden = true;
  $("#show-btn").hidden = false;
  $("#rate-btns").hidden = true;
  typeset($("#card"));
}
function reveal() {
  if (!session || session.revealed) return;
  session.revealed = true;
  const c = session.queue[0];
  if (c.type === "cloze") $("#card-front").hidden = true;
  $("#card-back").hidden = false;
  $("#show-btn").hidden = true;
  $("#rate-btns").hidden = false;
  const now = Date.now();
  for (const b of document.querySelectorAll("#rate-btns button")) {
    const s = schedule(progress.cards[c.id], +b.dataset.rate, now);
    b.querySelector("small").textContent = fmtIvl(s.due - now);
  }
}
function rate(r) {
  if (!session?.revealed) return;
  const c = session.queue.shift();
  progress.cards[c.id] = schedule(progress.cards[c.id], r);
  saveLocal(); schedulePush();
  session.reviewed++;
  if (r === 1) { session.again++; session.queue.splice(Math.min(3, session.queue.length), 0, c); }
  else session.done++;
  $("#card-front").hidden = false;
  nextCard();
}
function finishSession() {
  show("done");
  $("#done-text").textContent = `${session.reviewed} review${session.reviewed === 1 ? "" : "s"} of ${session.total} card${session.total === 1 ? "" : "s"}, ${session.again} marked "Again".`;
  session = null;
  push();
}
function show(view) {
  for (const v of ["home", "study", "done"]) $(`#${v}-view`).hidden = v !== view;
}
$("#show-btn").onclick = reveal;
$("#rate-btns").onclick = (e) => { const b = e.target.closest("button"); if (b) rate(+b.dataset.rate); };
$("#back-btn").onclick = () => { session = null; push(); renderHome(); };
$("#done-btn").onclick = renderHome;
$("#home-link").onclick = (e) => { e.preventDefault(); session = null; renderHome(); };
document.addEventListener("keydown", (e) => {
  if (!session || $("#settings").open) return;
  if (e.key === " " || e.key === "Enter") { e.preventDefault(); reveal(); }
  else if (["1", "2", "3", "4"].includes(e.key)) rate(+e.key);
});

/* ---------- Settings ---------- */
$("#settings-btn").onclick = () => {
  $("#repo-input").value = repo();
  $("#token-input").value = token();
  $("#settings").showModal();
};
$("#settings-save").onclick = async () => {
  const r = $("#repo-input").value.trim(), t = $("#token-input").value.trim();
  r ? localStorage.setItem(LS_REPO, r) : localStorage.removeItem(LS_REPO);
  t ? localStorage.setItem(LS_TOKEN, t) : localStorage.removeItem(LS_TOKEN);
  await pull();
  if (Object.keys(progress.cards).length) { dirty = true; await push(); }
  if (!session) renderHome();
};

/* ---------- Boot ---------- */
(async function init() {
  loadLocal();
  try {
    const res = await fetch(`cards.json?t=${Date.now()}`, { cache: "no-store" });
    data = await res.json();
  } catch (e) { console.error("Could not load cards.json", e); }
  renderHome();
  await pull();
  if (!session) renderHome();
})();
