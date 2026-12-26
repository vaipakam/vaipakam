## Thread — A test alert can be sent from a linked wallet at any time (PR #5238)

The Alerts card in Settings now offers "Send a test alert" whenever the alert service says that Telegram is linked for the wallet. Until now the button was there only during linking, so somebody who had linked earlier had no way to check that alerts still arrive.

The test asks for a free signature, like the other Telegram actions. The card keeps showing which account is linked. If the service holds no chat any more, the card says that Telegram is not linked and offers to link it.

The bot's messages now name the network, such as Base Sepolia, where they showed its number.
