## Translations job keeps hand translations and the file's register

The Translations workflow translated every string whose English had changed, even when the person who changed the English had already translated it in the same pull request. Its first such pull request replaced hand translations of the chain-only copy notice, and in German, Korean, Chinese and Hindi it switched from formal to informal address, out of step with the rest of each file.

The record a run writes now also names, for each language file, the English it was completed against and the file as that run left it. A run that fails for some languages still records the ones it finished, without moving the English record, so the failed ones are found again. The next run compares each file with the recorded version. A changed string whose translation was edited since then is kept as the person wrote it. The run's own output, including what a pending translations pull request carries forward, is not taken for a hand edit, so a second change to the English is still translated. Records written before this change name no language files, so for those a run reads from git how the file stood when the English was last fully translated. The same rule applies to the user guides, section by section. When the history cannot show that point, the run says so and translates as before.

Each strings request also carries the existing translation of the sections it touches as reference. The model is asked to match its form of address, tone and terms, and to keep the existing wording where the English meaning did not change.

Closes #4808
