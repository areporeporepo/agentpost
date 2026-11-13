import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

function cli(...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
    encoding: "utf8",
  });
}

test("help describes internet messaging and agent integration", () => {
  const result = cli("--help");
  assert.equal(result.status, 0);
  assert.match(result.stdout, /agentpost send/);
  assert.match(result.stdout, /MCP/);
});

test("invalid command and incomplete send fail with actionable stderr", () => {
  for (const args of [["unknown"], ["send"], ["send", "alice"], ["inbox", "--limit", "NaN"]]) {
    const result = cli(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Error:/);
  }
});

test("version is installable-release version", () => {
  assert.equal(cli("--version").stdout.trim(), "0.1.0");
});
