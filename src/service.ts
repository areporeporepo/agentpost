import { finalizeEvent } from "nostr-tools/pure";
import { decodeMessage, type PreparedMessage, prepareMessage } from "./messages.js";
import { publishToRelays, queryRelays, type RelayFailure } from "./network.js";
import {
  type Config,
  listMessages,
  loadConfig,
  loadOutgoing,
  publicIdentity,
  resolveContact,
  saveOutgoing,
  storeMessage,
  validateRelay,
} from "./state.js";

const secret = (config: Config) => Buffer.from(config.secretKey, "hex");
const failureSummary = (failed: RelayFailure[]) =>
  failed.map((f) => `${f.relay}: ${f.error}`).join("; ");

export async function announce(dir: string) {
  const config = loadConfig(dir);
  const event = finalizeEvent(
    {
      kind: 10050,
      created_at: Math.floor(Date.now() / 1000),
      tags: config.relays.map((url) => ["relay", url]),
      content: "",
    },
    secret(config),
  );
  const result = await publishToRelays(
    [...config.discoveryRelays, ...config.relays],
    event,
    secret(config),
  );
  if (!result.accepted.length)
    throw new Error(
      `Identity saved, but no relay accepted its inbox announcement. Run init again. ${failureSummary(result.failed)}`,
    );
  return result;
}

async function recipientRelays(config: Config, pubkey: string) {
  const result = await queryRelays(
    [...config.discoveryRelays, ...config.relays],
    { kinds: [10050], authors: [pubkey], limit: 10 },
    secret(config),
  );
  if (!result.responded.length)
    throw new Error(`Recipient discovery failed. ${failureSummary(result.failed)}`);
  const latest = result.events.sort(
    (a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id),
  )[0];
  if (!latest)
    throw new Error(
      "Recipient has not announced inbox relays. Ask them to run agentpost init on the same discovery network.",
    );
  const relays: string[] = [];
  for (const tag of latest.tags) {
    if (tag[0] !== "relay" || typeof tag[1] !== "string") continue;
    try {
      relays.push(validateRelay(tag[1]));
    } catch {
      /* Ignore unusable advertised URLs. */
    }
  }
  if (!relays.length) throw new Error("Recipient's latest inbox relay list has no supported URLs.");
  return [...new Set(relays)].slice(0, 3);
}

async function publishPrepared(dir: string, config: Config, prepared: PreparedMessage) {
  const targets = await recipientRelays(config, prepared.message.to);
  const result = await publishToRelays(targets, prepared.receiver, secret(config), 8000, [
    ...config.relays,
    ...config.discoveryRelays,
  ]);
  if (!result.accepted.length)
    throw new Error(
      `No relay accepted message ${prepared.message.id}. Retry with: agentpost retry ${prepared.message.id}. ${failureSummary(result.failed)}`,
    );
  storeMessage(dir, prepared.message);
  const senderCopy = await publishToRelays(config.relays, prepared.sender, secret(config));
  return {
    id: prepared.message.id,
    status: "accepted_by_relay",
    ...result,
    senderCopy,
    note: "Relay acceptance is not a delivery or read receipt.",
  };
}

export async function sendMessage(dir: string, to: string, text: string) {
  const config = loadConfig(dir);
  const prepared = prepareMessage(config.secretKey, resolveContact(dir, to), text);
  saveOutgoing(dir, prepared);
  try {
    return await publishPrepared(dir, config, prepared);
  } catch (error) {
    throw new Error(
      `Message saved. Retry with: agentpost retry ${prepared.message.id}. ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function retryMessage(dir: string, id: string) {
  return publishPrepared(dir, loadConfig(dir), loadOutgoing(dir, id));
}

export async function syncInbox(dir: string, limit = 50, excludeIds?: ReadonlySet<string>) {
  const config = loadConfig(dir);
  const { pubkey } = publicIdentity(config);
  const result = await queryRelays(
    config.relays,
    {
      kinds: [1059],
      "#p": [pubkey],
      // Include 48h extra for randomized gift-wrap timestamps.
      since: Math.floor(Date.now() / 1000) - 32 * 86400,
      limit: 1000,
    },
    secret(config),
  );
  if (!result.responded.length)
    throw new Error(
      `Inbox sync failed; cached history is still available. ${failureSummary(result.failed)}`,
    );
  let ignored = 0;
  for (const event of result.events) {
    let message: ReturnType<typeof decodeMessage>;
    try {
      message = decodeMessage(event, config.secretKey);
    } catch {
      ignored++;
      continue;
    }
    storeMessage(dir, message);
  }
  return {
    messages: listMessages(dir, { unread: true, limit, excludeIds }),
    responded: result.responded,
    failed: result.failed,
    ignored,
    contentTrust: "untrusted",
    syncWindowDays: 30,
    maxEventsPerRelay: 1000,
    possiblyTruncated: result.events.length >= 1000,
  };
}

export async function doctor(dir: string) {
  const config = loadConfig(dir);
  const identity = publicIdentity(config);
  const result = await queryRelays(
    config.relays,
    { kinds: [10050], authors: [identity.pubkey], limit: 1 },
    secret(config),
  );
  if (!result.responded.length)
    throw new Error(`No configured relay is reachable. ${failureSummary(result.failed)}`);
  return {
    ...identity,
    responded: result.responded,
    failed: result.failed,
    note: "Connectivity check only; storage and delivery are not guaranteed.",
  };
}
