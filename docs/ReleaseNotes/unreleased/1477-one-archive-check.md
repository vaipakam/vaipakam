## Thread — The backup and the restore ask the same first questions of an archive (advances #1477, #4944)

Before either looks inside an archive, the nightly backup and the restore converter now ask the same four things. Every table's columns are named exactly as the database names them, each once. Every row's key is in its column's own type. The list of migrations is a list of migration names, each once. Every table whose migration ran is there. The restore refuses an archive that fails one before it writes a file; the nightly publishes nothing, or, where one row's key is at fault, names that row for the operator to repair.

The list of keys is stated once, with each column's type, and a test compares it with the database the migrations build, so a new table cannot be archived without it.

The nightly now reads the recorded service errors and their hourly counts together, so an archive holds both as of one moment.

An archive from before backups stated their migrations is read as before: a table it predates is only warned about.

Support tickets stay out of the monthly and yearly archives by design.
