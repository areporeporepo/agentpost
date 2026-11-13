import assert from "node:assert/strict";
import { test } from "node:test";
import { finalizeEvent, generateSecretKey } from "nostr-tools/pure";
import { publishToRelays, queryRelays } from "../src/network.js";
import { testRelay } from "./relay.js";

test("an auth-required response arriving after AUTH OK retries the request once", async (t) => {
  const relay = await testRelay({ auth: true, delayedAuthFailure: true });
  t.after(relay.close);
  const result = await queryRelays([relay.url], { kinds: [10050] }, generateSecretKey());
  assert.deepEqual(result.responded, [relay.url]);
});

test("recipient-supplied relay URLs cannot connect to loopback or private networks", async (t) => {
  const relay = await testRelay();
  t.after(relay.close);
  const secret = generateSecretKey();
  const event = finalizeEvent({ kind: 1, created_at: 1, tags: [], content: "test" }, secret);
  for (const url of [
    relay.url,
    "wss://127.0.0.1",
    "wss://localhost",
    "wss://[::ffff:127.0.0.1]",
    "wss://10.0.0.1",
  ]) {
    const result = await publishToRelays([url], event, secret, 500, []);
    assert.equal(result.accepted.length, 0);
    assert.match(result.failed[0].error, /public|private|TLS/);
  }
  assert.equal(relay.events.size, 0);
});

test("relay acceptance and offline replay work over independent socket connections", async (t) => {
  const relay = await testRelay({ auth: true });
  t.after(relay.close);
  const secret = generateSecretKey();
  const event = finalizeEvent(
    { kind: 10050, created_at: 1, tags: [["relay", relay.url]], content: "" },
    secret,
  );
  const published = await publishToRelays([relay.url], event, secret);
  assert.deepEqual(published.accepted, [relay.url]);
  const result = await queryRelays(
    [relay.url],
    { kinds: [10050], authors: [event.pubkey] },
    secret,
  );
  assert.equal(result.events[0]?.id, event.id);
  assert.deepEqual(result.responded, [relay.url]);
  assert.ok(relay.authentications >= 1);
});

test("partial rejection is visible and all-relay failure is not reported as success", async (t) => {
  const good = await testRelay();
  const bad = await testRelay({ reject: true });
  t.after(good.close);
  t.after(bad.close);
  const secret = generateSecretKey();
  const event = finalizeEvent({ kind: 1, created_at: 1, tags: [], content: "test" }, secret);
  const result = await publishToRelays([good.url, bad.url], event, secret);
  assert.deepEqual(result.accepted, [good.url]);
  assert.match(result.failed[0].error, /blocked/);
  const failed = await publishToRelays([bad.url], event, secret);
  assert.equal(failed.accepted.length, 0);
  assert.equal(failed.failed.length, 1);
});

test("missing EOSE times out as failure rather than an empty inbox", async (t) => {
  const silent = await testRelay({ silent: true });
  t.after(silent.close);
  const result = await queryRelays([silent.url], { kinds: [1059] }, generateSecretKey(), 100);
  assert.deepEqual(result.responded, []);
  assert.match(result.failed[0].error, /timed out/);
});

test("duplicate events from relays are deduplicated and wrong filters are excluded", async (t) => {
  const a = await testRelay();
  const b = await testRelay();
  t.after(a.close);
  t.after(b.close);
  const secret = generateSecretKey();
  const event = finalizeEvent({ kind: 1, created_at: 1, tags: [], content: "test" }, secret);
  await publishToRelays([a.url, b.url], event, secret);
  assert.equal((await queryRelays([a.url, b.url], { kinds: [1] }, secret)).events.length, 1);
  assert.equal((await queryRelays([a.url, b.url], { kinds: [10050] }, secret)).events.length, 0);
});
