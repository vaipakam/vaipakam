## Agent: every page-facing route is behind the one origin rule (#4911)

The agent's diagnostics record (`/diag/record`) and three public reads (whether the 1inch key is held, whether Push can be sent, and whether passkey sign-up is open) were served ahead of the agent's one origin rule. The reads answered any site, and the diagnostics record answered another site's browser preflight with a success that named no allowed origin, instead of refusing it. Browsers still refused to send, so nothing was exposed, but the routes did not follow the rule every other page-facing route follows.

They now sit behind it. Another site's preflight and request to any page-facing route are refused, the apps we deploy are answered as before, and only the server and embed callers (the Telegram webhook, the keeper's routes and the Frames) are answered ahead of the rule. A test refuses any other route placed ahead of it.

Closes #4911
