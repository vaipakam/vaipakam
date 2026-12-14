## Vault VPFI figures leave out VPFI sent in outside the platform (#4271)

VPFI that reaches a vault outside a platform step (a plain transfer from a wallet) counts for nothing: it earns no fee discount and is not the owner's to withdraw until adopted. The fee decision already ignored it, but three places still showed it as the user's: the discount-tier read, the dashboard's vault VPFI figure, and the balance carried by the VPFI deposit and withdrawal events. A user could see a higher tier than any fee would apply.

Each of these now shows the smaller of the vault's own record and what the vault actually holds, through one shared rule. A plain transfer into a vault no longer changes the figure or the tier shown, and a vault holding less than its record shows the holding.

Closes #4271.
