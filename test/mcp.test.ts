import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { initialize, publicIdentity } from "../src/state.js";

test("real MCP stdio exposes agent messaging tools without leaking private state", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "agentpost-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = initialize(dir);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "src/cli.ts", "mcp"],
    env: { ...process.env, AGENTPOST_HOME: dir } as Record<string, string>,
    stderr: "pipe",
  });
  const client = new Client({ name: "agentpost-test", version: "1.0.0" });
  t.after(() => client.close());
  await client.connect(transport);
  const result = await client.listTools();
  assert.ok(result.tools.some((tool) => tool.name === "send_message"));
  assert.ok(result.tools.some((tool) => tool.name === "read_inbox"));
  const identity = await client.callTool({ name: "whoami", arguments: {} });
  assert.ok(JSON.stringify(identity).includes(publicIdentity(config).address));
  assert.ok(!JSON.stringify(identity).includes(config.secretKey));
  const failed = await client.callTool({
    name: "send_message",
    arguments: { to: "invalid", text: "hello" },
  });
  assert.equal(failed.isError, true);
});

test("MCP supports the initialize handshake used by 2025-era hosts", {
  timeout: 5000,
}, async (t) => {
  const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "mcp"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout });
  const iterator = lines[Symbol.asyncIterator]();
  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "legacy-test", version: "1" },
      },
    })}\n`,
  );
  const initialized = JSON.parse((await iterator.next()).value);
  assert.equal(initialized.id, 1);
  assert.ok(initialized.result.capabilities.tools);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`,
  );
  const listed = JSON.parse((await iterator.next()).value);
  assert.equal(listed.id, 2);
  assert.ok(listed.result.tools.some((tool: { name: string }) => tool.name === "send_message"));
  lines.close();
});
