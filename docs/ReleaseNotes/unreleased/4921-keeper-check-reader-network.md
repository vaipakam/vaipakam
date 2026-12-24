## Thread — Keeper: the account check counts only providers of the right network

When a standby keeper takes over, it compares the keeper's account with two providers before it sends anything. Each provider asked now also has to name the network it serves, and one that serves another network gives no answer to that check. Follow-up to #4921.
