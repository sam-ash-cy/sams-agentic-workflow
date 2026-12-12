#!/usr/bin/env sh
# Install the plugin and the global files into ~/.claude (or $CLAUDE_CONFIG_DIR).
# --dry-run prints each step. Never overwrites: changed files are backed up first.
# bootstrap.ps1 does the same steps, in the same order (the "# step:" markers).
set -eu
here=$(cd "$(dirname "$0")" && pwd); dest="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"; sawhome="${SAW_HOME:-$HOME/.saw}"; dry=""; [ "${1:-}" = "--dry-run" ] && dry=1
step() { echo "+ $*"; [ -n "$dry" ] || "$@"; }
backup() { [ -f "$1" ] && step cp "$1" "$1.bak.$(date +%Y%m%d%H%M%S)" || true; }
step mkdir -p "$dest"

# step: fragment
if ! cmp -s "$here/global/CLAUDE.md" "$dest/saw-workflow.md"; then backup "$dest/saw-workflow.md"; step cp "$here/global/CLAUDE.md" "$dest/saw-workflow.md"; fi

# step: import
if ! grep -qx "@saw-workflow.md" "$dest/CLAUDE.md" 2>/dev/null; then backup "$dest/CLAUDE.md"; echo "+ append @saw-workflow.md to $dest/CLAUDE.md"; [ -n "$dry" ] || printf '\n@saw-workflow.md\n' >> "$dest/CLAUDE.md"; fi

# step: settings
if [ -f "$dest/settings.json" ]; then echo "kept: $dest/settings.json (merge the saw rules from global/settings.example.json by hand)"; else step cp "$here/global/settings.example.json" "$dest/settings.json"; fi

# step: config
# A commented ~/.saw/config.toml, only if there is none: every line is a default to change.
if [ -f "$sawhome/config.toml" ]; then echo "kept: $sawhome/config.toml"; else step mkdir -p "$sawhome"; step cp "$here/templates/global/config.toml" "$sawhome/config.toml"; fi

# step: plugins
# Last of the file steps: installing a plugin writes settings.json, which would stop the copy above.
# The marketplace, saw, the pinned mattpocock-skills and the three default mods.
if [ -z "${SAW_NO_PLUGIN:-}" ] && command -v claude >/dev/null 2>&1; then
  step claude plugin marketplace add "$here"
  step claude plugin install sams-agentic-workflow@sams-agentic-workflow
  for p in mattpocock-skills prompt-band dashboard-pane workflow-pane; do step claude plugin install "$p@sams-agentic-workflow" || echo "warn: $p not installed; saw still loads, only the features that use it are off"; done
else echo "skip: plugin install (claude not on PATH)"; fi

# step: trail
# Trail (code index) is required (plan 14 WP9). Installed only on the owner's yes; npm is the fallback.
if command -v trail >/dev/null 2>&1; then echo "ok: trail $(trail --version 2>/dev/null | head -n 1)"
else
  ans=""; if [ -z "$dry" ] && [ -t 0 ]; then printf "trail isn't installed. Install it with 'bun add -g @trailhq/trail-code'? [y/N] "; read -r ans || ans=""; fi
  case "$ans" in
    y|Y|yes) if command -v bun >/dev/null 2>&1; then step bun add -g @trailhq/trail-code; else step npm install -g @trailhq/trail-code --ignore-scripts; fi ;;
    *) echo "skip: trail not installed (required; later: bun add -g @trailhq/trail-code)" ;;
  esac
fi

# step: graft
# graft is trail's old name: the two must not both serve the same repo.
if command -v graft >/dev/null 2>&1; then echo "migrate: graft is installed; trail replaces it. In each repo run 'trail init --agents claude' (moves the MCP server and hooks), then remove the old global graft skill and 'bun remove -g @nanonets/graft'"; fi

# step: doctor
# One OK, or the list of what to fix.
if [ -z "$dry" ] && command -v bun >/dev/null 2>&1; then "$here/bin/saw" doctor || echo "saw doctor: fix the items above, then run it again"; else echo "+ $here/bin/saw doctor"; fi
