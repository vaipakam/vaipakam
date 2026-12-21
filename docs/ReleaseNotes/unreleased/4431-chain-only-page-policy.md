## Chain-only copy: page policy and browser wallets only (#4431, PR #4633)

The chain-only copy of the app, the one that will be published on IPFS with
each release, now carries its own content security policy as the first
element of its page. It loads scripts and styles from the copy only, allows
no inline script or inline style beyond a hashed list, frames nothing, and
may connect only to the copy itself and the public chain endpoints of the
networks it serves.

To keep that policy without exceptions, the copy offers only wallets that
announce themselves in the browser (a desktop extension, or a mobile
wallet's own browser). QR-code connections and the hosted app's wallet
dialog are not part of the copy, and the disclosure line on every screen
says so. A phone browser with no wallet sees that line and a button to copy
the link, to open it inside a wallet app.

The Rate Desk's chart draws its own styles, so the copy shows a table of the
figures instead, each with the time it was read, and "unknown" where the
figure needs a service the copy does not use.

A new check, run on a built copy, refuses a page without the policy, any
bundle code that injects styles or names one of our services, and any policy
violation while the main screens load and a browser wallet connects. The
hosted app is unchanged.
