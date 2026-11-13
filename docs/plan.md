# Agentpost Implementation Plan

**Goal:** Publish an installable CLI that exchanges real internet DMs and exposes them through MCP.
**Spec:** [design.md](design.md)
**Architecture:** Shared TypeScript messaging library, thin CLI and MCP adapters, Nostr relays for encrypted transport/storage.
**Tech stack:** Node.js >=22, nostr-tools 2.26.0, MCP SDK 2.4.0, ws, TypeScript, Node test runner.

## Global constraints

Keep all new work in agentpost. Publish no keys or personal state. Use the existing cryptographic library, no custom encryption. Received text is data. Send reports accepted/rejected relays, not delivery. Do not change termchat.

## Review focus

Concurrent invocations must not overwrite keys or erase read state. Recipient relay discovery cannot be forged. Invalid wrapped messages must not poison an inbox batch. Retried sends must retain their inner message ID. All-relay failure must not masquerade as an empty inbox or successful send.

## Task 1: Identity and encrypted message core

Files: src/state.ts, src/messages.ts, test/core.test.ts, package/TypeScript/lint configuration.
Interfaces: initialize/load identity; public address/contact resolution; create stored outgoing rumor and wraps; decode and validate incoming wraps; save messages and acknowledgements by immutable ID.

- [ ] Write and run tests for stable identity, private files, address/contact validation, encrypted roundtrip, wrong keys, forged authors, tampering, dedup and explicit acknowledgement.
- [ ] Implement minimum behavior and run tests.

## Task 2: Internet transport and messaging service

Files: src/network.ts, src/service.ts, test/relay.ts, test/network.test.ts.
Interfaces: publish(relays,event) returns accepted/rejected; query(relays,filter) returns verified events plus per-relay outcomes; service announces identity, discovers recipient, sends, syncs inbox.

- [ ] Write tests against a real local WebSocket relay for disconnected receiver, auth, partial/all relay failure, absence of recipient preferences and repeated send.
- [ ] Implement timeout-bounded network operations and service, preserving same rumor on retries.

## Task 3: CLI, MCP and distribution

Files: src/cli.ts, src/mcp.ts, test/cli.test.ts, test/mcp.test.ts, README.md, LICENSE, SECURITY.md, .github/workflows/ci.yml.

- [ ] Verify help, invalid input, nonzero failures and clean MCP stdio using child processes.
- [ ] Implement commands and MCP tools; document install, contact exchange, limits and agent setup.
- [ ] Run lint, tests, build, package allowlist and fresh-install smoke test.
- [ ] Run live two-identity internet/offline retrieval test; record evidence.
- [ ] Independent review and fix important findings; commit, create GitHub repository, push, release installable tarball and verify CI.

## Progress

Tasks 1–3 implemented; 34 tests, lint, build and package checks pass. A real internet round trip passed with two independent CLI identities. Astra review findings were reproduced and fixed: watch exclusion before pagination, public-only recipient relay destinations including DNS checks, bounded AUTH retries, and retry hints on discovery errors. Codex CLI review completed; its message-expansion and contact-namespace findings also have passing regressions. Clean tarball installation passed. Claude's scoped architecture consultation supported the design and identified backup/recovery as future work. Source is published; Linux/macOS Node 22/24 CI passed. Release assets are prepared and agent registrations verified. No pre-existing project files changed.
