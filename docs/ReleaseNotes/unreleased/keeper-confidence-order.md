## Price confidence readings follow a fixed order

The keeper records the hourly readings an asset's confidence tier is earned from. It now takes them in a fixed order on every run: the assets the operator names come first, then the assets of active loans, then the assets that only an open offer or an Auto-lend slot names.

The last group is limited to twelve assets at once on each network, taken by turns. A turn lasts twice the time a first confidence step takes, 48 hours by default, so an asset has the hours it needs to earn a step within its turn. An Auto-lend slot counts only while its owner's lending balance can fund its smallest fill. The keeper states how many assets wait for a later turn.
