export interface Config {
  /** ca_key_… for the `health` app. Missing → tools explain how to get one. */
  apiKey: string | undefined;
  /** The dashboard's API, including the /api prefix. */
  apiBaseUrl: string;
  authBaseUrl: string;
}

/** Defaults are production; mcp-server/.env overrides them for local dev. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const trim = (url: string) => url.replace(/\/+$/, "");
  return {
    apiKey: env.CLANG_AUTH_API_KEY?.trim() || undefined,
    apiBaseUrl: trim(env.API_BASE_URL?.trim() || "https://health.clintonlangosch.com/api"),
    authBaseUrl: trim(env.AUTH_BASE_URL?.trim() || "https://auth.clintonlangosch.com"),
  };
}
