import type { HandlerEvent, HandlerResponse } from "@netlify/functions";
import {
  ACCESS_COOKIE,
  isSameOrigin,
  readCookie,
  requestToken,
  resolveToken,
  type AuthSettings,
  type Identity,
} from "./clang-auth";

/**
 * Authentication for Netlify Functions. Both ways in carry a clang-auth access
 * token with a `health` grant, checked by the same resolveToken():
 *
 * 1. Browser: the `ca_access` cookie. State-changing methods must also come
 *    from this app's own origin (CSRF: the cookie is shared across
 *    *.clintonlangosch.com).
 * 2. Local MCP server: `Authorization: Bearer <token>`, a token it got by
 *    exchanging a clang-auth API key. A present header always wins over the
 *    cookie, and a bad one is 401. Never sent automatically by a browser, so
 *    no CSRF check. DELETE is refused: deletes stay in the web UI.
 *
 * See docs/clang-auth-migration.md (D6) and docs/mcp-clang-auth-api-key.md.
 */

export type Principal = { kind: "user"; identity: Identity; via: "cookie" | "bearer" };

export type AuthResult = { ok: true; principal: Principal } | { ok: false; response: HandlerResponse };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function fail(statusCode: 401 | 403, code: string, message: string): AuthResult {
  return {
    ok: false,
    response: {
      statusCode,
      body: JSON.stringify({ error: { code, message } }),
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    },
  };
}

/** Header lookup that doesn't depend on the runtime lower-casing names. */
export function header(event: Pick<HandlerEvent, "headers">, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(event.headers ?? {})) {
    if (key.toLowerCase() === wanted) return value ?? undefined;
  }
  return undefined;
}

/** This request's own origin, e.g. https://health.clintonlangosch.com. */
export function requestOrigin(event: Pick<HandlerEvent, "headers" | "rawUrl">): string | null {
  const host = header(event, "host");
  if (host) {
    const proto =
      header(event, "x-forwarded-proto")?.split(",")[0].trim() ??
      (event.rawUrl?.startsWith("http://") ? "http" : "https");
    return `${proto}://${host.trim()}`;
  }
  try {
    return new URL(event.rawUrl).origin;
  } catch {
    return null;
  }
}

export async function authenticate(
  event: Pick<HandlerEvent, "headers" | "httpMethod" | "rawUrl">,
  settings?: AuthSettings,
): Promise<AuthResult> {
  const method = (event.httpMethod || "GET").toUpperCase();

  const authorization = header(event, "authorization");
  const via = authorization !== undefined ? "bearer" : "cookie";
  const token = requestToken(authorization, readCookie(header(event, "cookie"), ACCESS_COOKIE));

  const state = await resolveToken(token, settings);
  if (state.status === "anonymous") {
    return fail(401, "UNAUTHORIZED", via === "bearer" ? "Invalid or expired token" : "Sign in required");
  }
  if (state.status === "forbidden") return fail(403, "FORBIDDEN", "No access to this app");

  if (via === "bearer") {
    if (method === "DELETE") {
      return fail(403, "FORBIDDEN", "Deletes are only available in the web UI");
    }
    return { ok: true, principal: { kind: "user", identity: state.identity, via } };
  }

  if (!SAFE_METHODS.has(method)) {
    const origin = requestOrigin(event);
    if (!origin || !isSameOrigin(header(event, "origin"), header(event, "referer"), origin)) {
      return fail(403, "FORBIDDEN", "Cross-origin request refused");
    }
  }
  return { ok: true, principal: { kind: "user", identity: state.identity, via } };
}
