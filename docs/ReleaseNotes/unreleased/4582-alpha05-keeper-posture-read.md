## alpha05 — the keeper's own report of which runners are on (PR #4595)

alpha05's capability service now reads the keeper's posture from the indexer's keeper health route, for the network the reader is on. The loan page's runner lines (standing instructions, exit instructions), the Auto-lend matcher line, the periodic settle line on posting and the protected-account payout queue all read it, so each can now say "on" or "off" with the time the keeper reported, where before every one said "not known".

Only the keeper's own report says a pass is off. A pass with no report, an answer for another network, an answer of the wrong shape, a value the app does not recognise, or a read that fails (no indexer configured, the route not deployed yet, a 503) all leave the pass "not known", and the keeper status as a service reads unknown. A pass reported twice with two different postures is "not known". A failed read clears the last answer instead of showing it as current.

The posture is read every two minutes, apart from the ten-minute read of the Diamond's routed functions, so a pass switched off shows within a few minutes. The indexer itself turns a report the keeper has not refreshed in time into "not known", so a stopped keeper is never repeated as "on". Each origin the build names is tried in order.

The route is merged but goes live with the next indexer deploy, and the keeper's writer of the posture rows is still to land, so until both are out every pass keeps reading "not known", as before.

Advances #4582.
