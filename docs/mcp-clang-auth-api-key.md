# Plan: MCP server uses a clang-auth API key

Reference: clang-auth's `docs/integration-guide.md` §8 (in `~/Projects/service-clang-auth-claude`), and App Cooking's `mcp-server/` (`~/Projects/app-cooking`), which already works this way. This plan copies Cooking's pattern: exchange the key for a 15-minute access token, send it as `Authorization: Bearer`, and verify it on the API like a browser token.

## Status

Implemented, pending prod rollout (2026-12-16, `feat/mcp-clang-auth-api-key`). Local end-to-end checks passed 2026-12-16. Next: Rollout steps 3–5, then Cleanup. Supersedes decision D3 in [clang-auth-migration.md](clang-auth-migration.md).

## Goal

- The local MCP server (`mcp-server/`) authenticates with a **clang-auth API key** (`ca_key_…`), created at `https://auth.clintonlangosch.com/keys?app=health`.
- Remove the app's own key: `MCP_API_KEY_SHA256` in Netlify, `web/scripts/generate-mcp-key.mjs` and the `generate-mcp-key` npm scripts. The app no longer stores any secret for machine access.
- Revoking access works the same way as for every other app: revoke the key on `/keys`, remove the `health` grant, or disable the user. It takes effect within 15 minutes, with no Netlify change and no redeploy.
- Keep today's rules: MCP requests can read and write, but can't `DELETE`.

## Current state

- `mcp-server/src/apiClient.ts` sends a static `MCP_API_TOKEN` from `mcp-server/.env` as `Authorization: Bearer <key>` on every request.
- `web/lib/authenticate.ts`: any `Authorization` header takes the key path. It compares `sha256(key)` with `MCP_API_KEY_SHA256` in constant time, refuses `DELETE`, and returns `principal: { kind: "api-key" }`, which carries no identity. Cookie requests go through `resolveToken()` and the CSRF check.
- `web/netlify/functions/me.ts` answers `400 NOT_A_USER` for the key principal. No other function reads `principal`.
- `web/scripts/test/auth.test.ts` covers the key path (valid key GET/PATCH, wrong key, key `DELETE`, unset hash).
- Docs that describe the key: `README.md`, `mcp-server/README.md`, `mcp-server/.env.example`, `web/.env.example`, `.github/copilot-instructions.md` and D3 in `docs/clang-auth-migration.md`.
- clang-auth: `health` is registered in prod and your account has the grant. API keys are live in prod: `POST https://auth.clintonlangosch.com/api/token` without a key answers `401` (checked 2026-12-16).

## How it works after the change

```text
Claude Code ─ stdio ─▶ mcp-server
   1. POST auth.clintonlangosch.com/api/token   Authorization: Bearer ca_key_…
      ← { token: <ES256 JWT, apps: { health: [...] }, amr: ["api_key"]>, expires_in: 900 }
      (cached in memory, re-exchanged ~60 s before expiry or on a 401)
   2. health.clintonlangosch.com/api/*          Authorization: Bearer <JWT>

/api/* (authenticate()):
   Authorization: Bearer <JWT>, valid + health grant  → OK as that user (no DELETE, no CSRF check)
   Authorization present but invalid / malformed      → 401 (never falls back to the cookie)
   Cookie ca_access, valid + health grant             → OK (writes need same-origin Origin)
   otherwise                                          → 401 / 403
```

Both paths now end in the same `resolveToken()`: one verifier, one access rule (D2 of the migration plan, any role on `health`).

## Decisions

| # | Decision | Choice | Why |
|---|---|---|---|
| K1 | Token transport | The MCP server sends the **exchanged JWT** as `Authorization: Bearer`. The app never sees the `ca_key_…`. | That's the integration guide §8 contract and what Cooking does. The app needs no key table and no call to clang-auth. |
| K2 | Header precedence | A present `Authorization` header wins over the cookie. If it isn't a well-formed `Bearer <token>`, or the token doesn't verify, the answer is `401`, without trying the cookie. | Same as Cooking's `requestToken()`. A bad machine credential must fail loudly, not quietly turn into whoever's cookie happens to be there. |
| K3 | `DELETE` | Refused (`403`) for **every Bearer request**, as today. | Matches the MCP README rule that deletes stay in the web UI, and Cooking's `apiWriteDecision()`. Only the MCP server sends Bearer tokens. Checking `amr: ["api_key"]` instead would be equivalent today. Keying on the header is simpler and also covers a hand-made `curl` with a browser token. |
| K4 | CSRF | Bearer requests stay exempt from the same-origin check. | Browsers never attach `Authorization` on their own, and a cross-site page that sets it needs a CORS preflight the API doesn't allow. |
| K5 | Principal shape | `{ kind: "user", identity, via: "cookie" \| "bearer" }`. Drop the `api-key` kind. Add `amr?: string[]` to `AccessClaims` and `Identity` for logging. | MCP requests now have a real identity. No function needs to know more than "it's a user". |
| K6 | `/api/me` | Answer Bearer requests too (same body as for the cookie). | Lets the MCP server and `curl` check whose key it is. The `400 NOT_A_USER` branch goes away. |
| K7 | Key roles | Create the key with **no roles ticked**. | `health` access is "any grant". Admin adds nothing, and the key should carry the least it needs. |
| K8 | MCP config | `CLANG_AUTH_API_KEY` (required), `API_BASE_URL` (default `https://health.clintonlangosch.com/api`) and `AUTH_BASE_URL` (default `https://auth.clintonlangosch.com`). Remove `MCP_API_TOKEN`. | Same names as Cooking, except that `API_BASE_URL` keeps its `/api` suffix so no tool file changes. Defaults are prod, so `.env` only needs the key. |
| K9 | Missing key | The server still starts and lists its tools. A tool call answers "CLANG_AUTH_API_KEY is not set. Create one at …/keys?app=health". Today the server throws at import and exits. | Same as Cooking. `/mcp` then shows a connected server with a fixable error, not one that won't start. |
| K10 | Cutover | **Direct, one PR.** No period in which both the old and new keys work. Keep `MCP_API_KEY_SHA256` in Netlify until cleanup so a rollback still works. | Single user, single client. The MCP server is only down between the deploy and the `.env` edit, which takes minutes. |
| K11 | MCP tests | Add `mcp-server/test/auth.test.ts` (`node:test` via `tsx --test`), ported from Cooking. | Cooking's tests already cover the exchange's caching, sharing and retry. The dev standard says Vitest, but Cooking's MCP tests use `node:test`. Copy theirs as they are. |

## Prerequisites (outside this repo)

| Step | Action |
|---|---|
| P1 | Prod: sign in, open `https://auth.clintonlangosch.com/keys?app=health`, create a key named e.g. `health-dashboard mcp (laptop)` with no roles (K7). Copy the `ca_key_…` it shows once. Do this just before cutover (Rollout step 3). |
| P2 | Local dev: in local clang-auth (`http://auth.localtest.me:4000`), make sure `dev@localtest.me` has the `health` grant, then create a key at `/keys?app=health`. A key only works against the clang-auth that issued it. |

## Part 1: API (`web/`)

| Step | Action |
|---|---|
| 1.1 | `lib/clang-auth.ts`: add `requestToken(authorization, cookie)`, ported from Cooking's `src/lib/auth/clang-auth.ts`: no header → the cookie; `Bearer <token>` → the token; anything else → `undefined` (K2). Add `amr?: string[]` to `AccessClaims` and pass it through to `Identity` (K5). |
| 1.2 | `lib/authenticate.ts`: replace the key branch. If `Authorization` is present: `resolveToken(requestToken(...))`; `anonymous` → `401`, `forbidden` → `403`, `DELETE` → `403` (K3), no CSRF check (K4). Otherwise use the cookie path, unchanged. Return `{ kind: "user", identity, via }` (K5). Delete `apiKeyMatches` and the `createHash`/`timingSafeEqual` import. Update the header comment. |
| 1.3 | `netlify/functions/me.ts`: drop the `kind !== "user"` branch (K6). |
| 1.4 | Delete `scripts/generate-mcp-key.mjs`, the `generate-mcp-key` scripts in `web/package.json` and the root `package.json`, and `MCP_API_KEY_SHA256` from `web/.env.example`. |
| 1.5 | `scripts/test/auth.test.ts`: remove the static-key cases and the `MCP_API_KEY_SHA256` setup. Add: Bearer JWT GET → ok with identity, `via: "bearer"`; Bearer PATCH from a foreign `Origin` → ok (K4); Bearer `DELETE` → `403`; Bearer with no `health` grant → `403`; Bearer expired / wrong `iss` / forged → `401`; `Authorization: Basic x` plus a valid cookie → `401` (K2); the old static key string → `401`; a token with `amr: ["api_key"]` → `identity.amr` set. |

## Part 2: MCP server (`mcp-server/`)

| Step | Action |
|---|---|
| 2.1 | `src/auth.ts`: copy Cooking's `mcp-server/src/auth.ts` (`apiKeyClient`, `ApiKeyRejectedError`) unchanged, except the doc comment's `?app=health`. Keep the "keep in step with clang-auth's `examples/node-app/src/api-key-client.ts`" note. |
| 2.2 | `src/config.ts`: `loadConfig(env)` returning `{ apiKey, apiBaseUrl, authBaseUrl }` with the defaults in K8. |
| 2.3 | `src/apiClient.ts`: stop reading env at import and stop throwing there. Take an `authFetch` (from `apiKeyClient(...).fetch`, or one that throws `MissingApiKeyError` when there's no key, K9) and use it in `request()`. Keep `ApiError`, `buildUrl` and the exported `apiClient.get/post/patch/delete` signatures so no tool file changes. Translate `ApiKeyRejectedError` and `MissingApiKeyError` into an `ApiError` (`401`, code `API_KEY_REJECTED` / `API_KEY_MISSING`) whose message says what to do: "Create a new key at <authBaseUrl>/keys?app=health and put it in mcp-server/.env as CLANG_AUTH_API_KEY." |
| 2.4 | `src/index.ts`: load `.env` here with `quiet: true` (dotenv 17 logs to **stdout**, which carries the MCP protocol; today's `apiClient.ts` doesn't pass `quiet`). Build the config and the client before registering tools. Write diagnostics to stderr only. |
| 2.5 | `.env.example`: `CLANG_AUTH_API_KEY=` with the `/keys?app=health` link, plus `API_BASE_URL` and `AUTH_BASE_URL` with the prod values and the local ones in comments (`http://health.localtest.me:8888/api`, `http://auth.localtest.me:4000`). |
| 2.6 | Tests (K11): `test/auth.test.ts` from Cooking (exchange, caching, shared in-flight exchange, 401 retry, rejected key), plus one test that `apiClient` turns a missing key into `API_KEY_MISSING` without a network call. Add `test` and `typecheck` scripts and `tsconfig.test.json` as in Cooking. Run `npm test -w mcp-server` in the existing auth CI job. |

## Part 3: docs

- `mcp-server/README.md`: replace setup step 2 with "Create an API key at `/keys?app=health`". Add a configuration table (K8) and a "How auth works" section (exchange, 15-minute token in memory, how to revoke, no `DELETE`), modeled on Cooking's README.
- `README.md`: remove `MCP_API_KEY_SHA256` and `npm run generate-mcp-key`. Point to `mcp-server/README.md`.
- `.github/copilot-instructions.md`: lines 12, 36, 49, 62, 87 and 152 (auth summary, file tree, scripts, env vars).
- `docs/clang-auth-migration.md`: mark D3 "Superseded by [mcp-clang-auth-api-key.md](mcp-clang-auth-api-key.md)", and fix the auth diagram's Bearer line.
- Optional: an **API keys** link to `https://auth.clintonlangosch.com/keys?app=health` in the account menu, like Cooking.
- Outside this repo: the `dev-standards` skill (`references/agent-access.md` and `references/auth.md`) still names this repo as the reference for "app stores the key's SHA-256". After this ships, change it to the clang-auth API key pattern.

## Rollout

1. Branch `feat/mcp-clang-auth-api-key` off `develop`. Do the commits below.
2. Local end-to-end: local clang-auth + `netlify dev`, a P2 key in `mcp-server/.env` pointed at local URLs. Run V1's local checks.
3. PR → `develop`, then `develop` → `main`. Right before merging to `main`, create the prod key (P1).
4. After the `main` deploy: put the key in `mcp-server/.env` as `CLANG_AUTH_API_KEY`, delete `MCP_API_TOKEN`, `npm run build -w mcp-server`, reconnect with `/mcp`.
5. Verify (V1).
6. **Rollback:** Netlify → Deploys → previous production deploy → *Publish deploy*, and put the old `MCP_API_TOKEN` back in `mcp-server/.env` with the previous build (`git checkout` the old `mcp-server/` and rebuild). This works because `MCP_API_KEY_SHA256` is still set (K10).

## Verification (V1)

- [ ] `npm run test:auth` and `npm test -w mcp-server` pass.
- [ ] `TOKEN=$(curl -s -X POST https://auth.clintonlangosch.com/api/token -H "Authorization: Bearer $CLANG_AUTH_API_KEY" | jq -r .token)`, then `GET /api/me` with `Bearer $TOKEN` → `200` with your email.
- [ ] Same token: `GET /api/incidents-query` → `200`. `DELETE /api/exercises?id=x` → `403`.
- [ ] The old static `MCP_API_TOKEN` as Bearer → `401`.
- [ ] Browser: sign in, edit an incident (cookie path unchanged). A cookie `PATCH` with `Origin: https://evil.clintonlangosch.com` → `403`.
- [ ] Claude Code: `/mcp` lists `health-dashboard`. "What's my latest incident?" works, and so does adding a pain reading. Keep the session open past 15 minutes and call a tool again: it still works (re-exchange).
- [ ] Empty `CLANG_AUTH_API_KEY`: the server still connects, and a tool call returns the "create a key" message.
- [ ] Revoke the key on `/keys`: within 15 minutes, tool calls return `API_KEY_REJECTED`. Create a new one and put it in `.env`.

## Cleanup (after ~2 weeks)

| # | Action |
|---|---|
| C1 | Delete `MCP_API_KEY_SHA256` from Netlify (all contexts) and from the root `.env.local`. |
| C2 | Remove any leftover `MCP_API_TOKEN` from `mcp-server/.env` on every machine. |

## Risks

| Risk | Mitigation |
|---|---|
| The MCP server now depends on clang-auth being up. Today's key path doesn't. | A cached token lasts up to 15 minutes. clang-auth is on AWS like everything else, and the browser path already depends on it. Accept it. |
| A leaked `ca_key_…` gives read/write to the health data (no deletes). | It only works for `health` (tokens carry only the key's app), it's revocable on `/keys` with effect within 15 minutes, and it lives in a gitignored `.env`. Set an expiry on the key if `/keys` offers one. |
| dotenv writes to stdout and corrupts the MCP stream. | `quiet: true` (2.4). |
| The ported `auth.ts` drifts from clang-auth's example. | The comment in 2.1, and the same note in the README. |
| A forgotten Bearer client (a script, a cron job) still sends the old key. | `grep -rn "MCP_API_TOKEN\|MCP_API_KEY_SHA256" .` must return only this plan and the superseded D3 before the PR. No GitHub workflow sends it (checked 2026-12-16). |

## Tasks

Each task is one commit on `feat/mcp-clang-auth-api-key`. Every commit must pass `npm run lint`, `npm run test:auth` and `npm run build`, and after task 2 also `npm test -w mcp-server`. Out of scope: an "API keys" link in the UI (the README documents the `/keys` URL instead), promoting to `main`, and Netlify env changes (P1, C1 and C2 are yours).

- [x] **1. feat(auth): verify clang-auth Bearer tokens on the API**
  - Covers: Goal 1, Goal 3, Goal 4; K1–K6
  - Change: steps 1.1, 1.2, 1.3 and 1.5. After this commit the old static key gets `401`, so the MCP server stays down until task 2.
  - Verify: `npm run test:auth` with the new Bearer cases from 1.5. Manual: none.

- [x] **2. feat(mcp): exchange a clang-auth API key for access tokens**
  - Covers: Goal 1; K1, K8, K9, K11
  - Change: steps 2.1–2.4 and 2.6, including `npm test -w mcp-server` in `.github/workflows/pr-validation.yml`.
  - Verify: `npm test -w mcp-server`, `npm run typecheck -w mcp-server` and `npm run build -w mcp-server`. Manual: rollout step 2, the local end-to-end check. Local clang-auth, `netlify dev`, and a P2 key in `mcp-server/.env` pointed at the local URLs. In Claude Code, `/mcp` connects, "What's my latest incident?" works, a tool call with an empty key returns the "create a key" message, and `curl` with a local token gets `403` on `DELETE`.

- [x] **3. chore: remove the app-local MCP key**
  - Covers: Goal 2; K10
  - Change: steps 1.4 and 2.5.
  - Verify: `grep -rn "MCP_API_TOKEN\|MCP_API_KEY_SHA256\|generate-mcp-key" --exclude-dir=node_modules --exclude-dir=.git .` matches only the docs that task 4 fixes. Checks pass. Manual: none.

- [x] **4. docs: MCP server uses a clang-auth API key**
  - Covers: Goal 3 (documented); close-out
  - Change: Part 3 in this repo. Set this plan's Status to "Implemented, pending prod rollout". Then, outside the repo with no commit, update the `dev-standards` skill's `references/agent-access.md` and `references/auth.md`. Push the branch and open the PR into `develop`.
  - Verify: the grep from task 3 matches only this plan and the superseded D3. The links in the READMEs resolve. Manual: you read the `mcp-server/README.md` setup section.

After merge, the prod rollout (steps 3–5, V1) and the cleanup (C1, C2) are yours. Once they're done, set Status to Done.

### Coverage

| Goal | Tasks |
|---|---|
| 1. MCP authenticates with a `ca_key_…` | 1, 2 |
| 2. App stores no machine-access secret | 3 |
| 3. Revoke via `/keys`, within 15 min, no redeploy | 1 (verified in V1), 4 (documented) |
| 4. Read/write, no `DELETE` | 1 |
