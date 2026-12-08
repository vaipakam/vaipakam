## alpha05 — Say when outflow alerts are saved but not sent yet

The alert service now says, for each optional setting it keeps, whether it actually sends those alerts yet (#4340). The alpha05 alerts card reads that answer. When the service keeps the vault outflow choice but does not send yet, the card says no alerts go out yet, and says the choice was saved only when this browser saved one. When the service does not say either way, the card says that is unknown rather than implying alerts are flowing.

An answer of the wrong shape is not read as an answer, so the choice is not offered on it.

Advances #3434.
