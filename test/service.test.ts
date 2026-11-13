import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { announce, retryMessage, sendMessage, syncInbox } from "../src/service.js";
import { acknowledge, initialize, listMessages, publicIdentity } from "../src/state.js";
import { testRelay } from "./relay.js";

test("independent users discover inboxes, exchange offline DMs and retry without duplicates", async (t) => {
  const relay = await testRelay({ auth: true });
  t.after(relay.close);
  const root = mkdtempSync(join(tmpdir(), "agentpost-service-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const alice = join(root, "alice");
  const bob = join(root, "bob");
  initialize(alice, [relay.url]);
  const identity = publicIdentity(initialize(bob, [relay.url]));
  await announce(alice);
  await announce(bob);
  // Bob has no socket connected when Alice sends.
  const sent = await sendMessage(alice, identity.address, "Hello from Alice");
  assert.equal(sent.accepted.length, 1);
  assert.ok(sent.id);
  await retryMessage(alice, sent.id);
  const received = await syncInbox(bob);
  assert.equal(received.messages.length, 1);
  assert.equal(received.messages[0].text, "Hello from Alice");
  assert.equal(received.messages[0].id, sent.id);
  assert.equal((await syncInbox(bob)).messages.length, 1, "reading does not acknowledge");
  acknowledge(bob, [sent.id]);
  assert.equal((await syncInbox(bob)).messages.length, 0);
  assert.equal(listMessages(bob).length, 1);
  const sender = await syncInbox(alice);
  assert.equal(sender.messages.length, 0, "sender copy isn't incoming unread");
  assert.equal(listMessages(alice)[0].id, sent.id);
  assert.equal(listMessages(alice)[0].direction, "sent");
});

test("missing recipient discovery fails explicitly before sending", async (t) => {
  const relay = await testRelay();
  t.after(relay.close);
  const dir = mkdtempSync(join(tmpdir(), "agentpost-missing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initialize(dir, [relay.url]);
  await assert.rejects(
    sendMessage(dir, getPublicKey(generateSecretKey()), "hello"),
    (error: Error) => {
      assert.match(error.message, /inbox relay/i);
      assert.match(error.message, /agentpost retry [a-f0-9]{64}/);
      return true;
    },
  );
});

test("a supported 16 KiB message survives worst-case JSON escaping over the wire", async (t) => {
  const relay = await testRelay();
  t.after(relay.close);
  const root = mkdtempSync(join(tmpdir(), "agentpost-large-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const alice = join(root, "alice");
  const bob = join(root, "bob");
  initialize(alice, [relay.url]);
  const identity = publicIdentity(initialize(bob, [relay.url]));
  await announce(bob);
  const text = "\0".repeat(16384);
  await sendMessage(alice, identity.address, text);
  assert.equal((await syncInbox(bob)).messages[0].text, text);
});
