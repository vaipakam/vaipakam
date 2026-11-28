## Canonical specification — function comments to one checked standard (PR #4057)

Every function a party can call is now measured against one comment standard of eight parts: purpose, inputs, what must be true before calling, the result and its event, the refusals, the read-only preview to call first, the statement it implements, and an example. A new pre-deploy step reads the compiler's own documentation output and checks it. The standard and an example comment are in `docs/procedures/FunctionCommentStandard.md`.

The check refuses a comment that states something wrong, wherever it is. That covers a statement id that does not exist, is retired or is held, a refusal the function cannot raise, a preview that is not a read-only function, an event that is not declared, and an example typed by hand. Examples are placed by a tool from the specification's worked examples, so until those exist the comment says the example is owed.

A function missing a part is refused only in an enforced path. The refactor adds its new directory there, so its code is written to the standard from the start. The code that ships today is in no enforced path, so a batch change or a facet split is not held up. Its gap is counted instead: 191 of 2,388 callable functions (getters included) meet the standard today.

Every action that names no preview is listed in a generated gap list for the refactor, 786 today. The ABI export rewrites the list, and the check refuses a stale copy.

Not yet compared: an input's unit and range against the input table, and an example's figures against the worked example. Neither source exists yet. The generated "Calling the contracts directly" reference and the wallet description files follow in later changes.

Advances #3951.

> Caveat: the unit, range and example comparisons wait for the input tables (#3950) and the worked examples (#3949).
