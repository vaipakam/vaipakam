## A signed order from an account not set up on the network says how to proceed

The offer book now checks a signature from a contract account against the chain. It refuses one from an account that is not set up on the network yet. When it does, the app now says the account is not set up on this network yet. It explains how to set it up: an account wallet usually does this with its first transaction there, and a passkey account by finding it with the passkey. Then the order can be signed again. Previously the refusal showed only its code.

If the offer book could not run that check, the app now says the signature could not be checked against the chain. It treats the result as unknown, not as a refusal, and offers to send the order again.
