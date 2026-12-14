---
name: mac-automation
description: Automate macOS desktop apps safely with AppleScript, JXA, and macctl. Use when the user asks to read, inspect, or control native Mac apps (Finder, Notes, Mail, Calendar, Reminders, Safari, Chrome, Ghostty, Things, System Events), inspect a Mac app scripting dictionary (sdef), or send a macOS notification. Do not use for web-app browser testing with Playwright or non-macOS scripts.
---

# macOS Automation with `macctl` and AppleScript

Follow this workflow whenever automating a macOS app:

1. **Discover before writing.** Run `macctl apps --scriptable --json` to confirm the app has a static `.sdef`, then run `macctl sdef "<App>"` (add `--suite "<Suite>"` for large dictionaries like Finder, Mail, or System Events). Never guess property or command names.
2. **Prefer dictionaries over UI scripting.** Only fall back to `System Events` Accessibility scripting when the app has no CLI, no HTTP API, and no `.sdef`.
3. **Never interpolate untrusted text into script source.** Write scripts with `on run argv` (AppleScript) or `function run(argv)` (JXA) and forward values after `--` with `macctl run`. Inside `do shell script`, wrap every variable with `quoted form of`.
4. **Compile-check before running — it catches syntax, not vocabulary.** Validate every generated script with `macctl check <file> --json` or `macctl run <file> --dry-run --json`; `-2741` and unknown commands fail there. An unknown *property* still compiles, so pair the check with a `sdef` read and a read-back of the result.
5. **Always bound the run.** `macctl run … --timeout 20` (default 60s, exit 124) plus the `hint` field turns a blocked Automation prompt or app modal into a reportable error instead of a hang. A `timedOut: true` result means a dialog is waiting: stop and tell the user, never raise the timeout and retry.
6. **Stay quiet and read-only first.** Check `if application "<App>" is running` when you do not want to launch an app, and never call `activate` unless the user asked to bring the app to the front.
7. **Confirm destructive or outbound actions.** Draft emails instead of sending them. Ask the user before deleting notes, reminders, calendar events, files, or clicking destructive UI buttons.
8. **Return structured JSON.** Prefer JXA (`--jxa`) with `JSON.stringify()` when the dictionary behaves cleanly, or AppleScriptObjC `NSJSONSerialization` (pipe-escaping reserved keys like `|items|`, `|name|`, `|id|`) when native AppleScript is more reliable.
