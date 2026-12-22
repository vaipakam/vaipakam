## Thread — The alert bot's name is kept in the repository (PR #4998)

The "Open Telegram" button needs the public name of the alert bot. That name was set in the Cloudflare dashboard, while the alert service's own settings file listed it as empty. A setting the file lists is written again on every deploy, so the next deploy would have cleared the name and the app would have gone back to asking people to copy a code by hand. The file now holds the testnet bot's name. Mainnet will use a separate bot, so a production settings file must name its own.

The check that every service keeps its dashboard settings on deploy now also refuses a setting listed with an empty value, in any service. The setting must either have its value in the file or not be listed there at all.
