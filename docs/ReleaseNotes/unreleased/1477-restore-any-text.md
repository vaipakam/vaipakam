## Thread — A restore writes back any text the database holds (advances #1477, #3918)

The restore script turns an archived row into SQL. It wrote text as a quoted string only, so it refused a value that quoted SQL cannot carry. Such a value is now written as its bytes and comes back as the same text.

A row too large for one statement is imported in pieces. The script split only values that were each over the limit, so a row made too large by two or more values together was refused. It now moves the longest values out of the first statement until that statement fits, and appends each in pieces.

The nightly backup asks the same rules whether an archive restores, so it reports these rows as restorable too.

> Caveat: checked by a full round trip on a local D1 database (backup, conversion, import, comparison), not on the live one.
