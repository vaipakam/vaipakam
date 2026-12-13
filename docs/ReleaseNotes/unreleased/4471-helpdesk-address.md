## Off-chain — one published support address (PR #4472)

The apps and the website now publish helpdesk@vaipakam.com as the only
support address. The address lives in one place, a small contacts module in
the shared library, and every surface reads it from there: the connected
app, the website, alpha05, the privacy page, the code of conduct and the
support links. Changing the address later is a one-line change.

Translated copy no longer carries the address as text. Each locale string
uses a placeholder that the translation layer fills from the same module, so
no language can fall behind when the address changes. Strings read before
the translation layer starts are filled the same way.

The old support address stays an alias that still reaches the team, but it
is no longer shown anywhere. The wording check now refuses it in copy and
docs, apart from dated release notes and the privacy policy file, which
changes with the Terms restart. The security address is unchanged and
separate.

Closes #4471
