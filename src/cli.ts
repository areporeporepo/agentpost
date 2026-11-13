#!/usr/bin/env node
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { npubEncode } from "nostr-tools/nip19";
import { startMcp } from "./mcp.js";
import { announce, doctor, retryMessage, sendMessage, syncInbox } from "./service.js";
import {
  acknowledge,
  addContact,
  configDir,
  initialize,
  listContacts,
  listMessages,
  loadConfig,
  publicIdentity,
} from "./state.js";

const HELP = `agentpost — encrypted internet messages for people and their agents

  agentpost init [--relay wss://…]     Create an address and announce its inbox
  agentpost whoami                     Print your shareable public address
  agentpost contact add <name> <npub>   Save someone's address locally
  agentpost contact list               List saved contacts
  agentpost send <name-or-npub> <text>  Send an encrypted direct message
  agentpost retry <message-id>          Retry the exact same outgoing message
  agentpost inbox [--watch]            Sync unread messages; poll every 30s
  agentpost ack <message-id> […]        Mark messages read locally
  agentpost history                    Show locally cached messages
  agentpost relays                     Show configured relays
  agentpost doctor                     Check relay connectivity
  agentpost mcp                        Start MCP stdio tools for Claude/Codex

Options: --json, --limit 1..1000 (inbox/history), --help, --version
State: AGENTPOST_HOME or ~/.config/agentpost (contains your private key).
No server or model API key needed. Relay acceptance is not a read receipt.
`;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      watch: { type: "boolean" },
      relay: { type: "string", multiple: true },
      limit: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean" },
    },
  });
  if (values.version || positionals[0] === "version") return console.log("0.1.0");
  if (values.help || positionals.length === 0) return console.log(HELP);
  const [command, ...args] = positionals;
  const dir = configDir();
  const limit = Number(values.limit ?? 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new Error("--limit must be an integer from 1 to 1000");
  if (values.watch && command !== "inbox") throw new Error("--watch is only available for inbox");
  if (values.relay && command !== "init") throw new Error("--relay is only available for init");
  const output = (value: unknown) =>
    console.log(JSON.stringify(value, null, values.json ? undefined : 2));
  const requireCount = (count: number, usage: string) => {
    if (args.length !== count) throw new Error(`Usage: agentpost ${usage}`);
  };
  switch (command) {
    case "init": {
      requireCount(0, "init [--relay wss://…]");
      const identity = publicIdentity(initialize(dir, values.relay));
      const announcement = await announce(dir);
      output({ ...identity, announcement });
      break;
    }
    case "whoami":
      requireCount(0, "whoami");
      if (values.json) output(publicIdentity(loadConfig(dir)));
      else console.log(publicIdentity(loadConfig(dir)).address);
      break;
    case "contact":
      if (args[0] === "add" && args.length === 3) {
        addContact(dir, args[1], args[2]);
        output({ contacts: listContacts(dir) });
      } else if (args[0] === "list" && args.length === 1) output({ contacts: listContacts(dir) });
      else throw new Error("Usage: agentpost contact add <name> <npub> | contact list");
      break;
    case "send":
      if (args.length < 2) throw new Error("Usage: agentpost send <name-or-npub> <text>");
      output(await sendMessage(dir, args[0], args.slice(1).join(" ")));
      break;
    case "retry":
      requireCount(1, "retry <message-id>");
      output(await retryMessage(dir, args[0]));
      break;
    case "inbox": {
      requireCount(0, "inbox [--watch]");
      const shown = new Set<string>();
      do {
        const result = await syncInbox(dir, limit, values.watch ? shown : undefined);
        const messages = result.messages;
        for (const message of messages) shown.add(message.id);
        if (!values.watch || messages.length || result.failed.length) {
          output({
            ...result,
            messages: messages.map((m) => ({
              ...m,
              from: npubEncode(m.from),
              to: npubEncode(m.to),
            })),
          });
        }
        if (values.watch) await sleep(30_000);
      } while (values.watch);
      break;
    }
    case "history":
      requireCount(0, "history");
      loadConfig(dir);
      output({
        messages: listMessages(dir, { limit }).map((m) => ({
          ...m,
          from: npubEncode(m.from),
          to: npubEncode(m.to),
        })),
      });
      break;
    case "ack":
      if (!args.length) throw new Error("Usage: agentpost ack <message-id> […]");
      acknowledge(dir, args);
      output({ acknowledged: args });
      break;
    case "relays": {
      requireCount(0, "relays");
      const config = loadConfig(dir);
      output({ inbox: config.relays, discovery: config.discoveryRelays });
      break;
    }
    case "doctor":
      requireCount(0, "doctor");
      output(await doctor(dir));
      break;
    case "mcp":
      requireCount(0, "mcp");
      startMcp(dir);
      break;
    default:
      throw new Error(`Unknown command ${JSON.stringify(command)}. Run agentpost --help`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Error: ${message.replace(/\p{C}/gu, " ")}`);
  process.exitCode = 1;
});
