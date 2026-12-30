# Mipham Code Desktop

A native desktop window over the Mipham Code daemon — benchmarked against the layouts of
Claude Code Desktop and DeepSeek Harness Desktop, built with Electron + React + Vite.

The renderer never talks to the daemon directly. The Electron main process owns the
connection (HTTP + WebSocket), reads `~/.mipham/daemon.port` / `daemon.token`, and exposes a
narrow IPC surface through `preload.cjs`. This keeps the bearer token out of the renderer
and avoids daemon Origin restrictions (file:// / localhost dev server).

## Layout

| Surface           | What it does                                                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Sidebar           | Brand, New session, session search, session list (status / workspace / model), daemon status                                 |
| Topbar            | Session title, workspace chip, **Agent Mode / Chat** switch, permission policy selector, provider / model chip               |
| Timeline          | User + assistant bubbles, collapsible tool cards (input / result / error), inline permission cards, errors                   |
| Composer          | Auto-growing textarea, mode hint, Enter to send, Shift+Enter newline, Stop while streaming                                   |
| Inspector         | **Context** (token meter, session metadata, usage buckets, workspace), **Agents** (daemon agents), **Activity** (tool calls) |
| New session modal | Name, trusted workspace picker (adds via daemon trust API), provider + model from `/api/v1/config`                           |

Agent Mode is the default; **Chat** maps to the daemon `plan` permission mode (read-only).
Risky tool calls in Agent Mode arrive as permission cards (Allow once / Always allow / Deny)
over the attach WebSocket instead of being silently denied.

## Daemon APIs used

- `GET /api/v1/health`, `GET /api/v1/config` (sanitized provider/model list), `GET/DELETE /api/v1/sessions`
- `POST /api/v1/sessions`, `GET /api/v1/sessions/:id`, `GET /api/v1/sessions/:id/messages`
- `GET /api/v1/agents?session=<id>`
- `GET/POST /api/v1/workspaces` (trusted workspace list / add)
- WS `ws://127.0.0.1:<port>/api/v1/sessions/:id/stream?token=…`
  - client → daemon: `prompt`, `interrupt`, `set_mode`, `permission_response`
  - daemon → client: `session_state`, `text`, `tool_use`, `tool_result`, `permission_request`, `usage`, `stats`, `mode`, `done`, `error`, `agent_lifecycle`, `task_notification`, `ws_closed`

## Run

```bash
pnpm --filter @mipham/desktop build      # build renderer into dist/
pnpm --filter @mipham/desktop start      # needs an Electron binary installed
pnpm --filter @mipham/desktop dev        # Vite dev server + Electron
```

In a source checkout the app finds `apps/cli/bin/mipham.ts` and starts the daemon with
`bun run … daemon start` if it is not already running. Set `MIPHAM_BIN` to point at a
compiled `mipham` binary instead. `MIPHAM_HOME` overrides `~/.mipham`.

> Electron's postinstall downloads its platform binary from GitHub. If pnpm skipped the
> postinstall script, run `node apps/desktop/node_modules/electron/install.js` once
> (optionally with `ELECTRON_MIRROR=…`).

## Packaging (next step)

The desktop package is not yet part of `release.yml`. The existing `infrastructure/macos`
DMG pipeline and Windows binary job can be extended with an Electron packaging step
(`electron-builder` or `@electron/packager`) while keeping the current launcher `.app`.
