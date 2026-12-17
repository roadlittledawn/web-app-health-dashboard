import { test } from "node:test";
import assert from "node:assert/strict";
import { apiClient, ApiError, configureApiClient } from "../src/apiClient.js";

const base = { apiBaseUrl: "http://app.test/api", authBaseUrl: "http://auth.test" };

test("a missing key becomes API_KEY_MISSING without a network call", async () => {
  let calls = 0;
  configureApiClient({ ...base, apiKey: undefined }, (async () => {
    calls++;
    return Response.json({});
  }) as typeof fetch);
  await assert.rejects(apiClient.get("incidents-query"), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, "API_KEY_MISSING");
    assert.match(error.message, /http:\/\/auth\.test\/keys\?app=health/);
    return true;
  });
  assert.equal(calls, 0);
});

test("a rejected key becomes API_KEY_REJECTED", async () => {
  configureApiClient({ ...base, apiKey: "ca_key_test" }, (async () => new Response("", { status: 401 })) as typeof fetch);
  await assert.rejects(apiClient.get("incidents-query"), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, "API_KEY_REJECTED");
    assert.match(error.message, /clang-auth at http:\/\/auth\.test rejected/);
    return true;
  });
});

test("requests go to the API with the exchanged token and a JSON body", async () => {
  const seen: Array<{ url: string; auth: string | null; type: string | null; body: unknown }> = [];
  configureApiClient({ ...base, apiKey: "ca_key_test" }, (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "http://auth.test/api/token") return Response.json({ token: "tok-1", expires_in: 900 });
    const headers = new Headers(init?.headers);
    seen.push({ url, auth: headers.get("authorization"), type: headers.get("content-type"), body: init?.body });
    return Response.json({ ok: true });
  }) as typeof fetch);

  assert.deepEqual(await apiClient.patch("incidents-update", { id: "x" }), { ok: true });
  assert.deepEqual(seen, [
    {
      url: "http://app.test/api/incidents-update",
      auth: "Bearer tok-1",
      type: "application/json",
      body: '{"id":"x"}',
    },
  ]);
});
