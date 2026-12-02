## Rate reference thread — outside-source reads in the price guard, hardened

This change follows the price guard's safe read. Every outside source the oracle code asks now goes through that one read. Each call has a fixed gas bound, at most the length the caller expects is copied, and every word is checked. Any other reply is a failed read, and the read that asked never reverts because of it.

Tellor is read in the shape its deployed oracle answers with: a found flag, the value and its time. A reply in any other shape counts as no information. When a new Tellor source is set, the check accepts that shape, either with a reading or with nothing found.

The rate readers now use the same read: the per-second utilisation market reader, the annual-rate reader and the vault-share reader. A market or vault answering in another shape gives no rate. The vault-share reader refuses by name, and the guard reads that refusal as no rate. The feed registry's checks on a newly proposed feed copy only the reply length they expect.

A new pre-deploy check (step 1g2) reads the oracle code's syntax tree. It refuses three things: a `try` on an outside call, a high-level call on a converted address, and a raw call outside the safe read. The few calls to the platform's own code are listed, each with its reason.

Tests now cover every kind of secondary source and each rate reader. The bad replies are short, of another shape, with a bad offset, huge, or a revert. Each one reads as a failed read, the price still stands, and another source still agrees.

Advances #4003.
