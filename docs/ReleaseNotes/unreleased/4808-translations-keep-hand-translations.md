## Translations job keeps hand translations and the file's register

The Translations workflow translated every string whose English had changed, even when the person who changed the English had already translated it in the same pull request. Its first such pull request replaced hand translations of the chain-only copy notice, and in German, Korean, Chinese and Hindi it switched from formal to informal address, out of step with the rest of each file.

A run now reads from git how each language file stood when the English was last fully translated. A changed string whose translation was also edited since then is kept as the person wrote it. The same rule applies to the user guides, section by section. When the history cannot show that point, the run says so and translates as before.

Each strings request also carries the existing translation of the sections it touches as reference. The model is asked to match its form of address, tone and terms, and to keep the existing wording where the English meaning did not change.

Closes #4808
