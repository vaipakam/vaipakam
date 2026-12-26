## Thread — The license check reads every import form and follows the grants file

The license check now reads the aliased plain import form, so the licence of a
file imported that way is compared like any other. The rule that the grants
list may only widen now reads which file held the list from the base's own
licensing map, so it still compares after the file is renamed, and it refuses a
base that names a list it does not hold.
