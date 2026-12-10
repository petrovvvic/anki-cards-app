# Flashcards app

When the user says a chapter is done (e.g. "Chapter 3 of Corporate Finance is done"):

1. Read `Instructions/README.MD` (gitignored, local only) and follow it exactly.
2. The vault path is `VAULT_PATH` in `.env`. Flashcard files go under `$VAULT_PATH/$FLASHCARDS_DIR` (default `Flashcards`).
3. Run `scripts/publish.sh "Add <deck> <chapter> cards"` to rebuild `docs/cards.json` and push. Fix any parser warnings it prints.
4. Reply as the README asks (where saved, card counts by type, issues found in the notes).

## Vault structure for flashcards (keep consistent)

```
Flashcards/<Area>/<Course>/<NN> <Chapter title>.md
e.g. Flashcards/Finance/Corporate Finance/02 The Objective in Decision Making.md
```

- Deck = course name (e.g. `Corporate Finance`); tag = `#flashcards/<course-kebab>` (e.g. `#flashcards/corporate-finance`).
- One file per chapter. `NN` is the chapter number, two digits.
- Before creating a new area/course folder, check what already exists under `Flashcards/`.

File template:

```markdown
---
deck: Corporate Finance
chapter: "02 The Objective in Decision Making"
source: "[[Corporate Finance - Main]]"
created: 2026-12-10
---
#flashcards/corporate-finance

What is the sole objective of the firm in corporate finance?::Maximise the value of the firm

Why does stock price maximisation need efficient markets?
?
- Price must reflect the value of decisions
- Otherwise managers optimise perception, not value

The ==hurdle rate== is the minimum acceptable return on an investment.
```

`source` may list one main note; put further sources in the card text only if needed.

### Topics (cross-deck links)

A card can carry topic tags on its own last line, e.g. `#topic/oil` or `#topic/oil #topic/natural-gas`. The app's "Topics" section studies one topic across all decks. Existing topics: `oil`, `natural-gas`, `coal`. When new cards touch an existing topic, tag them.

Cards that connect two areas (e.g. physical traits of a commodity ↔ its market behaviour) go in
`Flashcards/Connections/<Area A> and <Area B>/<NN> <Theme>.md` (deck e.g. `Energy and Markets`), and every one gets a topic tag.

## Parser (scripts/build.mjs)

- Cards are separated by blank lines; never put a blank line inside a card.
- Card ID = hash of deck + question text (cloze: full text + index). Editing a question resets its review history.

## App

- `docs/` is served by GitHub Pages. `docs/cards.json` is generated, don't edit by hand.
- Review history is stored in `progress.json` on the `progress` branch, written from the browser via the GitHub API (token in the browser's local storage). Don't touch that branch from scripts.
