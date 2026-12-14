# Flashcards

Spaced-repetition study page for flashcards generated from an Obsidian vault, hosted on Vercel.

- `scripts/build.mjs` parses flashcard Markdown files in the vault into `docs/cards.json`.
- `scripts/publish.sh` builds, commits and pushes (Vercel redeploys).
- `docs/` is the static site (no build step); `api/` holds the progress function.

## Making cards for a finished chapter

Double-click `Make Flashcards.command` (or drag it to the Dock), type the chapter, e.g. `Corporate Finance: Chapter 3 Hurdle Rate`, and press Enter. It opens Claude Code in this folder with access to the vault and runs `/cards`, which writes the cards and publishes them. Inside any Claude Code session here you can also type `/cards <course>: <chapter>`.

## Hosting and rehearsal tracking

Hosted on Vercel, deployed from `main`. `docs/` is the static site; `api/progress.js` is a Vercel Function that keeps review history (last rehearsal, due date, interval per card, reviews per day) in a private Vercel Blob store, so it syncs across devices with no setup. The browser keeps a local copy and uploads anything made offline.

## Setup

```
cp .env.example .env    # set VAULT_PATH
npm install
node scripts/build.mjs
```

## Card syntax

| Type | Syntax |
|---|---|
| Basic | `Question::Answer` |
| Multi-line | question, a line with only `?`, answer |
| Cloze | `Text with ==hidden term==` (one card per hidden term) |

Keys while studying: `Space` shows the answer, `1`–`4` rate it (Again / Hard / Good / Easy).
