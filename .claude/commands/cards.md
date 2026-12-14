---
description: Turn a finished chapter from the Obsidian vault into flashcards and publish them
argument-hint: <course>: <chapter>, e.g. Corporate Finance: Chapter 3 Hurdle Rate
---
The user has finished this chapter: $ARGUMENTS

Follow the "When the user says a chapter is done" steps in CLAUDE.md:

1. Read `Instructions/README.MD` and follow it exactly.
2. Find the chapter's notes in the vault (`VAULT_PATH` in `.env`), including images they embed and any problem sets or case studies for that chapter. If it is unclear which notes belong to the chapter, ask before writing cards.
3. Check what already exists under `Flashcards/` and keep the same structure, deck and tag. Tag cards with existing topics where they fit.
4. Write the cards, run `scripts/publish.sh "Add <deck> <chapter> cards"`, and fix any parser warnings.
5. Reply as the README asks: where the file is, card counts by type, and anything in the notes that looks wrong or incomplete.
