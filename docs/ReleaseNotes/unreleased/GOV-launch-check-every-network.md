## The daily launch check covers every listed network, and only its own record

The daily launch check compares each live network with the launch list. It now also says when it could not cover a network. A network on the active list with no deployment record, or an active list that names no network, fails the run and opens an issue of its own; the other networks are still checked.

A deployment record is now read only against its own network. The launch check, the handover, the handover gate and the launch compare the network number in the record with the network they are connected to, and stop with both numbers when they differ. The platform has the same address on every network, so nothing else would tell two of them apart.

The script and the reader of its output now agree on one format. The script prints a format number and how many rows it compared, and the reader accepts one whole output or none: a missing, repeated or unknown line is a check that did not run. The pause log is read by one reader, which judges only the entry open now and reads each field on its own line. Text from the check's settings is never printed, only counted.

The check also reads the figures behind the prices again: the decimal counts of the registered feeds, whether the registered tokens still answer theirs, whether the sequencer's state can be read, and how many cross-checked assets had no reading in the last day.

> Caveat: pinned price versions and the places left for them are reported as unknown, because the price guard has no read for them yet; a token that changed its own decimal count is not told either, because the register keeps only the feed's count.
