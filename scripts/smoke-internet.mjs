import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Opt-in: publishes only between two newly generated test identities.
const execute = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), "agentpost-internet-"));
const binary = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const call = async (person, ...args) => {
  const { stdout } = await execute(process.execPath, [binary, ...args, "--json"], {
    env: { ...process.env, AGENTPOST_HOME: join(root, person) },
    timeout: 60_000,
  });
  return JSON.parse(stdout);
};
try {
  const [alice, bob] = await Promise.all([call("alice", "init"), call("bob", "init")]);
  const sent = await call(
    "alice",
    "send",
    bob.address,
    "Agentpost internet self-test; disposable identities.",
  );
  await call("alice", "retry", sent.id);
  const inbox = await call("bob", "inbox");
  assert.equal(inbox.messages.length, 1);
  assert.equal(inbox.messages[0].id, sent.id);
  assert.equal(inbox.messages[0].from, alice.address);
  await call("bob", "ack", sent.id);
  assert.equal((await call("bob", "inbox")).messages.length, 0);
  const reply = await call(
    "bob",
    "send",
    alice.address,
    "Reply from the independently restarted second client.",
  );
  assert.equal((await call("alice", "inbox")).messages[0].id, reply.id);
  console.log(
    JSON.stringify(
      {
        passed: true,
        checkedAt: new Date().toISOString(),
        receiverWasOffline: true,
        independentCliProcesses: true,
        retryDeduplicated: true,
        acknowledgementVerified: true,
        roundTripVerified: true,
        recipientAcceptedBy: sent.accepted,
        senderCopyAcceptedBy: sent.senderCopy.accepted,
        replyAcceptedBy: reply.accepted,
        relayFailures: sent.failed,
      },
      null,
      2,
    ),
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
