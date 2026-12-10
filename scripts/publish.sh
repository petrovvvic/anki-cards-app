#!/usr/bin/env bash
# Rebuild docs/cards.json from the vault, commit and push so GitHub Pages updates.
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/build.mjs
if git diff --quiet -- docs/cards.json && git diff --cached --quiet -- docs/cards.json; then
  echo "No card changes to publish."
  exit 0
fi
git add docs/cards.json
git commit -m "${1:-Update flashcards}"
git push
