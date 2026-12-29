## Thread — A co-signature or a cancel of a waiting payout can be signed and sent by another wallet (#4973)

A signer of a protected account can now sign a co-signature of one waiting payout, or a cancel of it, and let any wallet send it and pay the network fee. Until now a signer had to send both itself, so a signer whose wallet held no network coin could not act. The signer's own call still works.

A signer sees only the message. So the co-signature states the whole payment: whose payout it is, which one, the token, the most that may still be waiting, and who is paid. If any of these differs from the waiting payout, nothing changes. After a payout was released in part, less is waiting, so a co-signature signed before still stands.

Every rule is asked of the signer, never of the sender: it must still be a signer when the message arrives, it never approves a payout to itself, and a signer on the sanctions list may cancel but not co-sign. The sender chooses nothing and receives nothing. A signature is good for one use until its deadline, and the signer can void an unused one, also during a pause.

No funds move in either step: a co-signature lets a later release pay, and a cancel leaves the asset in the vault. One event names who sent the message.

> Caveat: the platform's own sender does not carry these two messages. Another wallet has to send them.
