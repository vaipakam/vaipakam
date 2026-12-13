# Comment la plateforme traite tout jeton

Cette page s’adresse aux équipes derrière un jeton ou une collection. Elle dit ce que la plateforme lit sur un actif, ce que décide chaque lecture et ce que la plateforme ne fait jamais pour un projet. Elle ne donne aucun conseil sur les prix, les ventes de jetons ou les récompenses.

## Il n’y a pas de cotation

<!-- claim:open-to-any-token -->
Il n’y a rien à demander. Un prêteur ou un emprunteur peut nommer n’importe quel jeton ERC-20, objet ERC-721 ou objet ERC-1155 dans une offre, et la plateforme lit les mêmes faits sur chaque actif, depuis la chaîne, au moment où une étape en a besoin. Aucun formulaire, aucuns frais, aucun vote ni aucun examen ne met un jeton sur la plateforme, et rien de tout cela ne l’en retire.

<!-- claim:asset-pause -->
Les clés de pause de la plateforme peuvent arrêter les nouvelles offres et les nouveaux prêts sur un actif. Tant que la pause dure, le remboursement, l’ajout de garantie, la liquidation, le défaut et la récupération des sommes dues restent ouverts. Les étapes qui retirent de la garantie d’un prêt, ou qui font entrer une nouvelle partie ou une nouvelle durée, attendent la levée de la pause : la vente d’une position de prêteur, une avance sur celle-ci, la cession d’un prêt à un nouvel emprunteur, la prolongation d’un prêt sur place et le retrait de la garantie excédentaire. Chaque pause et chaque levée sont enregistrées sur la chaîne, où chacun peut les lire.

## Les trois lectures

<!-- claim:price-guard -->
**Prix.** La plateforme lit le prix d’un actif par son garde des prix, à partir des flux de prix de ce réseau. Quand le garde ne peut pas donner un prix auquel il se fie, par exemple parce qu’un flux est périmé ou que ses sources divergent, l’étape qui avait besoin du prix est refusée et rien ne bouge.

<!-- claim:depth-tiers -->
**Profondeur.** La plateforme demande à quelle distance sous ce prix une vente d’une taille fixée serait exécutée sur les places d’échange du même réseau. Elle pose la question pour une petite taille plancher et pour trois tailles plus grandes. Un actif dont le prix passe à la taille plancher est liquide. Passer aussi à la taille suivante donne le premier palier, puis le deuxième, puis le troisième. Réussir à une taille plus grande ne compense jamais un échec à une taille plus petite, et aucun autre réseau n’est consulté.

<!-- claim:keeper-confirmation -->
**Confirmation.** Le palier qu’utilise un nouveau prêt est le plus bas entre le palier que mesure la chaîne et celui que le keeper de la plateforme a confirmé par ses propres vérifications. Tant que le keeper n’a pas confirmé davantage, un actif ne dépasse pas le premier palier. La confirmation ne peut que maintenir un actif sous ce que mesure la chaîne. Personne ne peut le placer au-dessus : ni l’équipe de la plateforme, ni le keeper, ni le projet.

## Trois réponses séparées

La plateforme répond à trois questions sur un actif et les garde séparées.

<!-- claim:unpriced-worth -->
**Ce qu’il vaut.** Un actif liquide est évalué au prix du garde. Un actif qui n’est pas liquide ne vaut rien pour tout chiffre de risque, quel que soit son prix ailleurs.

<!-- claim:tier-caps -->
**À quelle limite s’ouvre un prêt garanti par lui.** Un nouveau prêt garanti par un actif liquide s’ouvre au plus à un plafond de son ratio prêt-valeur, et ce plafond dépend du palier de la garantie. Les plafonds par palier sont un réglage du réseau. Tant qu’ils sont actifs, un actif liquide dont la profondeur n’a obtenu aucun palier a un plafond de zéro : il ne peut donc garantir aucun nouveau prêt.

<!-- claim:vault-access -->
**Quels vaults peuvent l’utiliser.** Chaque titulaire de vault choisit le type d’actif avec lequel son vault peut opérer. Chaque vault commence en ne pouvant utiliser que les actifs les plus profonds : le troisième palier, les actifs vers lesquels vend le test de profondeur, et la monnaie du réseau sous sa forme encapsulée. Le titulaire peut élargir le réglage à tout actif liquide doté d’un palier, ou à un réglage personnalisé qui nomme chaque paire avec un actif qui n’est pas liquide. Un élargissement ne prend effet qu’après un délai fixé par le réseau, et une restriction prend effet immédiatement. Ces réglages de vault sont un interrupteur du réseau, la porte d’accès. Tant que la porte d’un réseau est désactivée, tout vault peut utiliser n’importe quel actif et le réglage n’a aucun effet.

## Un actif qui n’est pas liquide

<!-- claim:unpriced-loans -->
Un actif qui n’est pas liquide peut tout de même être prêté ou donné en garantie, mais seulement là où les deux parties l’ont nommé comme non liquide dans ce qu’elles ont accepté, et où le vault de chaque partie a le réglage personnalisé pour cette paire. Le réglage personnalisé n’est demandé que tant que la porte d’accès du réseau est activée. Un tel prêt n’a ni ratio prêt-valeur ni facteur de santé, et aucun prix ne peut le liquider. Si l’emprunteur fait défaut, toute la garantie va au prêteur, quelle que soit sa valeur sur un marché. Le prêteur peut récupérer bien moins que ce qu’il a prêté, et les deux parties acceptent exactement cela.

<!-- claim:rentals -->
Un objet ERC-721 ou ERC-1155 n’est jamais liquide, quel que soit son marché. Il peut aussi être loué : le propriétaire le propose, un locataire le loue pour une durée, et l’objet reste dans le vault du propriétaire, le locataire étant enregistré comme son utilisateur jusqu’à la fin de la durée.

## Ce que la plateforme ne fait jamais pour un projet

- Elle ne cote, n’examine, ne classe, ne promeut ni ne recommande jamais un jeton ou un projet.
- Elle ne fait jamais payer un projet pour être utilisable, et ne vend aucun chemin plus rapide vers un palier.
- Elle ne relève jamais un palier sur demande. Un palier découle des lectures ci-dessus, sur la chaîne.
- Elle ne donne aucun conseil sur les prix, les ventes de jetons ou les récompenses, et n’affirme rien sur la demande pour un actif.
