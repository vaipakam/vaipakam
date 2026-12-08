## Indexer, agent and app — the old app host can now be retired (PR #4372)

The old connected app at defi.vaipakam.com was still serving, only because two sets of links pointed at it: the user guide's ten recovery-page links and the agent's notification and Frame links. Both now point at app.vaipakam.com, so the old host can be redirected there path for path.

The new app answers the old host's link shapes. The old app put its pages under `/app`, so `/app` now opens the home page and `/app/<page>` drops the prefix and opens the same page, keeping its query and anchor. Old aliases such as `/app/nft-verifier` still work. The Terms gate lets `/app/<page>` through only where `<page>` itself is let through, so the prefix does not open any page the gate holds.

The agent's first allowed origin is now app.vaipakam.com. Every deep link it builds (loans, the vault, vault protection) is a page the new app serves. The wallet Frame's drill-in now opens the public position lookup for the wallet it just checked, under the label "See these positions", with no "verifier" naming.

The user guide's recovery links move with the host retirement. They waited because the old recovery form kept its pending-recovery marker in that site's browser storage, which the new site cannot read. The old form signs each recovery with a 30-minute deadline, and the redirect turns the old form off. So 30 minutes after the switch, no old recovery can still go through. In the leftover case, someone signs a recovery on the old host and a second one on the new host within that window. Both share a nonce, so whichever mines first wins and the other reverts, costing its gas. The switch should be made at a quiet hour.

The redirect itself is an owner step in Cloudflare and is not part of this change. defi. and alpha02. stay on the agent and indexer origin lists until the redirect is live.

Closes #4370
