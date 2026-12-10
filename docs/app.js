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
  backfillDays();
}
function backfillDays() {
  if (progress.days && Object.keys(progress.days).length) return;
  progress.days = {};
  for (const s of Object.values(progress.cards)) if (s.last) { const k = dayKey(s.last); progress.days[k] = (progress.days[k] || 0) + 1; }
}
function mergeProgress(a, b) {
  const cards = { ...a.cards };
  for (const [id, s] of Object.entries(b.cards || {})) {
    if (!cards[id] || (s.last || 0) > (cards[id].last || 0)) cards[id] = s;
  }
  const days = { ...(a.days || {}) };
  for (const [d, n] of Object.entries(b.days || {})) days[d] = Math.max(days[d] || 0, n);
  return { cards, days, updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0) };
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
const MATURE_DAYS = 21, NEW_PER_SESSION = 20;
const DECK_COLORS = ["#4f46e5", "#0d9488", "#e11d48", "#7c3aed", "#0284c7", "#65a30d", "#ea580c"];
const TOPIC_COLORS = { oil: "#b45309", "natural-gas": "#0284c7", coal: "#44403c" };
function hashColor(k) { let h = 0; for (const ch of k) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return DECK_COLORS[h % DECK_COLORS.length]; }
const dayKey = (ts = Date.now()) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function counts(cards) {
  const now = Date.now();
  const r = { total: cards.length, due: 0, fresh: 0, learning: 0, known: 0, last: 0 };
  for (const c of cards) {
    const s = progress.cards[c.id];
    if (!s) { r.fresh++; continue; }
    if (s.due <= now) r.due++;
    if ((s.ivl || 0) >= MATURE_DAYS) r.known++; else r.learning++;
    r.last = Math.max(r.last, s.last || 0);
  }
  return r;
}
function bar(c, cls = "") {
  const pct = (n) => (c.total ? (n / c.total) * 100 : 0).toFixed(2);
  return `<div class="bar ${cls}" title="${c.known} known · ${c.learning} learning · ${c.fresh} new">
    <span class="k" style="width:${pct(c.known)}%"></span><span class="l" style="width:${pct(c.learning)}%"></span></div>`;
}
function lastText(ts) {
  if (!ts) return `<span class="muted">Not rehearsed yet</span>`;
  const stale = Date.now() - ts > 7 * DAY;
  return `<span class="${stale ? "stale" : "muted"}">Rehearsed ${ago(ts)}</span>`;
}
const dueChip = (n) => (n ? `<span class="chip due">${n} due</span>` : "");
const initials = (s) => s.split(/\s+/).filter((w) => /^[A-Za-zÄÖÜäöü]/.test(w) && !/^(and|und|of)$/i.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

function studyBtns(filter, small = false) {
  const f = esc(JSON.stringify(filter));
  return `<button data-study="${f}" data-mode="due" class="btn dark${small ? " sm" : ""}">Study</button>
          <button data-study="${f}" data-mode="all" class="btn${small ? " sm" : ""}">Cram</button>`;
}

function heatmap() {
  const weeks = 17, today = new Date(); today.setHours(0, 0, 0, 0);
  // columns are weeks starting Monday; the last column contains today
  const start = new Date(today);
  const offset = (today.getDay() + 6) % 7; // 0 = Monday
  start.setDate(today.getDate() - ((weeks - 1) * 7 + offset));
  const days = progress.days || {};
  let cells = "";
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    if (d > today) { cells += `<i class="h future"></i>`; continue; }
    const n = days[dayKey(d)] || 0;
    const lv = n === 0 ? 0 : n < 10 ? 1 : n < 25 ? 2 : n < 50 ? 3 : 4;
    cells += `<i class="h l${lv}" title="${d.toLocaleDateString()}: ${n} review${n === 1 ? "" : "s"}"></i>`;
  }
  let streak = 0;
  const d = new Date(today);
  if (!days[dayKey(d)]) d.setDate(d.getDate() - 1);
  while (days[dayKey(d)]) { streak++; d.setDate(d.getDate() - 1); }
  const todayN = days[dayKey()] || 0;
  return `<div class="activity">
    <div class="activity-head">
      <div><div class="k">Streak</div><div class="v">${streak}<small> day${streak === 1 ? "" : "s"}</small></div></div>
      <div><div class="k">Today</div><div class="v">${todayN}<small> review${todayN === 1 ? "" : "s"}</small></div></div>
    </div>
    <div class="heat">${cells}</div>
    <div class="heat-legend"><span>${weeks} weeks</span><span>Less <i class="h l0"></i><i class="h l1"></i><i class="h l2"></i><i class="h l3"></i><i class="h l4"></i> More</span></div>
  </div>`;
}

function renderHome() {
  show("home");
  const all = counts(data.cards);
  const decks = groupBy(data.cards, "deck");
  const sessionSize = all.due + Math.min(all.fresh, NEW_PER_SESSION);
  const headline = !data.cards.length ? "No cards yet."
    : all.due ? `${all.due} card${all.due === 1 ? "" : "s"} due today.`
    : all.fresh ? "Nothing due. Learn something new." : "All caught up.";
  const date = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

  $("#summary").innerHTML = `
    <div class="hero">
      <div class="hero-main">
        <div class="eyebrow">${esc(date)}</div>
        <h1>${headline}</h1>
        <p class="lede">${all.last ? `Last rehearsal ${ago(all.last)}.` : "You haven't rehearsed yet."}
          ${all.total} cards across ${decks.size} deck${decks.size === 1 ? "" : "s"}.</p>
        ${sessionSize ? `<button class="btn dark lg" data-study='{"all":true}' data-mode="due">Start today's session <span class="pill">${sessionSize}</span></button>` : ""}
      </div>
      ${heatmap()}
    </div>
    <div class="stats">
      <div class="stat"><div class="l"><i style="background:var(--due)"></i>Due</div><div class="v">${all.due}</div></div>
      <div class="stat"><div class="l"><i style="background:var(--new)"></i>New</div><div class="v">${all.fresh}</div></div>
      <div class="stat"><div class="l"><i style="background:var(--learning)"></i>Learning</div><div class="v">${all.learning}</div></div>
      <div class="stat"><div class="l"><i style="background:var(--known)"></i>Known</div><div class="v">${all.known}</div></div>
    </div>`;

  const el = $("#decks");
  if (!data.cards.length) {
    el.innerHTML = `<p class="lede">Finish a chapter and ask Claude to make cards, then run <code>scripts/publish.sh</code>.</p>`;
    return;
  }
  el.innerHTML = renderTopics() + `
    <section class="group">
      <div class="section-head"><h2>Decks</h2><span class="muted">${decks.size} decks · ${all.total} cards</span></div>
      <div class="grid">${[...decks].map(([deck, cards], i) => deckTile(deck, cards, DECK_COLORS[i % DECK_COLORS.length])).join("")}</div>
    </section>`;
}
function deckTile(deck, cards, color) {
  const c = counts(cards);
  const chapters = [...groupBy(cards, "chapter")];
  return `<article class="tile" style="--c:${color}">
    <div class="tile-top">
      <span class="badge">${esc(initials(deck) || deck[0])}</span>
      <div class="tile-title"><h3>${esc(deck)}</h3><div class="muted small">${chapters.length} chapter${chapters.length === 1 ? "" : "s"} · ${c.total} cards</div></div>
      ${dueChip(c.due)}
    </div>
    ${bar(c)}
    <div class="legend"><span><i class="k"></i>${c.known} known</span><span><i class="l"></i>${c.learning} learning</span><span><i class="n"></i>${c.fresh} new</span></div>
    <div class="tile-foot"><span class="small">${lastText(c.last)}</span><div class="btns">${studyBtns({ deck })}</div></div>
    <details class="chapters"><summary>Chapters</summary>
      ${chapters.map(([ch, chCards]) => {
        const cc = counts(chCards);
        return `<div class="ch">
          <div class="ch-main"><div class="ch-name">${esc(ch)}</div>${bar(cc, "thin")}<div class="small">${lastText(cc.last)}${chCards[0].source ? ` · <span class="muted">${esc(chCards[0].source)}</span>` : ""}</div></div>
          <div class="ch-side">${dueChip(cc.due)}${studyBtns({ deck, chapter: ch }, true)}</div>
        </div>`;
      }).join("")}
    </details>
  </article>`;
}
const topicName = (t) => { const s = t.replace(/[-_/]+/g, " "); return s[0].toUpperCase() + s.slice(1); };
const matches = (c, f) => f.all ? true : f.topic
  ? (c.topics || []).includes(f.topic)
  : c.deck === f.deck && (!f.chapter || c.chapter === f.chapter);
function renderTopics() {
  const byTopic = new Map();
  for (const c of data.cards) for (const t of c.topics || []) {
    if (!byTopic.has(t)) byTopic.set(t, []);
    byTopic.get(t).push(c);
  }
  if (!byTopic.size) return "";
  const tiles = [...byTopic].sort((a, b) => b[1].length - a[1].length).map(([t, cards]) => {
    const c = counts(cards);
    const decks = [...new Set(cards.map((x) => x.deck))];
    return `<article class="tile topic" style="--c:${TOPIC_COLORS[t] || hashColor(t)}">
      <div class="tile-top"><span class="dot"></span><div class="tile-title"><h3>${esc(topicName(t))}</h3>
        <div class="muted small">${c.total} cards · ${decks.length} deck${decks.length === 1 ? "" : "s"}</div></div>${dueChip(c.due)}</div>
      ${bar(c)}
      <div class="tile-foot"><span class="small">${lastText(c.last)}</span><div class="btns">${studyBtns({ topic: t }, true)}</div></div>
    </article>`;
  }).join("");
  return `<section class="group">
    <div class="section-head"><h2>Topics</h2><span class="muted">One subject across every deck</span></div>
    <div class="grid three">${tiles}</div></section>`;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-study]");
  if (b) startSession(JSON.parse(b.dataset.study), b.dataset.mode);
});

/* ---------- Study session ---------- */
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function startSession(filter, mode) {
  let cards = data.cards.filter((c) => matches(c, filter));
  const label = filter.all ? "today" : filter.topic ? topicName(filter.topic) : filter.chapter || filter.deck;
  if (mode === "due") {
    const now = Date.now();
    const due = cards.filter((c) => isDue(c, now)).sort((a, b) => progress.cards[a.id].due - progress.cards[b.id].due);
    const fresh = shuffle(cards.filter(isNew));
    cards = [...due, ...(filter.all ? fresh.slice(0, NEW_PER_SESSION) : fresh)];
    if (!cards.length) { alertInline(`Nothing due in ${label}. Use "Cram all" to review anyway.`); return; }
  } else shuffle(cards);
  session = { title: filter.all ? "Today's session" : filter.topic ? `Topic · ${label}` : filter.chapter ? `${filter.deck} · ${filter.chapter}` : filter.deck, queue: cards.slice(), total: cards.length, done: 0, reviewed: 0, again: 0 };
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
  $("#card-meta").textContent = `${/^(Topic|Today)/.test(session.title) ? `${c.deck} · ` : ""}${c.chapter} · ${c.type}${st ? ` · last seen ${ago(st.last)}` : " · new"}`;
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
  progress.days = progress.days || {};
  progress.days[dayKey()] = (progress.days[dayKey()] || 0) + 1;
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
