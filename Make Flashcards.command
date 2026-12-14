#!/bin/zsh
# Double-click (or drag to the Dock) to start a flashcard session without VS Code.
cd "$(dirname "$0")"
source .env
echo "Which chapter did you finish? (e.g. Corporate Finance: Chapter 3 Hurdle Rate)"
echo "Leave empty to just open Claude in this project."
read "chapter?> "
if [[ -n "$chapter" ]]; then
  exec ~/.local/bin/claude --add-dir "$VAULT_PATH" "/cards $chapter"
else
  exec ~/.local/bin/claude --add-dir "$VAULT_PATH"
fi
