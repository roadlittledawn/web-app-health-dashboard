import { apiKeyClient, ApiKeyRejectedError } from "./auth.js";
import type { Config } from "./config.js";

/**
 * HTTP client for the dashboard API. Every request carries a clang-auth access
 * token, exchanged from CLANG_AUTH_API_KEY by auth.ts. index.ts calls
 * configureApiClient() once at startup; the tool files use `apiClient`.
 */

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** CLANG_AUTH_API_KEY is not set. Thrown before any network call. */
export class MissingApiKeyError extends Error {
  constructor() {
    super("CLANG_AUTH_API_KEY is not set");
    this.name = "MissingApiKeyError";
  }
}

type AuthFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

let state: { apiBaseUrl: string; authBaseUrl: string; authFetch: AuthFetch } | undefined;

/** Set the API URL and credentials. `fetchImpl` is for tests. */
export function configureApiClient(config: Config, fetchImpl: typeof fetch = fetch): void {
  const authFetch: AuthFetch = config.apiKey
    ? apiKeyClient({ authBaseUrl: config.authBaseUrl, apiKey: config.apiKey, fetch: fetchImpl }).fetch
    : async () => {
        throw new MissingApiKeyError();
      };
  state = { apiBaseUrl: config.apiBaseUrl, authBaseUrl: config.authBaseUrl, authFetch };
}

function configured() {
  if (!state) throw new Error("API client is not configured: call configureApiClient() first");
  return state;
}

/** Turn a key problem into an ApiError that says what to do about it. */
function keyError(error: unknown): ApiError | undefined {
  const fix = `Create a new key at ${configured().authBaseUrl}/keys?app=health and put it in mcp-server/.env as CLANG_AUTH_API_KEY, then reconnect with /mcp.`;
  if (error instanceof MissingApiKeyError) {
    return new ApiError(401, "API_KEY_MISSING", `CLANG_AUTH_API_KEY is not set. ${fix}`);
  }
  if (error instanceof ApiKeyRejectedError) {
    return new ApiError(
      401,
      "API_KEY_REJECTED",
      `clang-auth at ${configured().authBaseUrl} rejected the API key: it was revoked or expired, the user is disabled, ` +
        `the health grant was removed, or the key was issued by a different clang-auth (check AUTH_BASE_URL). ${fix}`
    );
  }
  return undefined;
}

type QueryParams = Record<string, string | number | boolean | undefined | null>;

function buildUrl(path: string, params?: QueryParams): string {
  const base = configured().apiBaseUrl;
  const url = new URL(`${base}/${path.replace(/^\/+/, "")}`);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

async function request<T = unknown>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  options: { params?: QueryParams; body?: unknown } = {}
): Promise<T> {
  const url = buildUrl(path, options.params);
  const hasBody = options.body !== undefined;

  let res: Response;
  try {
    res = await configured().authFetch(url, {
      method,
      headers: hasBody ? { "Content-Type": "application/json" } : {},
      // A string, so the 401 retry in auth.ts can send it again.
      body: hasBody ? JSON.stringify(options.body) : undefined,
    });
  } catch (error) {
    throw keyError(error) ?? error;
  }

  const text = await res.text();
  let json: unknown = {};
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      throw new ApiError(
        res.status,
        "INVALID_RESPONSE",
        `Non-JSON response from API (status ${res.status}): ${text.slice(0, 200)}`
      );
    }
  }

  if (!res.ok) {
    const body = json as { error?: { code?: string; message?: string } };
    throw new ApiError(
      res.status,
      body.error?.code ?? "UNKNOWN_ERROR",
      body.error?.message ?? `Request failed with status ${res.status}`
    );
  }

  return json as T;
}

export const apiClient = {
  get: <T = unknown>(path: string, params?: QueryParams) =>
    request<T>("GET", path, { params }),
  post: <T = unknown>(path: string, body?: unknown) =>
    request<T>("POST", path, { body }),
  patch: <T = unknown>(path: string, body?: unknown) =>
    request<T>("PATCH", path, { body }),
  delete: <T = unknown>(path: string, params?: QueryParams) =>
    request<T>("DELETE", path, { params }),
};
