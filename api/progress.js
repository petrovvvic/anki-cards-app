// Rehearsal progress, stored as one JSON document in a private Vercel Blob store.
// GET  /api/progress  -> { cards, days, updatedAt }
// PUT  /api/progress  -> merges the sent progress into the stored one and returns the result.
// Merging never deletes: per card the most recent review wins, per day the higher count wins.
import { get, put, BlobPreconditionFailedError } from "@vercel/blob";

const PATH = "progress.json";
const MAX_BODY = 2_000_000;
const EMPTY = { cards: {}, days: {}, updatedAt: 0 };

async function read() {
  const res = await get(PATH, { access: "private", useCache: false });
  if (!res || res.statusCode !== 200) return { data: { ...EMPTY }, etag: null };
  const text = await new Response(res.stream).text();
  return { data: JSON.parse(text), etag: res.blob.etag };
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
function clean(input) {
  const out = { cards: {}, days: {} };
  for (const [id, s] of Object.entries(input?.cards || {})) {
    if (!/^[0-9a-f]{12}$/.test(id) || !s || typeof s !== "object") continue;
    const c = { due: num(s.due), ivl: num(s.ivl), ease: num(s.ease), reps: num(s.reps), lapses: num(s.lapses), last: num(s.last) };
    if (c.last === undefined || c.due === undefined) continue;
    out.cards[id] = c;
  }
  for (const [d, n] of Object.entries(input?.days || {})) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && num(n) !== undefined && n >= 0) out.days[d] = Math.floor(n);
  }
  return out;
}

function merge(a, b) {
  const cards = { ...(a.cards || {}) };
  for (const [id, s] of Object.entries(b.cards)) {
    if (!cards[id] || (s.last || 0) > (cards[id].last || 0)) cards[id] = s;
  }
  const days = { ...(a.days || {}) };
  for (const [d, n] of Object.entries(b.days)) days[d] = Math.max(days[d] || 0, n);
  return { cards, days, updatedAt: Date.now() };
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function GET() {
  try {
    return json((await read()).data);
  } catch (e) {
    console.error("progress GET failed", e);
    return json({ error: "Could not read progress" }, 500);
  }
}

export async function PUT(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error: "Too large" }, 413);
  let incoming;
  try { incoming = clean(JSON.parse(text)); } catch { return json({ error: "Invalid JSON" }, 400); }

  // Optimistic concurrency: retry if another device wrote in between.
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const { data, etag } = await read();
      const merged = merge(data, incoming);
      await put(PATH, JSON.stringify(merged), {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json",
        ...(etag ? { ifMatch: etag } : {}),
      });
      return json(merged);
    } catch (e) {
      if (e instanceof BlobPreconditionFailedError) continue;
      console.error("progress PUT failed", e);
      return json({ error: "Could not save progress" }, 500);
    }
  }
  return json({ error: "Conflict, try again" }, 409);
}
