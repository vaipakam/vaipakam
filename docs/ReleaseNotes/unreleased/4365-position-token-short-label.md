## Indexer, agent and app — a position token's network and number beside its id (PR #4374)

From the fresh deploy, each network's position token ids start at its chain id times ten billion, so Base token 57 is 84530000000057. Ids then never repeat across networks, though they are long. The app now shows the short form, "#57 · Base", beside the full id. It appears on the position lookup's cards, on a token's own check, and on the position row of a loan's page.

The short form appears only when the id's network is the network the app read it on. An id below ten billion carries no network and shows its full id alone, as does an id whose prefix names another network. The full id is never replaced, because it is what a marketplace or explorer lists. Ids are handled as big integers or decimal strings throughout, never as plain numbers.

Today's testnet Diamonds and the test Diamond mint ids from 1, so nothing visible changes until the fresh deploy sets each network's base.

Part of #4365.
