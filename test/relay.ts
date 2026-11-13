import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { matchFilter } from "nostr-tools/filter";
import { type Event, verifyEvent } from "nostr-tools/pure";
import { WebSocketServer } from "ws";

// Real socket protocol fixture: stores signed events, authenticates queries and
// replays stored events after a client disconnects. No production transport mocks.
export async function testRelay(
  options: {
    auth?: boolean;
    reject?: boolean;
    silent?: boolean;
    delayedAuthFailure?: boolean;
  } = {},
) {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const events = new Map<string, Event>();
  let authentications = 0;
  server.on("connection", (socket) => {
    const challenge = randomUUID();
    let authenticated = false;
    let deferredRequest: string | undefined;
    const send = (data: unknown) => socket.send(JSON.stringify(data));
    if (options.auth) send(["AUTH", challenge]);
    socket.on("message", (raw) => {
      const [type, id, filter] = JSON.parse(raw.toString());
      if (options.silent) return;
      if (type === "AUTH") {
        const valid =
          verifyEvent(id) &&
          id.kind === 22242 &&
          id.tags.some((t: string[]) => t[0] === "challenge" && t[1] === challenge) &&
          id.tags.some((t: string[]) => t[0] === "relay" && t[1] === url);
        authenticated = valid;
        if (valid) authentications++;
        send(["OK", id.id, valid, valid ? "" : "invalid auth"]);
        if (deferredRequest) send(["CLOSED", deferredRequest, "auth-required: authenticate"]);
      } else if (type === "EVENT") {
        const valid = !options.reject && verifyEvent(id);
        if (valid) events.set(id.id, id);
        send(["OK", id.id, valid, valid ? "stored" : "blocked: test policy"]);
      } else if (type === "REQ") {
        if (options.auth && !authenticated) {
          if (options.delayedAuthFailure) {
            deferredRequest = id;
            return;
          }
          send(["CLOSED", id, "auth-required: authenticate"]);
          return;
        }
        for (const event of [...events.values()]
          .filter((e) => matchFilter(filter, e))
          .sort((a, b) => b.created_at - a.created_at)
          .slice(0, filter.limit ?? 1000)) {
          send(["EVENT", id, event]);
        }
        send(["EOSE", id]);
      }
    });
  });
  return {
    url,
    events,
    get authentications() {
      return authentications;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const socket of server.clients) socket.terminate();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
