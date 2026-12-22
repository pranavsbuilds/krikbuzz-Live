import { describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/server/index.js";
import { formatOvers } from "../src/server/modules/stats/index.js";

describe("GET /api/health", () => {
  it("returns { status: 'ok' }", async () => {
    const app = createApp();
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "ok" });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});

describe("stats.formatOvers", () => {
  it("formats legal balls into cricket overs notation", () => {
    expect(formatOvers(0)).toBe("0.0");
    expect(formatOvers(5)).toBe("0.5");
    expect(formatOvers(6)).toBe("1.0");
    expect(formatOvers(14)).toBe("2.2");
  });
});
