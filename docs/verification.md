# Verification

Verified on November 13, 2026, using macOS and Node.js 25.8.2.

## Automated checks

- 34 tests pass: identity preservation and private files, concurrent initialization/acknowledgement, contacts and public-address validation, NIP-59 encryption/validation, tamper and impersonation rejection, bounded messages including JSON-escaping expansion, retry deduplication, explicit read state, watch pagination, WebSocket authentication/timeout/rejection behavior, recipient relay network restrictions, independent-user offline messaging, and modern/legacy MCP stdio calls.
- Biome lint passes with its recommended rules.
- TypeScript build passes, with source maps disabled.
- Package allowlist check passes: compiled JavaScript and public documentation only; no keys, configs, source maps or environment files.
- Runtime dependency audit reported no known vulnerabilities at verification time.

## Internet test

`node scripts/smoke-internet.mjs` passed at **2026-11-13T23:14:18.424Z**.
It created two disposable identities in separate directories, used a new CLI
process for every operation, and removed their private local state afterward.

- Recipient was offline when the sender published.
- Receiver and sender copies were accepted by both `wss://relay.primal.net` and `wss://relay.ditto.pub`.
- Recipient retrieved and decrypted the message after starting a new process.
- Retrying the exact event did not create a second message.
- Explicit acknowledgement removed the message from unread results.
- The second identity replied, and the first retrieved that reply.
- No relay failures occurred during the successful round trip.

Earlier candidates failed: relay.damus.io returned HTTP 521 and nos.lol timed
out while publishing. They were removed from the defaults. This is why the
internet test is separate from the local integration suite. Availability and
retention can change; this result is not a service-level guarantee.

## Review

Astra reviewed the implementation independently and identified private-network
relay access, unread watch pagination, AUTH response ordering, and missing
retry IDs on discovery errors. Each was fixed with a regression test that
failed before the fix and passed afterward.

The required `codex review --uncommitted` identified encrypted message-size
expansion and address-shaped contact aliases. Both were reproduced and fixed
with regression tests. The reviewer could not bind loopback sockets in its
sandbox; the complete suite was run separately with that permission and passed.

Claude's initial consultation was blocked by the account's usage limit. No
Claude endorsement is claimed. A retry is planned after the reported reset.

## Reproduce

```sh
npm ci --ignore-scripts
npm run lint
npm test
npm run build
node scripts/check-package.mjs
# Optional public-network test, using disposable identities only:
node scripts/smoke-internet.mjs
```

The CI workflow also runs on Linux/macOS with Node 22/24. Its status should be
checked on GitHub; configuring a matrix alone does not prove those runs passed.
