import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { refreshGraph } from "../src/mirror";

function fakeKv() {
  const data = new Map<string, string>();
  return {
    data,
    kv: {
      get: async (k: string) => data.get(k) ?? null,
      put: async (k: string, v: string) => void data.set(k, v),
    } as unknown as KVNamespace,
  };
}

const env = (kv?: KVNamespace) =>
  ({ HOME_URL: "https://home.example", HOME_CLIENT_ID: "id", HOME_CLIENT_SECRET: "s", GRAPH_KV: kv }) as unknown as Env;

afterEach(() => vi.unstubAllGlobals());

describe("refreshGraph", () => {
  it("does nothing without the binding", async () => {
    expect(await refreshGraph(env())).toBe(false);
  });

  it("copies graph.json once per interval", async () => {
    const { data, kv } = fakeKv();
    const fetch = vi.fn(async () => new Response('{"nodes":[]}', { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    expect(await refreshGraph(env(kv))).toBe(true);
    expect(data.get("graph.json")).toBe('{"nodes":[]}');
    expect(await refreshGraph(env(kv))).toBe(false); // within the hour
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await refreshGraph(env(kv), 0)).toBe(true);
  });

  it("keeps the old graph when home is offline", async () => {
    const { data, kv } = fakeKv();
    data.set("graph.json", "old");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 502 })));
    await expect(refreshGraph(env(kv))).rejects.toThrow();
    expect(data.get("graph.json")).toBe("old");
  });
});
