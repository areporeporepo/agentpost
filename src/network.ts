import { randomUUID } from "node:crypto";
import { lookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { type Filter, matchFilter } from "nostr-tools/filter";
import { type Event, finalizeEvent, verifyEvent } from "nostr-tools/pure";
import WebSocket, { type ClientOptions } from "ws";
import { validateRelay } from "./state.js";

export type RelayFailure = { relay: string; error: string };

const privateAddresses = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  privateAddresses.addSubnet(network, bits, "ipv4");
const publicIPv6 = new BlockList();
publicIPv6.addSubnet("2000::", 3, "ipv6");
function publicAddress(address: string) {
  return isIP(address) === 4
    ? !privateAddresses.check(address, "ipv4")
    : isIP(address) === 6 && publicIPv6.check(address, "ipv6");
}

function connectionOptions(
  url: string,
  timeout: number,
  trusted: boolean,
): ClientOptions & { lookup?: LookupFunction } {
  const options: ClientOptions & { lookup?: LookupFunction } = {
    maxPayload: 512 * 1024,
    handshakeTimeout: timeout,
  };
  if (trusted) return options;
  const target = new URL(url);
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  if (target.protocol !== "wss:" || (isIP(hostname) && !publicAddress(hostname))) {
    throw new Error("Recipient relay must use TLS and a public network address");
  }
  // Validate and return the same DNS answers used by the socket, preventing a
  // public-name/private-address trick or a second lookup after validation.
  options.lookup = (name, lookupOptions, callback) => {
    lookup(name, { all: true, verbatim: true }, (error, addresses) => {
      if (error) return callback(error, "");
      if (!addresses.length || addresses.some((item) => !publicAddress(item.address))) {
        return callback(new Error("Recipient relay resolves to a private network address"), "");
      }
      if (lookupOptions.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    });
  };
  return options;
}

// One bounded socket operation per relay. Waiting for a real EOSE or positive OK
// avoids confusing a timeout/disconnect with an empty inbox or accepted message.
function exchange(
  url: string,
  secret: Uint8Array,
  operation: Event | Filter,
  publish: boolean,
  timeout: number,
  trusted = true,
): Promise<Event[]> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(validateRelay(url), connectionOptions(url, timeout, trusted));
    const subscription = randomUUID();
    const events = new Map<string, Event>();
    let finished = false;
    let authId = "";
    let authCount = 0;
    let retryAfterAuth = false;
    let authenticated = false;
    let authRetries = 0;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.terminate();
      if (error) reject(error);
      else resolve([...events.values()]);
    };
    const timer = setTimeout(() => finish(new Error("Relay operation timed out")), timeout);
    const sendOperation = () =>
      socket.send(
        JSON.stringify(publish ? ["EVENT", operation] : ["REQ", subscription, operation]),
      );
    const rejected = (reason: unknown) => {
      const message = typeof reason === "string" ? reason.slice(0, 500) : "Relay rejected request";
      if (message.startsWith("auth-required:") && authRetries === 0) {
        if (authenticated) {
          authRetries++;
          sendOperation();
        } else retryAfterAuth = true;
      } else finish(new Error(message));
    };
    socket.on("open", sendOperation);
    socket.on("error", (error) => finish(error));
    socket.on("close", () => finish(new Error("Relay disconnected before completing request")));
    socket.on("message", (raw) => {
      if (finished) return;
      try {
        const message: unknown = JSON.parse(raw.toString());
        if (!Array.isArray(message)) return;
        const [type, id, value, reason] = message;
        if (type === "AUTH" && typeof id === "string" && id.length <= 1024) {
          if (++authCount > 2)
            return finish(new Error("Relay repeatedly requested authentication"));
          const auth = finalizeEvent(
            {
              kind: 22242,
              created_at: Math.floor(Date.now() / 1000),
              tags: [
                ["relay", url],
                ["challenge", id],
              ],
              content: "",
            },
            secret,
          );
          authId = auth.id;
          socket.send(JSON.stringify(["AUTH", auth]));
        } else if (type === "OK" && id === authId) {
          if (value !== true)
            return finish(
              new Error(`Relay authentication rejected: ${String(reason).slice(0, 500)}`),
            );
          authenticated = true;
          if (retryAfterAuth) {
            retryAfterAuth = false;
            authRetries++;
            sendOperation();
          }
        } else if (publish && type === "OK" && id === (operation as Event).id) {
          if (value === true) finish();
          else rejected(reason);
        } else if (!publish && id === subscription) {
          if (type === "EOSE") finish();
          else if (type === "CLOSED") rejected(value);
          else if (
            type === "EVENT" &&
            events.size < 1000 &&
            verifyEvent(value) &&
            matchFilter(operation as Filter, value)
          )
            events.set(value.id, value);
        }
      } catch {
        // Untrusted malformed events cannot invalidate other messages in a batch.
      }
    });
  });
}

export async function publishToRelays(
  relays: string[],
  event: Event,
  secret: Uint8Array,
  timeout = 8000,
  trustedRelays = relays,
) {
  const unique = [...new Set(relays)];
  const results = await Promise.allSettled(
    unique.map((url) => exchange(url, secret, event, true, timeout, trustedRelays.includes(url))),
  );
  const accepted: string[] = [];
  const failed: RelayFailure[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") accepted.push(unique[index]);
    else
      failed.push({ relay: unique[index], error: String(result.reason?.message ?? result.reason) });
  });
  return { accepted, failed };
}

export async function queryRelays(
  relays: string[],
  filter: Filter,
  secret: Uint8Array,
  timeout = 8000,
) {
  const unique = [...new Set(relays)];
  const results = await Promise.allSettled(
    unique.map((url) => exchange(url, secret, filter, false, timeout)),
  );
  const events = new Map<string, Event>();
  const responded: string[] = [];
  const failed: RelayFailure[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") {
      responded.push(unique[index]);
      for (const event of result.value) events.set(event.id, event);
    } else
      failed.push({ relay: unique[index], error: String(result.reason?.message ?? result.reason) });
  });
  return { events: [...events.values()], responded, failed };
}
