# health-dashboard MCP server

A local [MCP](https://modelcontextprotocol.io) server that gives Claude Code
tools to read and write your Strava workouts, health incidents/logs, lab
results, exercise library, and workout programs — by calling this repo's
existing `/api/*` Netlify Functions over HTTP.

It's a local-only (stdio) server. It authenticates with a
[clang-auth](https://auth.clintonlangosch.com) API key, the same way the
other clintonlangosch.com apps' MCP servers do. See [How auth works](#how-auth-works).

## Setup

1. Install dependencies from the repo root (this package is an npm workspace):
   ```
   npm install
   ```
2. Create an API key at
   <https://auth.clintonlangosch.com/keys?app=health>. Tick no roles: any
   `health` grant is enough. The `ca_key_…` is shown once.
3. Copy `.env.example` to `.env` and set `CLANG_AUTH_API_KEY` to the key.
   The URLs default to production; see [Configuration](#configuration).
4. Build it:
   ```
   npm run build
   ```
5. From the repo root, `.mcp.json` already registers this server with Claude
   Code as `health-dashboard`. Restart Claude Code (or run `/mcp`) in this
   project and it should connect and list its tools.

## Configuration

Set in `mcp-server/.env`, loaded from there whatever the working directory.

| Variable | Default | Notes |
|---|---|---|
| `CLANG_AUTH_API_KEY` | none (required) | `ca_key_…` for the `health` app. Without it the server still starts, and every tool call explains how to get one. |
| `API_BASE_URL` | `https://health.clintonlangosch.com/api` | Include the `/api` prefix. Local: `http://health.localtest.me:8888/api` (`netlify dev`). |
| `AUTH_BASE_URL` | `https://auth.clintonlangosch.com` | Local: `http://auth.localtest.me:4000`. |

For local development, create the key in your **local** clang-auth
(`http://auth.localtest.me:4000/keys?app=health`, signed in as a user with a
`health` grant) and set both URLs to the local values. A key only works
against the clang-auth that issued it: a local key sent to production is
rejected with `API_KEY_REJECTED`.

## How auth works

1. On the first tool call, `src/auth.ts` exchanges the key at
   `<AUTH_BASE_URL>/api/token` for a 15-minute access token (an ES256 JWT
   with `amr: ["api_key"]`).
2. Requests send the token as `Authorization: Bearer`. The API verifies it
   like the browser's `ca_access` cookie: same signature check, same
   `health` grant rule.
3. The token is kept in memory only. It's re-exchanged about 60 seconds
   before it expires, and once more if the API answers `401`.

Bearer requests can read and write but can't `DELETE` (the API answers
`403`); deletes stay in the web UI.

**Revoking access:** revoke the key on `/keys`, remove your `health` grant,
or disable the user in clang-auth. It takes effect within 15 minutes, with no
Netlify change or redeploy. Then tool calls return `API_KEY_REJECTED`: create
a new key, put it in `.env` and reconnect with `/mcp`.

`src/auth.ts` is ported from clang-auth's
`examples/node-app/src/api-key-client.ts` (integration guide §8). Keep the
two in step if that contract changes.

## Development

- `npm run dev` — run directly from TypeScript source with `tsx` (useful for
  quick local testing; rebuild+restart Claude Code to pick up changes since
  `.mcp.json` runs the compiled `dist/index.js`).
- `npm run build` — compile to `dist/`.
- `npm test` — the `node:test` suite in `test/` (key exchange and API client).
- `npm run typecheck` — source and tests.

## Tools

| Area | Tool | API endpoint |
|---|---|---|
| Incidents | `search_incidents` | `GET /incidents-search` |
| | `query_incidents` | `GET /incidents-query` |
| | `create_incident` | `POST /incidents-create` |
| | `update_incident` | `PATCH /incidents-update` |
| | `add_pain_intensity_reading` | `GET /incidents-query`, then `PATCH /incidents-update` |
| Health logs | `search_health_logs` | `GET /health-logs-search` |
| | `query_health_logs` | `GET /health-logs-query` |
| | `create_health_log` | `POST /health-logs-create` (plus a pain reading if `pain_intensity` is set) |
| | `update_health_log` | `PATCH /health-logs-update` |
| | `get_health_log_autocomplete_values` | `GET /health-logs-autocomplete` |
| Lab results | `query_lab_results` | `GET /lab-results-query` |
| | `get_lab_trends` | `GET /lab-results-trends` |
| | `create_lab_result` | `POST /lab-results-create` |
| | `update_lab_result` | `PATCH /lab-results-update` |
| Fitness goals | `query_fitness_goals` | `GET /fitness-goals` |
| | `create_fitness_goal` | `POST /fitness-goals` |
| | `update_fitness_goal` | `PATCH /fitness-goals` |
| Workouts | `search_workouts` | `GET /strava-workouts-search` or `GET /strava-workouts` |
| | `get_workout_types` | `GET /strava-workout-types` |
| | `sync_strava_workouts` | `POST /strava-sync` |
| Exercises | `search_exercises` | `GET /exercises` |
| | `add_exercise` / `bulk_add_exercises` | `POST /exercises` |
| | `update_exercise` | `PATCH /exercises` |
| Workout programs | `list_workout_programs` / `get_workout_program` | `GET /workout-programs` |
| | `create_workout_program` | `POST /workout-programs` |
| | `update_workout_program` | `PATCH /workout-programs` |
| Stats | `get_health_stats` | `GET /ai-chat-stats` |

### Pain readings

The API only replaces an incident's whole `painIntensityOverTime` array, so
`add_pain_intensity_reading` (and `create_health_log` with `pain_intensity`)
reads the incident, appends the reading and writes the array back, the same
way the web UI's pain level form does. Two writes to the same incident at
the same moment can drop a reading.

### Not exposed

These endpoints intentionally have no tool:

- `DELETE /exercises`, `DELETE /workout-programs`, `DELETE /fitness-goals`:
  these permanently delete records, so deletes stay in the web UI.
- `me`, `strava-oauth`: browser sign-in and OAuth endpoints, not data
  actions. Bearer requests can't `DELETE` at all (the API refuses them).

## Adding a tool

Each domain has its own file under `src/tools/`. A tool is a thin wrapper: a
zod input shape describing its arguments, and a handler that calls
`apiClient.get/post/patch/delete` against the corresponding `/api/*` endpoint
in `web/netlify/functions/`. Register new tool files in `src/index.ts`, and
add the tool to the table above.
