## Thread — A provider's spent limit never holds a page to the RPC proxy (PR #5168)

The connected apps read a network through our read-only proxy and, when it can't answer, through the network's public endpoint. When the provider behind the proxy refuses a call with an HTTP error, the proxy answers with one too, and the app moves on.

A provider may instead refuse inside an ordinary answer, with an error code of its own. The apps move on from those as well, except for the few codes that mean a transaction was rejected or a user refused to sign. The proxy forwards reads only, so such a code can only mean that the read wasn't served. The proxy now passes it on as a failed read, and the app tries the public endpoint.

A contract's own refusal is unchanged: it is a real answer and is shown as one.
