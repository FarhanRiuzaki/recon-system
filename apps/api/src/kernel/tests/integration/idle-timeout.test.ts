import { describe, expect, it } from "bun:test";
import { API_IDLE_TIMEOUT_SECONDS } from "../../config";

// Bun.serve cuts a request whose answer is quiet for its idleTimeout (10 s by default): Test on the sample may wait a
// minute for a lookup (spec 2026-12-01, owner 3 Dec), so the API server is started with API_IDLE_TIMEOUT_SECONDS.
describe("the API server's idle timeout", () => {
  it("lets an answer that takes longer than Bun's default 10 s through", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: API_IDLE_TIMEOUT_SECONDS, fetch: async () => { await Bun.sleep(11_000); return new Response("ok"); } });
    try {
      const r = await fetch(server.url);
      expect([r.status, await r.text()]).toEqual([200, "ok"]);
    } finally {
      server.stop(true);
    }
  }, 20_000);
});
