## Position tokens — the description names the genuine contract

Every position token's description now ends with one sentence: "Only the
Vaipakam contract <address> on this network is genuine; names and pictures can
be copied." The address is the position token contract's own, written with its
checksum as wallets and marketplaces show it, so a buyer can compare it with the
collection a marketplace shows. A copied collection can reuse the name and the
pictures, but not that address. The sentence states a fact and makes no safety
claim.

The base for the tokens' `external_url` link is now checked when an admin sets
it. It must start with `https://`, hold only plain printable characters with no
quote or backslash, and not end in a slash; anything else is refused with an
error that names the first character at fault. An empty base still clears the
link. The base is the app's origin, with no path; the setter's notes, the
configuration script and the deploy runbook say so.

The collection description no longer uses the retired positioning label.

Closes #4362. Advances #4306 (part 1, the collection description).
