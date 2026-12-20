# App: where the chain-only copy starts, and the line it shows (#4431)

The chain-only copy now checks, before it reads any browser storage or reaches a wallet, whether it has a browser origin of its own.

It starts at the root of its address: a subdomain gateway address, a local IPFS node, a browser that opens ipfs:// links, or localhost. Under a path such as /ipfs/<content id>/ it does not start. Such an address gives every piece of content on the gateway the same origin, so other content there could read what the copy stores. In that case the copy explains how to open itself at its own address. The copy never tries to recognise particular gateways.

It also does not run inside another page's frame, and it treats a frame whose outer page cannot be read as a frame. A page policy delivered in the HTML cannot forbid framing, so this check is in the code.

The copy's page has no inline scripts. It starts from its own boot file, which loads the app only after these checks pass. If the app has not appeared after 20 seconds, the page itself says so and offers a reload, with no script, so the notice shows even when the boot file never arrives.

Every screen of the copy states that it reads only the chain, through the user's wallet or public network endpoints. It also states that those endpoints see what the user looks up, that features needing our services are off, and that a mobile wallet's relay sees connection details but never the user's keys.

The hosted app is unchanged.
