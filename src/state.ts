import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { decode, npubEncode } from "nostr-tools/nip19";
import { getConversationKey } from "nostr-tools/nip44";
import {
  generateSecretKey,
  getPublicKey,
  type NostrEvent,
  validateEvent,
  verifyEvent,
} from "nostr-tools/pure";
import { decodeMessage, type PreparedMessage, type StoredMessage } from "./messages.js";

export interface Config {
  secretKey: string;
  relays: string[];
  discoveryRelays: string[];
}

export const DEFAULT_RELAYS = ["wss://relay.primal.net", "wss://relay.ditto.pub"];
export const DEFAULT_DISCOVERY_RELAYS = [...DEFAULT_RELAYS, "wss://auth.nostr1.com"];

const HEX_ID = /^[0-9a-f]{64}$/;
const CONTACT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const ADDRESS_CHECK_KEY = new Uint8Array(32);
ADDRESS_CHECK_KEY[31] = 1;

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function privateDirectory(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory())
    throw new Error("State path must be a directory, not a symlink");
  chmodSync(dir, 0o700);
}

function readJson(file: string): unknown {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0)
      throw new Error("State files must be regular owner-only files (0600)");
    if (stat.size > 2 * 1024 * 1024) throw new Error("State file exceeds the size limit");
    try {
      return JSON.parse(readFileSync(fd, "utf8"));
    } catch {
      throw new Error(`Invalid JSON in state file ${basename(file)}`);
    }
  } finally {
    closeSync(fd);
  }
}

// Link a complete private temporary file into place: exclusive creation without partial reads.
function createJson(file: string, value: unknown): boolean {
  privateDirectory(dirname(file));
  const temporary = join(dirname(file), `.${basename(file)}.${randomUUID()}.tmp`);
  const fd = openSync(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeFileSync(fd, `${JSON.stringify(value)}\n`, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(temporary, file);
    return true;
  } catch (error) {
    if (hasCode(error, "EEXIST")) return false;
    throw error;
  } finally {
    unlinkSync(temporary);
  }
}

function immutableJson(file: string, value: unknown): void {
  if (!createJson(file, value) && JSON.stringify(readJson(file)) !== JSON.stringify(value)) {
    throw new Error(`Immutable state conflict for ${basename(file)}`);
  }
}

function relayList(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((item) => typeof item !== "string")
  ) {
    throw new Error("Configure at least one valid relay URL");
  }
  return [...new Set(value.map(validateRelay))];
}

export function configDir(): string {
  return process.env.AGENTPOST_HOME
    ? resolve(process.env.AGENTPOST_HOME)
    : join(homedir(), ".config", "agentpost");
}

export function initialize(dir: string, relays?: string[]): Config {
  privateDirectory(dir);
  const file = join(dir, "config.json");
  if (existsSync(file)) return loadConfig(dir);
  const config: Config = {
    secretKey: Buffer.from(generateSecretKey()).toString("hex"),
    relays: relayList(relays ?? DEFAULT_RELAYS),
    discoveryRelays: relayList(relays ?? DEFAULT_DISCOVERY_RELAYS),
  };
  createJson(file, config);
  return loadConfig(dir);
}

export function loadConfig(dir: string): Config {
  let value: unknown;
  try {
    value = readJson(join(dir, "config.json"));
  } catch (error) {
    if (hasCode(error, "ENOENT"))
      throw new Error("Identity is not initialized; run agentpost init");
    throw error;
  }
  if (!record(value) || typeof value.secretKey !== "string" || !HEX_ID.test(value.secretKey)) {
    throw new Error("Invalid identity configuration");
  }
  try {
    getPublicKey(Buffer.from(value.secretKey, "hex"));
  } catch {
    throw new Error("Invalid identity secret key");
  }
  return {
    secretKey: value.secretKey,
    relays: relayList(value.relays),
    discoveryRelays: relayList(value.discoveryRelays),
  };
}

export function publicIdentity(config: Config): {
  address: string;
  pubkey: string;
  relays: string[];
} {
  const pubkey = getPublicKey(Buffer.from(config.secretKey, "hex"));
  return { address: npubEncode(pubkey), pubkey, relays: [...config.relays] };
}

export function parseAddress(address: string): string {
  try {
    let pubkey: string;
    if (/^[0-9a-fA-F]{64}$/.test(address)) pubkey = address.toLowerCase();
    else {
      const result = decode(address);
      if (result.type !== "npub") throw new Error("Not a public address");
      pubkey = result.data;
    }
    // This rejects encodings of x coordinates that are not valid secp256k1 public keys.
    getConversationKey(ADDRESS_CHECK_KEY, pubkey);
    return pubkey;
  } catch {
    throw new Error("Invalid address; use an npub or 64-digit hexadecimal public key");
  }
}

export function validateRelay(input: string): string {
  try {
    if (typeof input !== "string" || /[\s\p{Cc}]/u.test(input) || input.includes("#")) {
      throw new Error("Invalid URL");
    }
    const url = new URL(input);
    const loopback =
      url.hostname === "localhost" ||
      url.hostname === "[::1]" ||
      /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
    if (url.protocol !== "wss:" && !(url.protocol === "ws:" && loopback))
      throw new Error("TLS required");
    if (url.username || url.password || /^[a-z]+:\/\/[^/?#]*@/i.test(input))
      throw new Error("Credentials forbidden");
    return url.pathname === "/" ? `${url.protocol}//${url.host}${url.search}` : url.href;
  } catch {
    throw new Error(
      "Invalid relay URL; use wss:// (or ws:// on loopback), without credentials or fragments",
    );
  }
}

function contactFile(dir: string, name: string): string {
  if (!CONTACT_NAME.test(name) || /^npub/i.test(name) || /^[a-f0-9]{64}$/i.test(name))
    throw new Error(
      "Contact name must be 1–64 letters, digits, dots, underscores, or hyphens; public-key names and the npub prefix are reserved",
    );
  return join(dir, "contacts", `${name}.json`);
}

export function addContact(dir: string, name: string, address: string): void {
  const file = contactFile(dir, name);
  const contact = { name, address: npubEncode(parseAddress(address)) };
  if (!createJson(file, contact) && JSON.stringify(readJson(file)) !== JSON.stringify(contact)) {
    throw new Error("A contact with that name already exists with a different address");
  }
}

function jsonFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((file) => file.endsWith(".json"))
      .sort();
  } catch (error) {
    if (hasCode(error, "ENOENT")) return [];
    throw error;
  }
}

export function listContacts(dir: string): Array<{ name: string; address: string }> {
  return jsonFiles(join(dir, "contacts")).map((file) => {
    const value = readJson(join(dir, "contacts", file));
    if (
      !record(value) ||
      typeof value.name !== "string" ||
      typeof value.address !== "string" ||
      file !== `${value.name}.json`
    ) {
      throw new Error("Invalid stored contact");
    }
    contactFile(dir, value.name);
    return { name: value.name, address: npubEncode(parseAddress(value.address)) };
  });
}

export function resolveContact(dir: string, nameOrAddress: string): string {
  if (/^[0-9a-fA-F]{64}$/.test(nameOrAddress) || nameOrAddress.toLowerCase().startsWith("npub"))
    return parseAddress(nameOrAddress);
  const file = contactFile(dir, nameOrAddress);
  let value: unknown;
  try {
    value = readJson(file);
  } catch (error) {
    if (hasCode(error, "ENOENT"))
      throw new Error("Contact not found; add it or supply an npub address");
    throw error;
  }
  if (!record(value) || value.name !== nameOrAddress || typeof value.address !== "string")
    throw new Error("Invalid stored contact");
  return parseAddress(value.address);
}

function messageId(id: string): string {
  if (!HEX_ID.test(id)) throw new Error("Invalid message ID");
  return id;
}

function storedMessage(value: unknown): StoredMessage {
  if (
    !record(value) ||
    typeof value.id !== "string" ||
    typeof value.from !== "string" ||
    typeof value.to !== "string" ||
    typeof value.text !== "string" ||
    value.text.length === 0 ||
    Buffer.byteLength(value.text, "utf8") > 16 * 1024 ||
    typeof value.createdAt !== "number" ||
    !Number.isSafeInteger(value.createdAt) ||
    value.createdAt < 0 ||
    (value.direction !== "sent" && value.direction !== "received")
  ) {
    throw new Error("Invalid stored message");
  }
  return {
    id: messageId(value.id),
    from: parseAddress(value.from),
    to: parseAddress(value.to),
    text: value.text,
    createdAt: value.createdAt,
    direction: value.direction,
  };
}

export function storeMessage(dir: string, message: StoredMessage): void {
  const value = storedMessage(message);
  immutableJson(join(dir, "messages", `${value.id}.json`), value);
}

export function listMessages(
  dir: string,
  options: { unread?: boolean; limit?: number; excludeIds?: ReadonlySet<string> } = {},
): StoredMessage[] {
  const limit = options.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error("Message limit must be a positive integer");
  const messages = jsonFiles(join(dir, "messages"))
    .map((file) => {
      const value = storedMessage(readJson(join(dir, "messages", file)));
      if (file !== `${value.id}.json`)
        throw new Error("Stored message ID does not match its filename");
      return value;
    })
    .filter(
      (message) =>
        !options.excludeIds?.has(message.id) &&
        (!options.unread ||
          (message.direction === "received" &&
            !existsSync(join(dir, "read", `${message.id}.json`)))),
    );
  messages.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  return options.unread ? messages.slice(0, limit) : messages.slice(-limit);
}

export function acknowledge(dir: string, ids: string[]): void {
  for (const id of ids) {
    messageId(id);
    if (!existsSync(join(dir, "messages", `${id}.json`)))
      throw new Error("Message not found; sync it before acknowledging");
  }
  for (const id of ids) immutableJson(join(dir, "read", `${id}.json`), { id });
}

function preparedMessage(dir: string, value: unknown): PreparedMessage {
  if (!record(value) || !record(value.sender) || !record(value.receiver))
    throw new Error("Invalid outgoing retry state");
  const message = storedMessage(value.message);
  // JSON deserialization strips nostr-tools' verification cache before rechecking wire data.
  const sender = JSON.parse(JSON.stringify(value.sender)) as NostrEvent;
  const receiver = JSON.parse(JSON.stringify(value.receiver)) as NostrEvent;
  const decoded = decodeMessage(sender, loadConfig(dir).secretKey);
  if (JSON.stringify(message) !== JSON.stringify(decoded))
    throw new Error("Outgoing message does not match its sender wrap");
  if (
    !validateEvent(receiver) ||
    receiver.kind !== 1059 ||
    !verifyEvent(JSON.parse(JSON.stringify(receiver)) as NostrEvent) ||
    receiver.tags.filter((tag) => tag[0] === "p").length !== 1 ||
    !receiver.tags.some((tag) => tag[0] === "p" && tag[1] === message.to)
  ) {
    throw new Error("Invalid outgoing recipient wrap");
  }
  return { message, receiver, sender };
}

export function saveOutgoing(dir: string, prepared: PreparedMessage): void {
  const value = preparedMessage(dir, prepared);
  immutableJson(join(dir, "outgoing", `${value.message.id}.json`), value);
}

export function loadOutgoing(dir: string, id: string): PreparedMessage {
  const value = preparedMessage(dir, readJson(join(dir, "outgoing", `${messageId(id)}.json`)));
  if (value.message.id !== id) throw new Error("Outgoing message ID does not match its filename");
  return value;
}
