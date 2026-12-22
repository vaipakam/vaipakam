## Price confidence readings follow a fixed order

The keeper records the hourly readings an asset's confidence tier is earned from. It now takes them in a fixed order on every run: the assets the operator names come first, then the assets of active loans, then the assets that only an open offer or an Auto-lend slot names.

The last group is limited to twelve assets an hour on each network, taken by turns, and an Auto-lend slot counts only while its owner's lending balance can fund its smallest fill. The keeper states how many assets wait for a later hour.
