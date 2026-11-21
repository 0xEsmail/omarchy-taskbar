#!/bin/bash
# Install or update Taskbar from this folder. Safe to re-run after edits.
# Remove with: omarchy plugin remove 0xesmail.taskbar
set -euo pipefail

[[ $# -eq 0 ]] || { echo "usage: $0" >&2; exit 2; }

ID="0xesmail.taskbar"
FILES=(manifest.json Taskbar.qml TaskbarModel.js README.md LICENSE)

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGINS="$HOME/.config/omarchy/plugins"
DEST="$PLUGINS/$ID"
CONFIG="$HOME/.config/omarchy/shell.json"

command -v jq >/dev/null || { echo "error: jq is required" >&2; exit 1; }

in_layout() {
  [[ -f $CONFIG ]] && jq -e --arg id "$1" '
    [.bar.layout // {} | .[]? | .[]? | if type == "object" then .id else . end] | index($id)
  ' "$CONFIG" >/dev/null 2>&1
}

mkdir -p "$PLUGINS"
[[ -L $DEST ]] && rm "$DEST"
mkdir -p "$DEST/i18n"
for file in "${FILES[@]}"; do cp "$SRC/$file" "$DEST/"; done
cp "$SRC"/i18n/*.json "$DEST/i18n/"
echo "Copied Taskbar to $DEST"

# The shell doesn't reload a changed bar widget's code, so restart it.
if in_layout "$ID"; then
  echo "Restarting the shell to load the new files."
  omarchy restart shell
  exit 0
fi

omarchy-shell shell rescanPlugins >/dev/null
for _ in $(seq 20); do
  omarchy plugin list --json 2>/dev/null | jq -e --arg id "$ID" 'any(.[]; .id == $id)' >/dev/null && break
  sleep 0.5
done

if in_layout "omarchy.workspaces"; then
  omarchy plugin enable "$ID" --after omarchy.workspaces
else
  omarchy plugin enable "$ID"
fi

pins=$(jq -c '.dock.pinned // []' "$CONFIG" 2>/dev/null || echo '[]')
if [[ $pins != "[]" ]]; then
  omarchy bar set "$ID" pinned "$pins" --json >/dev/null
  echo "Pinned your dock's apps: $pins"
fi

echo "Done. Right-click the ⊞ button for Taskbar settings."
