## Auto-lend — the fill preview runs the fill's own checks

The preview of an Auto-lend fill used to keep its own copy of the checks. It now runs the live step's checks and gives their answer, so the two can't differ. When a fill would be refused, the preview hands back the refusal itself, with its figures.

> Caveat: the preview's result carries the refusal as an extra field, so callers must read the new shape.
