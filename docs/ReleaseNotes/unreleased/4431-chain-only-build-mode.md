# App: a chain-only build mode, first part (#4431)

The app can now be built as a copy that reads only the chain. That copy is meant to be published on IPFS with each release, so users can still reach their positions and the recovery page when our hosting is down.

The mode is selected at build time. It refuses to build if any of our own service addresses is set: the indexer, the agent or the read proxy. It also refuses any per-network provider address, so a copy that anyone can download carries no provider key. Instead it reads the public network endpoints the app already falls back to.

The copy routes on the part of the address after "#", because an IPFS gateway cannot send every path to the app. Its files are linked relative to the page. It installs no service worker and removes none: on a shared gateway address, those would reach other sites' pages. The "Skip to content" link now moves focus to the page content itself instead of changing the address, so in the copy it no longer replaces the route; it behaves the same in the hosted app.

The hosted app is unchanged. Still to come: the page security policy for the copy, the check that the copy contacts none of our services, the content-hash job, and the website line that states the current hash.
