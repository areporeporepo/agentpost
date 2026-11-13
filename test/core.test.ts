import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { npubEncode, nsecEncode } from "nostr-tools/nip19";
import { encrypt, getConversationKey } from "nostr-tools/nip44";
import { createRumor, createSeal, createWrap, unwrapEvent } from "nostr-tools/nip59";
import { finalizeEvent, generateSecretKey, getPublicKey, type NostrEvent } from "nostr-tools/pure";
import { decodeMessage, prepareMessage } from "../src/messages.js";
import {
  acknowledge,
  addContact,
  configDir,
  initialize,
  listContacts,
  listMessages,
  loadConfig,
  loadOutgoing,
  parseAddress,
  publicIdentity,
  resolveContact,
  saveOutgoing,
  storeMessage,
  validateRelay,
} from "../src/state.js";

const run = promisify(execFile);
const aliceKey = generateSecretKey();
const bobKey = generateSecretKey();
const malloryKey = generateSecretKey();
const alice = getPublicKey(aliceKey);
const bob = getPublicKey(bobKey);
const mallory = getPublicKey(malloryKey);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

function directory(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), "agentpost-core-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function rumor(overrides: Partial<ReturnType<typeof createRumor>> = {}) {
  return createRumor({ kind: 14, tags: [["p", bob]], content: "hello", ...overrides }, aliceKey);
}

function wrapToBob(inner: ReturnType<typeof createRumor>, signer = aliceKey): NostrEvent {
  return createWrap(createSeal(inner, signer, bob), bob);
}

test("identity initialization preserves the key and keeps local state owner-only", (t) => {
  const dir = join(directory(t), "private");
  const first = initialize(dir, ["wss://example.com"]);
  assert.deepEqual(first.relays, ["wss://example.com"]);
  assert.deepEqual(first.discoveryRelays, ["wss://example.com"]);
  const second = initialize(dir, ["wss://different.example"]);
  assert.deepEqual(second, first);
  assert.deepEqual(loadConfig(dir), first);
  const identity = publicIdentity(first);
  assert.equal(parseAddress(identity.address), identity.pubkey);
  assert.equal(identity.pubkey, getPublicKey(Buffer.from(first.secretKey, "hex")));
  assert.equal("secretKey" in identity, false);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, "config.json")).mode & 0o777, 0o600);
});

test("invalid or exposed identity files are rejected without replacing keys or disclosing contents", (t) => {
  const dir = directory(t);
  const config = initialize(dir);
  const file = join(dir, "config.json");
  chmodSync(file, 0o644);
  assert.throws(() => loadConfig(dir), /owner-only|0600/i);
  chmodSync(file, 0o600);
  const damaged = `{"secretKey":"${config.secretKey}",`;
  writeFileSync(file, damaged);
  assert.throws(
    () => initialize(dir),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /invalid json/i);
      assert.equal(error.message.includes(config.secretKey), false);
      return true;
    },
  );
  assert.equal(readFileSync(file, "utf8"), damaged);
});

test("concurrent initialization returns one identity without exposing partial JSON", async (t) => {
  const dir = join(directory(t), "identity");
  const source =
    "import {initialize,publicIdentity} from './src/state.ts'; process.stdout.write(publicIdentity(initialize(process.argv[1])).pubkey)";
  const outputs = await Promise.all(
    Array.from({ length: 6 }, () =>
      run(process.execPath, ["--import", "tsx", "--input-type=module", "-e", source, dir]),
    ),
  );
  assert.equal(new Set(outputs.map((output) => output.stdout)).size, 1);
  assert.equal(outputs[0]?.stdout, publicIdentity(loadConfig(dir)).pubkey);
});

test("configured home is selected without embedding identity material", () => {
  const previous = process.env.AGENTPOST_HOME;
  process.env.AGENTPOST_HOME = "/tmp/agentpost-specific-home";
  try {
    assert.equal(configDir(), "/tmp/agentpost-specific-home");
  } finally {
    if (previous === undefined) delete process.env.AGENTPOST_HOME;
    else process.env.AGENTPOST_HOME = previous;
  }
});

test("addresses accept public formats and reject private or malformed values", () => {
  assert.equal(parseAddress(npubEncode(alice)), alice);
  assert.equal(parseAddress(alice.toUpperCase()), alice);
  for (const invalid of [
    "alice",
    "../config",
    "0".repeat(64),
    "ab".repeat(31),
    nsecEncode(aliceKey),
    `npub1${alice}`,
    `${alice}\n`,
  ]) {
    assert.throws(() => parseAddress(invalid), /address|public key/i);
  }
});

test("relay URLs require TLS except loopback and reject credentials and fragments", () => {
  assert.equal(validateRelay("wss://EXAMPLE.COM/"), "wss://example.com");
  assert.equal(validateRelay("ws://127.0.0.1:3123/"), "ws://127.0.0.1:3123");
  assert.equal(validateRelay("ws://[::1]:3123/"), "ws://[::1]:3123");
  for (const invalid of [
    "https://example.com",
    "ws://example.com",
    "wss://u:p@example.com",
    "wss://example.com/#x",
    "not-a-url",
  ]) {
    assert.throws(() => validateRelay(invalid), /relay/i);
  }
});

test("contacts resolve public identities and reject traversal and terminal escapes", (t) => {
  const dir = directory(t);
  initialize(dir);
  addContact(dir, "alice", alice);
  addContact(dir, "alice", npubEncode(alice));
  assert.deepEqual(listContacts(dir), [{ name: "alice", address: npubEncode(alice) }]);
  assert.equal(resolveContact(dir, "alice"), alice);
  assert.equal(resolveContact(dir, npubEncode(bob)), bob);
  assert.throws(() => addContact(dir, "alice", bob), /already|different|exists/i);
  for (const name of ["../secret", "/secret", ".", "..", "bad\nname", "bad\x1b[31m", "has space"]) {
    assert.throws(() => addContact(dir, name, alice), /name/i);
    assert.throws(() => resolveContact(dir, name), /name|address|contact/i);
  }
  assert.throws(() => resolveContact(dir, "missing"), /contact/i);
});

test("one rumor yields matching incoming and outgoing messages and opaque wraps", () => {
  const prepared = prepareMessage(hex(aliceKey), bob, "hello, 世界");
  const received = decodeMessage(prepared.receiver, hex(bobKey));
  const sent = decodeMessage(prepared.sender, hex(aliceKey));
  assert.equal(received.id, prepared.message.id);
  assert.equal(sent.id, received.id);
  assert.deepEqual(sent, prepared.message);
  assert.deepEqual(received, { ...prepared.message, direction: "received" });
  assert.equal(sent.from, alice);
  assert.equal(sent.to, bob);
  assert.equal(sent.text, "hello, 世界");
  assert.equal(prepared.receiver.kind, 1059);
  assert.equal(JSON.stringify(prepared.receiver).includes("hello"), false);
  assert.equal(JSON.stringify(prepared.receiver).includes(alice), false);
  assert.notEqual(prepared.receiver.id, prepared.sender.id);
  assert.deepEqual(unwrapEvent(prepared.receiver, bobKey), unwrapEvent(prepared.sender, aliceKey));
});

test("contact names cannot shadow the public-address namespace", (t) => {
  const dir = directory(t);
  for (const name of ["npubfriend", "NPUBfriend", alice, npubEncode(alice)]) {
    assert.throws(() => addContact(dir, name, bob), /name|reserved/i);
  }
});

test("repeated identical texts have distinct rumor IDs even within one second", () => {
  const one = prepareMessage(hex(aliceKey), bob, "repeat");
  const two = prepareMessage(hex(aliceKey), bob, "repeat");
  assert.notEqual(one.message.id, two.message.id);
});

test("wrong keys and tampered outer events cannot pass cached signature verification", () => {
  const prepared = prepareMessage(hex(aliceKey), bob, "secret");
  assert.throws(() => decodeMessage(prepared.receiver, hex(malloryKey)));
  prepared.receiver.content = `${prepared.receiver.content.slice(0, -4)}AAAA`;
  assert.throws(() => decodeMessage(prepared.receiver, hex(bobKey)), /signature|invalid/i);
});

test("forged authors, invalid seals and modified rumor hashes are rejected", () => {
  assert.throws(
    () => decodeMessage(wrapToBob(rumor(), malloryKey), hex(bobKey)),
    /author|pubkey|seal/i,
  );
  const seal = createSeal(rumor(), aliceKey, bob);
  seal.sig = "0".repeat(128);
  assert.throws(() => decodeMessage(createWrap(seal, bob), hex(bobKey)), /signature|seal/i);
  const changed = rumor();
  changed.content = "a changed plaintext with a stale hash";
  assert.throws(() => decodeMessage(wrapToBob(changed), hex(bobKey)), /hash|id|rumor/i);
});

test("a valid encrypted wrap still requires its declared recipient", () => {
  const ephemeral = generateSecretKey();
  const seal = createSeal(rumor(), aliceKey, bob);
  const forgedRecipient = finalizeEvent(
    {
      kind: 1059,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["p", mallory]],
      content: encrypt(JSON.stringify(seal), getConversationKey(ephemeral, bob)),
    },
    ephemeral,
  );
  assert.throws(() => decodeMessage(forgedRecipient, hex(bobKey)), /recipient/i);
});

test("rumors require a single intended recipient, a DM kind and bounded timestamps", () => {
  for (const invalid of [
    rumor({ tags: [["p", mallory]] }),
    rumor({
      tags: [
        ["p", bob],
        ["p", mallory],
      ],
    }),
    rumor({ tags: [] }),
    rumor({ kind: 1 }),
    rumor({ created_at: -1 }),
    rumor({ created_at: 1.5 }),
  ]) {
    assert.throws(
      () => decodeMessage(wrapToBob(invalid), hex(bobKey)),
      /recipient|group|kind|timestamp|rumor/i,
    );
  }
});

test("text limits count UTF-8 bytes and apply to both sent and received messages", () => {
  const boundary = "😀".repeat(4096);
  assert.equal(
    decodeMessage(prepareMessage(hex(aliceKey), bob, boundary).receiver, hex(bobKey)).text,
    boundary,
  );
  assert.throws(() => prepareMessage(hex(aliceKey), bob, `${boundary}x`), /text|bytes|size/i);
  assert.throws(() => prepareMessage(hex(aliceKey), bob, ""), /text|empty/i);
  assert.throws(
    () => decodeMessage(wrapToBob(rumor({ content: `${boundary}x` })), hex(bobKey)),
    /text|bytes|size/i,
  );
  const escaped = "\u0000".repeat(16384);
  assert.equal(
    decodeMessage(prepareMessage(hex(aliceKey), bob, escaped).receiver, hex(bobKey)).text,
    escaped,
  );
});

test("immutable message storage deduplicates without overwriting and reading does not acknowledge", (t) => {
  const dir = directory(t);
  initialize(dir);
  const prepared = prepareMessage(hex(aliceKey), bob, "keep me");
  const received = decodeMessage(prepared.receiver, hex(bobKey));
  storeMessage(dir, received);
  storeMessage(dir, received);
  assert.deepEqual(listMessages(dir, { unread: true }), [received]);
  assert.deepEqual(listMessages(dir, { unread: true }), [received]);
  assert.throws(
    () => storeMessage(dir, { ...received, text: "overwrite" }),
    /conflict|different|immutable/i,
  );
  acknowledge(dir, [received.id]);
  acknowledge(dir, [received.id]);
  assert.deepEqual(listMessages(dir, { unread: true }), []);
  assert.deepEqual(listMessages(dir), [received]);
  assert.throws(() => acknowledge(dir, ["0".repeat(64)]), /missing|unknown|not found/i);
  assert.throws(() => acknowledge(dir, ["../config"]), /id/i);
  for (const subdir of ["messages", "read"]) {
    assert.equal(statSync(join(dir, subdir)).mode & 0o777, 0o700);
    for (const file of readdirSync(join(dir, subdir))) {
      assert.equal(statSync(join(dir, subdir, file)).mode & 0o777, 0o600);
    }
  }
});

test("history is chronological and unread filters exclude outgoing messages", (t) => {
  const dir = directory(t);
  initialize(dir);
  const older = { ...decodeMessage(wrapToBob(rumor({ created_at: 10 })), hex(bobKey)) };
  const newer = { ...decodeMessage(wrapToBob(rumor({ created_at: 20 })), hex(bobKey)) };
  const sent = { ...prepareMessage(hex(aliceKey), bob, "sent").message, createdAt: 15 };
  storeMessage(dir, newer);
  storeMessage(dir, sent);
  storeMessage(dir, older);
  assert.deepEqual(
    listMessages(dir).map((message) => message.createdAt),
    [10, 15, 20],
  );
  assert.deepEqual(
    listMessages(dir, { unread: true }).map((message) => message.createdAt),
    [10, 20],
  );
  assert.equal(listMessages(dir, { limit: 1 })[0]?.createdAt, 20);
  assert.equal(listMessages(dir, { unread: true, limit: 1 })[0]?.createdAt, 10);
  assert.throws(() => listMessages(dir, { limit: -1 }), /limit/i);
});

test("message exclusions are applied before unread and history limits", (t) => {
  const dir = directory(t);
  initialize(dir);
  const messages = Array.from({ length: 51 }, (_, index) => ({
    id: (index + 1).toString(16).padStart(64, "0"),
    from: alice,
    to: bob,
    text: `Unread message ${index + 1}`,
    createdAt: index + 1,
    direction: "received" as const,
  }));
  for (const message of messages) storeMessage(dir, message);

  const seen = new Set(messages.slice(0, 50).map((message) => message.id));
  const unread = listMessages(dir, { unread: true, limit: 50, excludeIds: seen });
  assert.equal(unread.length, 1);
  assert.equal(unread[0]?.id, messages[50]?.id);

  const recent = new Set(messages.slice(1).map((message) => message.id));
  const history = listMessages(dir, { limit: 50, excludeIds: recent });
  assert.equal(history.length, 1);
  assert.equal(history[0]?.id, messages[0]?.id);
  assert.equal(listMessages(dir, { unread: true, limit: 51 }).length, 51);
});

test("concurrent acknowledgements retain every independently marked message", async (t) => {
  const dir = directory(t);
  initialize(dir);
  const messages = [
    decodeMessage(wrapToBob(rumor({ content: "one" })), hex(bobKey)),
    decodeMessage(wrapToBob(rumor({ content: "two" })), hex(bobKey)),
  ];
  for (const message of messages) storeMessage(dir, message);
  const source =
    "import {acknowledge} from './src/state.ts'; acknowledge(process.argv[1], [process.argv[2]])";
  await Promise.all(
    [...messages, ...messages].map((message) =>
      run(process.execPath, [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        source,
        dir,
        message.id,
      ]),
    ),
  );
  assert.deepEqual(listMessages(dir, { unread: true }), []);
  assert.equal(listMessages(dir).length, 2);
});

test("outgoing retry state preserves both exact wraps and cannot be overwritten", (t) => {
  const dir = directory(t);
  const config = initialize(dir);
  const prepared = prepareMessage(config.secretKey, bob, "retry this");
  saveOutgoing(dir, prepared);
  saveOutgoing(dir, prepared);
  assert.deepEqual(loadOutgoing(dir, prepared.message.id), JSON.parse(JSON.stringify(prepared)));
  const changed = {
    ...prepared,
    receiver: prepareMessage(config.secretKey, bob, "different").receiver,
  };
  assert.throws(() => saveOutgoing(dir, changed), /conflict|different|invalid|match/i);
  const raw = readFileSync(join(dir, "outgoing", `${prepared.message.id}.json`), "utf8");
  assert.equal(raw.includes(config.secretKey), false);
  assert.equal(statSync(join(dir, "outgoing", `${prepared.message.id}.json`)).mode & 0o777, 0o600);
});
