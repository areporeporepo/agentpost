import { randomBytes } from "node:crypto";
import { createRumor, createSeal, createWrap, unwrapEvent } from "nostr-tools/nip59";
import {
  getEventHash,
  getPublicKey,
  type NostrEvent,
  validateEvent,
  verifyEvent,
} from "nostr-tools/pure";

export interface StoredMessage {
  id: string;
  from: string;
  to: string;
  text: string;
  createdAt: number;
  direction: "sent" | "received";
}

export interface PreparedMessage {
  message: StoredMessage;
  receiver: NostrEvent;
  sender: NostrEvent;
}

const HEX_KEY = /^[0-9a-f]{64}$/;
const MAX_TEXT_BYTES = 16 * 1024;
const MAX_WRAP_BYTES = 512 * 1024;

function secretBytes(secretKey: string): Uint8Array {
  if (typeof secretKey !== "string" || !HEX_KEY.test(secretKey)) {
    throw new Error("Invalid secret key");
  }
  const bytes = Buffer.from(secretKey, "hex");
  try {
    getPublicKey(bytes);
  } catch {
    throw new Error("Invalid secret key");
  }
  return bytes;
}

function validateText(text: string): void {
  if (
    typeof text !== "string" ||
    text.length === 0 ||
    Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES
  ) {
    throw new Error("Message text must contain 1 to 16384 UTF-8 bytes");
  }
}

function singleRecipient(tags: string[][]): string {
  const recipients = tags.filter((tag) => tag[0] === "p");
  const recipient = recipients[0]?.[1];
  if (recipients.length !== 1 || !recipient || !HEX_KEY.test(recipient)) {
    throw new Error("A message requires one public-key recipient; groups are unsupported");
  }
  return recipient;
}

export function prepareMessage(secretKey: string, to: string, text: string): PreparedMessage {
  const key = secretBytes(secretKey);
  if (!HEX_KEY.test(to)) throw new Error("Invalid recipient public key");
  validateText(text);
  const from = getPublicKey(key);
  const rumor = createRumor(
    {
      kind: 14,
      created_at: Math.floor(Date.now() / 1000),
      content: text,
      tags: [
        ["p", to],
        ["agentpost-id", randomBytes(16).toString("hex")],
      ],
    },
    key,
  );
  return {
    message: { id: rumor.id, from, to, text, createdAt: rumor.created_at, direction: "sent" },
    receiver: createWrap(createSeal(rumor, key, to), to),
    sender: createWrap(createSeal(rumor, key, from), from),
  };
}

export function decodeMessage(event: NostrEvent, secretKey: string): StoredMessage {
  const key = secretBytes(secretKey);
  const owner = getPublicKey(key);
  if (
    !validateEvent(event) ||
    event.kind !== 1059 ||
    !Number.isSafeInteger(event.created_at) ||
    event.created_at < 0
  ) {
    throw new Error("Invalid gift-wrap event or timestamp");
  }
  if (Buffer.byteLength(event.content, "utf8") > MAX_WRAP_BYTES || event.tags.length > 256) {
    throw new Error("Invalid gift-wrap size");
  }
  // nostr-tools caches verification in a Symbol. Copy only wire fields to force a fresh check.
  const wrap: NostrEvent = {
    id: event.id,
    pubkey: event.pubkey,
    sig: event.sig,
    kind: event.kind,
    created_at: event.created_at,
    tags: event.tags.map((tag) => [...tag]),
    content: event.content,
  };
  if (!verifyEvent(wrap)) throw new Error("Invalid gift-wrap signature");
  if (singleRecipient(wrap.tags) !== owner)
    throw new Error("Gift-wrap recipient does not match this identity");

  let rumor: ReturnType<typeof unwrapEvent>;
  try {
    // The installed NIP-59 implementation verifies the seal signature and author binding.
    rumor = unwrapEvent(wrap, key);
  } catch {
    throw new Error("Invalid encrypted message, seal signature, or author");
  }
  if (!validateEvent(rumor) || rumor.kind !== 14 || "sig" in rumor) {
    throw new Error("Invalid DM rumor kind or schema");
  }
  if (!Number.isSafeInteger(rumor.created_at) || rumor.created_at < 0) {
    throw new Error("Invalid rumor timestamp");
  }
  if (!HEX_KEY.test(rumor.id) || getEventHash(rumor) !== rumor.id) {
    throw new Error("Invalid rumor ID or hash");
  }
  const to = singleRecipient(rumor.tags);
  if (to !== owner && rumor.pubkey !== owner)
    throw new Error("Rumor recipient does not match this identity");
  validateText(rumor.content);
  return {
    id: rumor.id,
    from: rumor.pubkey,
    to,
    text: rumor.content,
    createdAt: rumor.created_at,
    direction: rumor.pubkey === owner ? "sent" : "received",
  };
}
