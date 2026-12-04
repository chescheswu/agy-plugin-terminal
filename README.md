# Antigravity Terminal Plugin (`agy-plugin-terminal`)

A native full-page **interactive terminal** plugin for **Google Antigravity (AGY)**, built as a self-contained MCP App with a `global` sidebar entry.

## Features

- **Real PTY, multi-tab** — drives `zsh` (or any shell) through a Python `pty` helper with full TUI support, ANSI colors, resize, and 256 KiB scrollback replay per tab. Tabs keep running in the background.
- **2/3 + 1/3 split layout** — draggable divider (45%–80%), `⌘B` collapse, auto-collapse below 900 px.
- **Companion panel** with four tabs:
  - **Prompt** — multi-line drafts, reusable snippets, recent shell history (`history.jsonl`).
  - **Files** — follows the active tab's live `cwd`; all / recent / git-changed filters, safe read-only preview, one-click path insert (`@relative/path` in CodeBuddy mode), File/Diff view, Reveal in Finder.
  - **Sessions** — live `codebuddy ps` process list, background logs, stop, and one-click `-r` resume.
  - **Notes** — auto-saved scratchpad.
- **Context-aware Commands** — detects whether the shell is plain `zsh` or an interactive CodeBuddy session (including `codebuddy` started inside `zsh`) and suggests `git`, `npm` scripts, `/model`, `/compact`, `/clear`, `/permissions`, review/plan commands, plus every skill found in `~/.codebuddy/skills/`. Manual `Auto / Shell / CodeBuddy` override.
- **Native visual language** — Google Sans Flex / Google Sans Code, AGY underline tab navigation, host light/dark theme sync.
- **Terminal ergonomics** — `⌘F` search, `⌘+` / `⌘-` / `⌘0` font zoom (persisted), `⌘⇧N` save selection to Notes, `Interrupt (^C)` button.

## Requirements

- **Google Antigravity** with MCP Apps and `global` sidebar entrypoint support
- **Node.js >= 22**
- **Python 3** (stdlib only; `/usr/bin/python3` is used when present)
- **macOS** (the PTY helper relies on `pty`/`fcntl`)

## Quick Install

`dist/` ships pre-bundled, so cloning is enough:

```bash
git clone https://github.com/chescheswu/agy-plugin-terminal.git ~/.gemini/config/plugins/terminal
```

Antigravity discovers the plugin and adds **Terminal** under **Plugins** in the left sidebar.

## Development

```bash
npm install
npm run build     # builds dist/app.html and dist/server.mjs, copies pty_helper.py
npm run verify    # PTY, WebSocket bridge, and MCP stdio integration tests
```

## Privacy & Data Scope

- **Local only** — the terminal runs on `127.0.0.1`; the WebSocket bridge binds an ephemeral loopback port.
- **No telemetry, no external network requests.**
- Session buffers live in Antigravity's per-plugin data directory (`${PLUGIN_DATA}`).

## License

MIT
