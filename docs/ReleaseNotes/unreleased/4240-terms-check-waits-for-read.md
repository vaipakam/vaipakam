## Thread — Terms check waits for its first read (PR #4241)

The connected app checks that a wallet has accepted the Terms before every write that opens or adds to a position. It checked only the answer already held in the page. The Terms read goes out a few seconds after the page loads, so a click that came first was refused with "we couldn't confirm the Terms". Users who acted quickly hit that refusal, and the vault-protection end-to-end scenario failed on it now and then.

Now, when the answer is not in yet, the check waits for it. It joins the read that is already running, or starts one, for up to 20 seconds, then decides by the same rule as before. A wallet that has accepted goes ahead. A wallet that has not is refused. When no answer comes in time, the action is still refused, so the gate stays closed whenever the app does not know.

The same waiting check is used when a transaction is sent and in every flow that asks before an approval: deposits, listings, refinance and offset requests, desk orders and amends, signed fills, the restore buttons on pending requests, the batch listing and refinance panels, the extension reserve and alert enrolment. Each of those buttons stays busy while the check waits, so a second click cannot start a second send.

The alpha05 app does not have this race: it reads the Terms afresh at the moment of signing rather than relying on a cached answer.

Closes #4240
