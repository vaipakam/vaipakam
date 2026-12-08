## Indexer, agent and app — Telegram link status read from the alert service

The alert service (the agent Worker) has a new owner-only read, `POST /telegram/status`. For one wallet on one network it says whether a Telegram chat is linked and since when. It also says whether a removal or a chat change is waiting under protected mode, and when that takes effect. While the chat being removed has not yet received the notice, it says the wait has not started. The answer comes from the agent's Telegram state object, which is the one record alerts are sent from. It never names the chat.

The read is signed like every other alert request. The wallet signs a free message with its own headline, which names the wallet, the network, the time and the request key. The agent accepts each signed read once, and its age window is the same as for the other alert requests. The read is signed because whether a wallet has Telegram alerts is personal. An open read would also tell anyone when a protected owner's chat is about to change. A state object that cannot be read answers "status unavailable", never "not linked".

The connected app's Alerts card now states the link from this read. A "Check link status" button signs the read. The card then says the chat is linked, not linked, or that a removal or chat change is waiting until a stated time. Before any read, this browser's own record is shown only as unconfirmed ("this browser linked Telegram here earlier; check with the alert service"). After a read, the record follows the answer.

If the service cannot be reached or cannot answer, the card says the status is not known and shows nothing in its place. A test alert that reaches the chat still reads as linked at once, since the service found the chat to send it. That is the only optimistic state left.

The alpha05 alert channels page does the same. Its Telegram card has a check button and states the service's answer, with any waiting removal or chat change and its time. A failed read says the status is not known. The browser's own line appears only before a read or after a failed one, labelled as only what this browser did. A status answer also replaces what an earlier unlink answer said was held on that network.

Closes #3573
