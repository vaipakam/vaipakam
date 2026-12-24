## Thread — New app and guide text ships in English first (PR #5174)

Adding or changing text in the main app, the site or the user guides no longer needs the other languages in the same change. Until a text is translated, readers of the other languages see it in English, never an empty place or a key name.

One rule covers every surface: a text that is not translated yet is simply absent from that language's file, and the English is shown in its place. The app already fell back string by string. The user guides now do the same section by section, on the site, in its search, in the published copies and in the app's help sheets.

When an English text changes, its old translations are taken out by a command, so nobody reads a translation of something the English no longer says. A check refuses a guide or site change where that command was not run. The other checks still refuse a translation that is present and wrong: a text the English no longer has, a lost placeholder, a damaged marker, an empty value.

Twenty-seven guide sections and one app sentence had changed in English without their translations following. They now show the English in the other nine languages.

What is waiting for translation is listed in the summary of the checks on every change, and one command prints the list. The same command can refuse any gap; that is the gate to run before mainnet.

> Caveat: a small correction to an English text also takes its translations out, until they are made again.
