import { createServer } from "node:http";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { afterEach, expect, it } from "vitest";
import { fancy, type FactoryBatch } from "./index.js";

const deployment = { tenantId: "tenant-a", host: "worker", namespace: "pool", record: () => {} };
const batch: FactoryBatch = {
  events: [
    {
      v: 2,
      tenantId: "tenant-a",
      integrationId: "scheduler",
      host: "worker",
      eventKey: "event-a",
      observation: { jobId: "job", stepId: "build/1", attempt: 1, status: "completed", links: [] },
    },
  ],
  evidence: [],
};

afterEach(() => fancy.shutdown());

it("requires an initialized SDK and a registered integration name", () => {
  expect(() => fancy.factory(deployment)).toThrow(/fancy.init/);
  fancy.init({ apiKey: "fs_test_offline" });
  expect(() => fancy.factory(deployment)).toThrow(/integrationId/);
  expect(
    fancy.factory({ ...deployment, integrationId: "scheduler" }).job({ jobId: "job" }),
  ).toBeDefined();
});

it("uses the initialized bearer and base path once per explicit delivery", async () => {
  const calls: unknown[] = [];
  const server = createServer((req, res) => {
    void text(req).then((body) => {
      calls.push([
        req.method,
        req.url,
        req.headers.authorization,
        req.headers["content-type"],
        JSON.parse(body),
      ]);
      res.writeHead(calls.length === 1 ? 204 : 403).end();
    });
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("Expected loopback");
    fancy.init({
      apiKey: "fs_test_offline",
      name: "scheduler",
      endpoint: "http://127.0.0.1:" + addr.port + "/ingest/",
    });
    const factory = fancy.factory(deployment);
    const job = factory.job({ jobId: "job" });
    expect(calls).toHaveLength(0);
    await factory.send(batch);
    await expect(factory.send(batch)).rejects.toThrow(/403/);
    const expected = [
      "POST",
      "/ingest/v1/factory-runs",
      "Bearer fs_test_offline",
      "application/json",
      batch,
    ];
    expect(calls).toEqual([expected, expected]);
    await fancy.shutdown();
    fancy.init({ apiKey: "fs_test_next", name: "other" });
    await expect(factory.send(batch)).rejects.toThrow(/shut down/);
    await expect(job.claude({ step: "build", prompt: "test" })).rejects.toThrow(/shut down/);
  } finally {
    server.close();
  }
});
