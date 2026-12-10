#!/usr/bin/env node
// Scans the vault for flashcard files and writes docs/cards.json.
// Card syntax (see Instructions/README.MD):
//   Basic:      Question::Answer
//   Multi-line: question lines, a line with only "?", answer lines
//   Cloze:      text with ==hidden term== (one card per ==...==)
// Files start with frontmatter (deck, chapter, source, created) and a #flashcards/<deck> tag.
// Cards are separated by blank lines.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function loadEnv() {
  const env = { ...process.env };
  const file = path.join(ROOT, ".env");
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && !(m[1] in process.env)) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  return env;
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".md")) out.push(p);
  }
  return out;
}

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+)\s*:\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  return { meta, body: text.slice(m[0].length) };
}

const hash = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 12);
const TAG_LINE = /^\s*(#[\w\-/]+\s*)+$/;
const HEADING = /^\s*#{1,6}\s/;

function parseFile(file, vault) {
  const raw = fs.readFileSync(file, "utf8");
  const tag = raw.match(/#flashcards\/([\w\-/]+)/);
  if (!tag) return null;
  const { meta, body } = parseFrontmatter(raw);
  const rel = path.relative(vault, file);
  const deck = meta.deck || tag[1].replace(/[-_]/g, " ");
  const chapter = meta.chapter || path.basename(file, ".md");
  const source = (meta.source || "").replace(/^\[\[|\]\]$/g, "").split("|")[0];
  const fileBase = { deck, chapter, source, file: rel };
  const cards = [];
  const warnings = [];

  const blocks = body.split(/\r?\n\s*\r?\n/);
  for (const block of blocks) {
    // Optional cross-deck topics: a tag-only line such as "#topic/oil" inside the card.
    const topics = [...new Set(block.split(/\r?\n/).filter((l) => TAG_LINE.test(l))
      .flatMap((l) => [...l.matchAll(/#topic\/([\w\-/]+)/g)].map((m) => m[1])))];
    const base = { ...fileBase, ...(topics.length ? { topics } : {}) };
    const lines = block.split(/\r?\n/).filter((l) => !TAG_LINE.test(l) && !HEADING.test(l));
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (!lines.length) continue;
    const text = lines.join("\n");
    const qIdx = lines.findIndex((l) => l.trim() === "?");

    if (qIdx > 0) {
      const front = lines.slice(0, qIdx).join("\n").trim();
      const back = lines.slice(qIdx + 1).join("\n").trim();
      cards.push({ id: hash(`${deck}|${front}`), type: "multiline", front, back, ...base });
    } else if (text.includes("::")) {
      const i = text.indexOf("::");
      const front = text.slice(0, i).trim();
      const back = text.slice(i + 2).trim();
      cards.push({ id: hash(`${deck}|${front}`), type: "basic", front, back, ...base });
    } else if (/==[^=]+==/.test(text)) {
      const n = (text.match(/==[^=]+==/g) || []).length;
      for (let k = 0; k < n; k++) {
        cards.push({ id: hash(`${deck}|${text}|${k}`), type: "cloze", text, cloze: k, ...base });
      }
    } else {
      warnings.push(`${rel}: skipped block (no card syntax): "${text.slice(0, 60)}${text.length > 60 ? "…" : ""}"`);
    }
  }
  return { cards, warnings, meta: { ...fileBase, created: meta.created || "" } };
}

const env = loadEnv();
const vault = env.VAULT_PATH;
if (!vault || !fs.existsSync(vault)) {
  console.error(`VAULT_PATH not set or missing: ${vault}. Set it in .env`);
  process.exit(1);
}
const scanRoot = env.FLASHCARDS_DIR ? path.join(vault, env.FLASHCARDS_DIR) : vault;
const files = fs.existsSync(scanRoot) ? walk(scanRoot) : [];

const cards = [];
const fileMeta = [];
const warnings = [];
const seen = new Map();
for (const f of files.sort()) {
  const r = parseFile(f, vault);
  if (!r) continue;
  fileMeta.push(r.meta);
  warnings.push(...r.warnings);
  for (const c of r.cards) {
    if (seen.has(c.id)) {
      warnings.push(`${c.file}: duplicate card (also in ${seen.get(c.id)}): "${(c.front || c.text).slice(0, 60)}"`);
      continue;
    }
    seen.set(c.id, c.file);
    cards.push(c);
  }
}

const out = { generatedAt: new Date().toISOString(), files: fileMeta, cards };
fs.writeFileSync(path.join(ROOT, "docs", "cards.json"), JSON.stringify(out, null, 1));

const byType = cards.reduce((a, c) => ((a[c.type] = (a[c.type] || 0) + 1), a), {});
const decks = new Set(cards.map((c) => c.deck));
const topics = cards.flatMap((c) => c.topics || []).reduce((a, t) => ((a[t] = (a[t] || 0) + 1), a), {});
console.log(`Built docs/cards.json: ${cards.length} cards in ${decks.size} deck(s) from ${fileMeta.length} file(s)`, byType);
if (Object.keys(topics).length) console.log("Topics:", topics);
for (const w of warnings) console.warn("warning:", w);
