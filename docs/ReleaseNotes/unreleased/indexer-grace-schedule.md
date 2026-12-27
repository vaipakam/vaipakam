## A failed read no longer becomes the default grace schedule

The indexer now decides that a network has no grace-schedule getter only from
the contract's own answer, not from an error's wording. A stored schedule that
is damaged makes the reminder pass skip that network until the next refresh,
instead of using the default grace.
