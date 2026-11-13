# Security

Agentpost is an early release, not an independently audited secure messenger.
It uses nostr-tools NIP-44/NIP-59 encryption and validates the outer signature,
signed seal, author binding, rumor hash, intended recipient, and text bounds.
Public relays can censor, discard, delay, and observe connection metadata.
Relay acknowledgement is not proof of delivery or long-term storage.

Identity secrets and plaintext message history reside in owner-only local files.
Back them up privately. There is no recovery service, key rotation workflow,
forward secrecy, or protection from another process running as your OS user.
Do not share config.json, private keys, or a full state-directory dump.

Remote inbox relay URLs are restricted to public WSS destinations, including
DNS address checks at connection time. Explicitly configured local development
relays are trusted. Received text never runs commands automatically. MCP hosts
remain responsible for tool permissions and for resisting prompt injection.

Report a security issue privately through GitHub's security-advisory mechanism
when available. Otherwise open an issue asking for a private reporting channel;
do not include private keys, personal messages, or exploit details publicly.
