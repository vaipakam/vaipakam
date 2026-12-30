## The keeper compares the vaults' pause record with the platform's pause log

The vaults read the platform's manual pauses from a record of their own. A new keeper step compares that record with the platform's pause log once an hour on each network that has one. When the record is behind, the keeper calls the step anyone may call to bring it into step. While the two differ, the operators get an alert, again once a day, that says what differs.

It doesn't make that call when the platform reports a pause that its own log speaks against. The alert then says that the call was not made, and why. If the record itself holds a pause the log doesn't have, that doesn't hold the call back for a real one, since owners would then only wait longer for their escape. The call replaces the wrong entry, so the operators are told of it first, and that alert is never cleared by itself.

A record of too much paused time is told again only when it has grown.

A read that fails is never taken for "no pause". After three hours without a finished comparison the operators are told that too.

The step moves no funds and pays only the network fee. It has its own switch, `PAUSE_RECORD_ENABLED`, and ships switched off. Networks without the record are left alone.
