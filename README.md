# macctl

A tiny, zero-dependency Node.js CLI for inspecting macOS AppleScript dictionaries (`.sdef`) safely and running AppleScript or JXA with strict `argv` forwarding.

Built as the companion tool for [The AppleScript Handbook](https://flaviocopes.com/applescript/) and the free [AppleScript Handbook PDF/EPUB](https://flaviocopes.com/ebooks/applescript-handbook/).

## Install

Clone and symlink into `~/.local/bin`:

```bash
git clone https://github.com/flaviocopes/macctl.git ~/dev/macctl
chmod +x ~/dev/macctl/macctl.mjs
ln -sf ~/dev/macctl/macctl.mjs ~/.local/bin/macctl
```

Optional: install the companion Agent Skill (`SKILL.md`) for Claude Code, Codex, Grok Build, and Antigravity:

```bash
mkdir -p ~/.agents/skills/mac-automation
cp ~/dev/macctl/SKILL.md ~/.agents/skills/mac-automation/SKILL.md
```

## Commands

```bash
# List installed scriptable Mac apps without launching them
macctl apps --scriptable --json

# Summarize an app's scripting dictionary (~90% smaller than raw sdef XML)
macctl sdef Notes
macctl sdef Ghostty --suite "Ghostty Suite"

# Validate syntax and dictionary parameters via osacompile without sending Apple Events
macctl check script.applescript --json

# Run AppleScript or JXA with safe argv passing and JSON timing output
macctl run script.applescript --json -- "arg 1" "arg 2"
macctl run script.js --jxa --json -- "arg 1"

# Dry-run compile check before executing
macctl run script.applescript --dry-run --json

# Send a native macOS notification safely
macctl notify "Tests passed" --title "Agent"

# Self-describing agent manifest
macctl capabilities --json
```

## Why?

- Reading `Contents/Info.plist` (`NSAppleScriptEnabled` + `OSAScriptingDefinition`) before touching `sdef` avoids accidentally launching or hanging on dynamic-only apps like Firefox.
- Compact `.sdef` summaries shrink raw XML by 86%–94.5% (`System Events` drops from 111 KB to 11 KB; `Notes` from 8.5 KB to 740 bytes), saving agent context.
- `macctl check` runs `osacompile` to a temp file so syntax and dictionary parameter mistakes fail before a single Apple Event fires.
- `macctl run` handles `osascript`'s file-vs-`-e` `--` separator rule and keeps all user inputs out of script source.
