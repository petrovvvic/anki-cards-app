# Flashcards

Spaced-repetition study page for flashcards generated from an Obsidian vault, hosted on GitHub Pages.

- `scripts/build.mjs` parses flashcard Markdown files in the vault into `docs/cards.json`.
- `scripts/publish.sh` builds, commits and pushes.
- `docs/` is the static site (no build step, no dependencies).

## Tracking rehearsals on a static site

Each review stores `last` (when you rehearsed), `due`, interval and ease per card. The page shows the last rehearsal per deck and chapter and flags anything not rehearsed in 7+ days.

Progress is always saved in the browser. To sync it across devices, open **Settings** on the page and add a
[fine-grained token](https://github.com/settings/personal-access-tokens/new) limited to this repository with
**Contents: Read and write**. The page then commits `progress.json` to the `progress` branch. That branch is separate from the site, so a review never triggers a Pages rebuild.

## Setup

```
cp .env.example .env    # set VAULT_PATH
node scripts/build.mjs
```

GitHub Pages: Settings → Pages → Deploy from branch `main`, folder `/docs`.

## Card syntax

| Type | Syntax |
|---|---|
| Basic | `Question::Answer` |
| Multi-line | question, a line with only `?`, answer |
| Cloze | `Text with ==hidden term==` (one card per hidden term) |

Keys while studying: `Space` shows the answer, `1`–`4` rate it (Again / Hard / Good / Easy).
