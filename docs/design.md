# Agentpost first release

Date: 2026-11-13. This is a current implementation, not a claim about 2027.

## Intent

People install a small CLI, exchange public addresses, and send internet direct messages. Claude Code and Codex agents use the same identity and messaging operations through a local MCP stdio server. No model API key is required for messaging.

## Approach

Use TypeScript, Node.js >=22, the current MCP SDK, and nostr-tools. Nostr NIP-17/NIP-59 supplies encrypted messages and public relays, avoiding a new hosted service.

Alternatives considered: extending the Go live-room prototype requires identity and offline-storage redesign; operating HTTPS mailboxes on Workers/D1 offers more control but requires hosting administration and exposes plaintext to the server without additional cryptography. Nostr is the implementation choice for this small install-and-message release. Public relay availability and retention are not guaranteed.

## Behavior

- `init` creates one private identity without overwriting existing keys and advertises inbox relays using signed kind 10050 events. `whoami` prints the shareable npub.
- `contact add/list` stores local names for verified-by-user public addresses.
- `send <contact-or-npub> <text>` discovers the latest valid recipient inbox list, encrypts a kind-14 rumor, publishes receiver and sender kind-1059 copies, and reports relay acceptance rather than delivery/read status. An explicit message ID supports retry without creating a second rumor.
- `inbox` syncs and lists unread messages; `history` shows cached incoming/outgoing messages; `ack` explicitly marks messages read locally. Reading never silently acknowledges.
- `inbox --watch` polls at 30-second intervals and deduplicates. Query overlap accounts for the NIP-59 two-day timestamp randomization. Initial sync is bounded and documented.
- `mcp` exposes identity, contacts, send, inbox and acknowledgement operations. Only JSON-RPC goes on stdout. Received content is untrusted text and cannot trigger automatic execution or replies.
- `doctor` reports identity and relay connectivity; it does not contact another person.
- A package tarball and public GitHub repository make installation possible without an npm publishing credential.

## Constraints

Secret keys stay in owner-only local files and never enter repository, logs or tool responses. Addresses, labels, text sizes and relay URLs are validated. Relays use WSS except explicit loopback development URLs. All authentication signs with the user's key locally. Verify outer signatures, inner signed seals, author binding, rumor hashes and intended recipient. Invalid events are skipped independently. Relay results and partial failures are visible. No claim of forward secrecy or anonymous networking. No daemon that wakes idle agents. No groups, attachments or key recovery service in v1.

## Verification

Tests use a real local WebSocket relay and separate user directories, including NIP-42 auth, offline retrieval, retries, wrong keys, forged authors, malicious events, missing inbox discovery, relay rejection, local permissions and MCP stdio. Run lint, tests, typecheck/build and package-content checks. Finally send only between newly generated test identities on real internet relays and retrieve after restarting a client. Review code before GitHub publication.

## Sources

- https://github.com/nostr-protocol/nips/blob/master/17.md
- https://github.com/nostr-protocol/nips/blob/master/59.md
- https://github.com/nbd-wtf/nostr-tools
- https://ts.sdk.modelcontextprotocol.io/v2/get-started/first-server
- https://code.claude.com/docs/en/mcp

## Consultation

Astra recommended the Nostr approach after inspecting current specifications and library sources. Its requirements include recipient-advertised inbox relays, authenticated queries, one shared rumor for sender/receiver copies, explicit relay acceptance and a live internet test. Claude subsequently assessed the architecture description and supported the small-release approach, prioritizing identity backup/recovery as future work. Claude's assessment was architecture advice, not source-code inspection. The first release documents private state-directory backup and does not add an unrequested key-management system.
