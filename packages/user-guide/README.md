# @vaipakam/user-guide

The Basic and Advanced user guides in every language, in one place (#4518).
The site renders them at `/help/basic` and `/help/advanced`, the app's info
icons show one section at a time, and the help desk (#4466) indexes them.

## Files

- `content/userguide/<Mode>.<locale>.md`: the guides. English is the source;
  the other nine languages follow it through translation. A section a language
  does not have yet is shown in English.
- `statements.lock.json`: for each section that names canonical statements,
  the approval hash of each statement when the section was last checked
  against it (#4516 item 6).
- `basic.english.lock.json`, `advanced.english.lock.json`: a hash of each
  English section as the present translations were made from.
- `src/segments.mjs`: a guide cut at its anchors, and the English put in for a
  section that is not translated yet (`completeGuide`).
- `src/sections.mjs`: the one reader of a guide's sections (`parseGuide`,
  `sectionMarkdown`).
- `src/files.ts` (every file, eager) and `src/lazy.ts` (one chunk per file):
  the browser side, as Vite modules.
- `src/paths.mjs`: the folders, for build scripts.
- `bin/check.mjs`: the check, run by the site's typecheck.

## Writing a section

A section is a `##` chapter or `###` section whose heading has its anchor on
the line before. The anchor is the same in every language and never changes:
the app's info icons and links point at it.

```markdown
<a id="dashboard.your-vault"></a>

### Your Vaipakam Vault

<!-- statements: PLT-001, VLT-080 -->

<!-- summary -->

One paragraph, at most 280 characters, that answers the question on its own.

The rest of the section.
```

Both markers are optional and, when present, come right after the heading in
that order. A translated section carries the same markers as English: the same
statement ids, and a summary wherever English has one.

Write the English only. After an edit, run
`pnpm --filter @vaipakam/i18n sync-english` and commit what it changes: it takes
the translations of the edited sections out, so readers get the English until
they are translated again. The check refuses a forgotten run.

## The statement lock

When a section names a statement, the check asks for the section's entry in
`statements.lock.json`:

```json
{ "sections": { "Basic:dashboard.your-vault": { "PLT-001": "dbf21e15dcf21bb3" } } }
```

The hash is the statement's approval hash in `docs/CanonicalSpec/record`. If
the owner later approves a changed statement, its hash changes and the check
fails until the section is rechecked and the lock updated.
While a recheck is under way, an entry may read `{ "recheck": <issue> }`;
`bin/check.mjs --pre-mainnet` refuses any such entry. A held statement
(900 to 999) is never named. Sections that name no statement are counted, not
refused.
