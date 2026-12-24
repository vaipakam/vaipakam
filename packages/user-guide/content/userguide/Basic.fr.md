# Vaipakam — Guide utilisateur (Mode Basique)

Explications claires et accessibles de chaque carte de l'application.
Chaque section correspond à une icône d'information `(i)` à côté du
titre d'une carte.

> **Vous lisez la version Basique.** Elle correspond au mode
> **Basique** de l'app (la vue plus simple, avec moins de contrôles
> et des valeurs par défaut plus sûres). Pour une présentation plus
> technique et détaillée, basculez l'app en mode **Avancé** —
> ouvrez les Paramètres (icône d'engrenage en haut à droite) →
> **Mode** → **Avancé**. Les liens « En savoir plus » (i) dans l'app
> ouvriront alors le guide Avancé.

---

<a id="chapter.dashboard"></a>

## Tableau de bord

<a id="dashboard.your-vault"></a>

### Votre Vault

Considère ton **vault** comme ton coffre-fort privé à l'intérieur de
Vaipakam. C'est un petit contrat que toi seul contrôles. Chaque fois
que tu participes à un prêt — soit en déposant un collatéral, soit en
prêtant un actif — les actifs passent de ton wallet vers ce coffre.
Ils ne sont jamais mélangés à l'argent de quelqu'un d'autre. Quand le
prêt se termine, tu les récupères directement.

Tu n'as pas besoin de "créer" un vault toi-même ; l'application en
crée un la première fois que tu en as besoin. Une fois qu'il existe,
il reste comme ton emplacement dédié sur cette chaîne.

<a id="dashboard.your-loans"></a>

### Vos prêts

Chaque prêt auquel tu participes sur cette chaîne apparaît ici — que
tu sois le prêteur (celui qui dépose l'actif à prêter) ou
l'emprunteur (celui qui l'a pris). Chaque ligne est une position.
Clique dessus et tu obtiens le tableau complet : la santé du prêt,
ce qui est verrouillé en collatéral, l'intérêt accumulé, et les
boutons pour rembourser, réclamer ou liquider le moment venu.

Si un prêt couvre les deux rôles (tu as prêté sur l'un, emprunté sur
un autre), les deux apparaissent — même endroit, lignes différentes.

<a id="dashboard.vpfi-panel"></a>

### VPFI sur cette chaîne

**VPFI** est le token natif du protocole. En détenir dans ton vault
te donne une remise sur les frais du protocole. Cette carte
t'indique, sur la chaîne à laquelle tu es connecté :

- Combien de VPFI se trouvent dans ton wallet en ce moment.
- Combien sont dans ton vault (ce qui compte pour ton palier de remise).
- Quelle part de l'offre totale de VPFI tu détiens.
- Combien de VPFI il reste à minter au total (le protocole a un
  plafond strict).

Vaipakam fonctionne sur plusieurs chaînes. L'une d'elles (Base) est
la chaîne **canonique** où les nouveaux VPFI sont mintés ; les
autres sont des **mirrors** qui détiennent des copies maintenues
synchronisées via un pont cross-chain. De ton point de vue, tu n'as
pas à y penser — le solde que tu vois est réel sur n'importe quelle
chaîne où tu te trouves.

<a id="dashboard.fee-discount-consent"></a>

### Consentement à la remise sur frais

Vaipakam peut t'accorder une remise sur les frais du protocole selon
le VPFI que tu gardes en vault. Pour un emprunteur, la remise est
simplement une Loan Initiation Fee plus basse, prélevée dans l'actif
propre du prêt au moment où il démarre — aucun VPFI n'est dépensé
pour cela. Cet interrupteur est le "oui, fais-le". Tu ne le
bascules qu'une fois.

L'ampleur de la remise dépend de la quantité de VPFI que tu gardes en
vault :

- **Tier 1** — `{liveValue:tier1Min}` VPFI ou plus → `{liveValue:tier1DiscountBps}`% de remise
- **Tier 2** — `{liveValue:tier2Min}` VPFI ou plus → `{liveValue:tier2DiscountBps}`% de remise
- **Tier 3** — `{liveValue:tier3Min}` VPFI ou plus → `{liveValue:tier3DiscountBps}`% de remise
- **Tier 4** — plus de `{liveValue:tier4Min}` VPFI → `{liveValue:tier4DiscountBps}`% de remise

Tu peux désactiver l'interrupteur à tout moment. Si tu retires des
VPFI de ton vault, ton tier baisse en temps réel.

> **Remarque sur le gas du réseau blockchain.** La remise ci-dessus
> s'applique aux **frais de protocole** de Vaipakam (Commission de
> Rendement, Frais d'Initiation du Prêt). Les petits **frais de
> gas** que requiert chaque action on-chain — payés aux validateurs
> de la blockchain lors de la création d'une offre, l'acceptation,
> le remboursement, la réclamation, etc. — sont des frais séparés
> qui vont au réseau, pas à Vaipakam. Le protocole ne peut pas y
> appliquer de remise puisqu'il ne les reçoit jamais.

<a id="dashboard.rewards-summary"></a>

### Vos récompenses VPFI

Cette carte rassemble en un seul endroit toutes les
récompenses VPFI que vous avez gagnées du protocole. Le grand
nombre en haut est le total combiné — ce que vous avez déjà
réclamé plus ce qui attend d'être réclamé.

Les récompenses proviennent de l'**interaction avec la
plateforme** — vous gagnez un peu chaque jour pour chaque prêt
auquel vous participez, des deux côtés. Payé en VPFI sur la
chaîne sur laquelle vous êtes, sans pont.

La ligne a une petite flèche chevron à droite. Cliquez dessus
pour sauter directement à la carte de réclamation complète dans
le Claim Center.

Si vous n'avez encore rien gagné, la carte s'affiche quand
même avec *Total gagné : 0 VPFI* plus un indice sur comment
commencer. Vous n'avez rien fait de mal — il n'y a juste pas
d'historique à montrer.


---

<a id="chapter.offer-book"></a>

## Carnet d'offres

<a id="offer-book.filters"></a>

### Filtres

Les listes de marché peuvent être longues. Les filtres les
restreignent par actif concerné par le prêt, par nature de l'offre
(prêteur ou emprunteur), et selon quelques autres axes. Tes propres
offres actives restent toujours visibles en haut de la page — les
filtres n'affectent que ce que les autres te montrent.

<a id="offer-book.your-active-offers"></a>

### Vos offres actives

Les offres que **tu** as publiées et que personne n'a encore
acceptées. Tant qu'une offre est ici, tu peux l'annuler sans frais.
Une fois acceptée, la position devient un vrai prêt et passe à "Vos
prêts" sur le Tableau de bord.

<a id="offer-book.lender-offers"></a>

### Offres de prêteurs

Publications de personnes proposant de prêter. Chacune dit : "Je
prêterai X unités de l'actif Y au taux de Z% pendant D jours, en
échange de tant de collatéral".

Un emprunteur acceptant l'une de ces offres devient l'emprunteur
inscrit du prêt : le collatéral de l'emprunteur est verrouillé en
vault, l'actif principal arrive dans le wallet de l'emprunteur, et
les intérêts s'accumulent jusqu'à ce que l'emprunteur rembourse.

Le protocole impose une règle de sécurité du côté de l'emprunteur au
moment de l'acceptation : le collatéral doit valoir au moins 1.5×
le prêt. (Ce nombre s'appelle **Health Factor 1.5**.) Si le
collatéral de l'emprunteur n'est pas suffisant, le prêt ne démarre
pas.

<a id="offer-book.borrower-offers"></a>

### Offres d'emprunteurs

Publications d'emprunteurs ayant déjà verrouillé leur collatéral et
attendant que quelqu'un finance le prêt.

Un prêteur acceptant l'une de ces offres finance le prêt : l'actif
du prêteur va à l'emprunteur, le prêteur devient le prêteur inscrit,
et le prêteur perçoit des intérêts au taux de l'offre sur toute la
durée. Une petite portion (`{liveValue:treasuryFeeBps}`%) des intérêts revient à la trésorerie
du protocole au moment du règlement.
Ce taux est figé à la création du prêt : une modification ultérieure des
frais du protocole laisse un prêt déjà ouvert au taux avec lequel il a
commencé.

---

<a id="chapter.create-offer"></a>

## Créer une offre

<a id="create-offer.offer-type"></a>

### Type d'offre

Choisis un côté :

- **Prêteur** — le prêteur fournit un actif et perçoit des intérêts
  pendant qu'il est en cours.
- **Emprunteur** — l'emprunteur verrouille un collatéral et demande
  un autre actif en échange.

Une sous-option **Location** existe pour les NFT "louables" (une
classe spéciale de NFT pouvant être délégués temporairement). Les
locations ne prêtent pas d'argent — c'est le NFT lui-même qui est
loué pour des frais journaliers.

<a id="create-offer.lending-asset"></a>

### Actif prêté

L'actif et le montant en jeu, plus le taux d'intérêt (APR en %) et
la durée en jours. Le taux est fixé lorsque l'offre est publiée ;
personne ne peut le changer ensuite. Après la fin de la durée, une
courte fenêtre de grâce s'applique — si l'emprunteur n'a pas
remboursé d'ici là, le prêt peut être mis en défaut et la
réclamation du collatéral du prêteur s'enclenche.

<a id="create-offer.lending-asset:lender"></a>

#### Si tu es le prêteur

L'actif principal et le montant que tu es prêt à offrir, plus le
taux d'intérêt (APR en %) et la durée en jours. Le taux est fixé au
moment de l'offre ; la durée définit la fenêtre de grâce avant que
le prêt puisse passer en défaut.

<a id="create-offer.lending-asset:borrower"></a>

#### Si tu es l'emprunteur

L'actif principal et le montant que tu veux du prêteur, plus le
taux d'intérêt (APR en %) et la durée en jours. Le taux est fixé au
moment de l'offre ; la durée définit la fenêtre de grâce avant que
le prêt puisse passer en défaut.

<a id="create-offer.nft-details"></a>

### Détails du NFT

Pour une offre de location, cette carte fixe les frais journaliers
de location. Le locataire paie le coût total de la location à
l'avance lors de l'acceptation, plus un petit buffer de 5% au cas où
l'opération s'étirerait légèrement. Le NFT lui-même reste en vault
pendant toute la durée — le locataire a le droit de l'utiliser mais
ne peut pas le déplacer.

<a id="create-offer.collateral"></a>

### Collatéral

Ce qui est verrouillé pour sécuriser le prêt. Deux variantes :

- **Liquide** — un token bien connu avec un flux de prix en direct
  (Chainlink + un pool on-chain suffisamment profond). Le protocole
  peut le valoriser en temps réel et liquider automatiquement la
  position si le prix bouge contre le prêt.
- **Illiquide** — NFT, ou tokens sans flux de prix. Le protocole ne
  peut pas les valoriser, donc en cas de défaut, le prêteur prend
  simplement tout le collatéral. Les deux parties doivent cocher une
  case acceptant cela avant que l'offre puisse être faite.

<a id="create-offer.collateral:lender"></a>

#### Si tu es le prêteur

Combien tu veux que l'emprunteur verrouille pour sécuriser le prêt.
Les ERC-20 liquides (flux Chainlink + ≥1M$ de profondeur de pool v3)
relèvent du calcul LTV/HF ; les ERC-20 illiquides et les NFT n'ont
pas de valorisation on-chain et nécessitent que les deux parties
consentent à un scénario de transfert intégral du collatéral en
défaut.

<a id="create-offer.collateral:borrower"></a>

#### Si tu es l'emprunteur

Combien tu es prêt à verrouiller pour sécuriser le prêt. Les ERC-20
liquides (flux Chainlink + ≥1M$ de profondeur de pool v3) relèvent
du calcul LTV/HF ; les ERC-20 illiquides et les NFT n'ont pas de
valorisation on-chain et nécessitent que les deux parties
consentent à un scénario de transfert intégral du collatéral en
défaut.

<a id="create-offer.risk-disclosures"></a>

### Avertissements de risque

Prêter et emprunter sur Vaipakam comporte un risque réel. Avant
qu'une offre soit signée, cette carte demande un consentement
explicite de la partie qui signe. Les risques ci-dessous s'appliquent
aux deux côtés ; les onglets spécifiques à chaque rôle ci-dessous
mettent en évidence dans quel sens chacun a tendance à mordre.

Vaipakam est non-custodial. Il n'y a aucun service support pouvant
inverser une transaction déjà passée. Lis attentivement avant de
signer.

<a id="create-offer.risk-disclosures:lender"></a>

#### Si tu es le prêteur

- **Risque smart contract** — les contrats sont du code immuable ;
  un bug inconnu pourrait affecter les fonds.
- **Risque oracle** — un flux de prix obsolète ou manipulé peut
  retarder la liquidation au-delà du point où le collatéral couvre
  ton principal. Tu pourrais ne pas être indemnisé totalement.
- **Slippage de liquidation** — même quand la liquidation se
  déclenche à temps, le swap DEX peut s'exécuter à un prix plus
  défavorable que la cotation, rognant ce que tu récupères
  réellement.
- **Collatéral illiquide** — en cas de défaut, le collatéral te
  revient intégralement, mais s'il vaut moins que le prêt tu n'as
  aucun recours supplémentaire. Tu as accepté ce compromis lors de
  la création de l'offre.

<a id="create-offer.risk-disclosures:borrower"></a>

#### Si tu es l'emprunteur

- **Risque smart contract** — les contrats sont du code immuable ;
  un bug inconnu pourrait affecter ton collatéral verrouillé.
- **Risque oracle** — un flux de prix obsolète ou manipulé peut
  déclencher une liquidation contre toi au mauvais moment, même
  quand le prix réel du marché serait resté sûr.
- **Slippage de liquidation** — quand la liquidation se déclenche,
  le swap DEX peut vendre ton collatéral à un prix moins bon que
  prévu.
- **Collatéral illiquide** — en cas de défaut, ton collatéral
  intégral est transféré au prêteur, sans aucune réclamation
  résiduelle pour toi. Tu as accepté ce compromis lors de la
  création de l'offre.

<a id="create-offer.advanced-options"></a>

### Options avancées

Réglages supplémentaires pour les utilisateurs qui les veulent — la
plupart des gens les laissent tels quels. Des choses comme la durée
pendant laquelle une offre reste ouverte avant d'expirer, l'usage
ou non de VPFI pour la remise sur frais sur cette offre spécifique,
et quelques toggles spécifiques au rôle. Tu peux les passer sans
risque pour une première offre.

---

<a id="chapter.claim-center"></a>

## Centre de réclamations

<a id="claim-center.claims"></a>

### Fonds réclamables

Quand un prêt est terminé — remboursé, en défaut ou liquidé — ta
part du résultat ne va pas automatiquement dans ton wallet. Tu dois
cliquer sur **Réclamer** pour la récupérer. Cette page liste chaque
réclamation en attente que tu as sur cette chaîne.

Un utilisateur peut détenir simultanément des réclamations de
prêteur (issues de prêts qu'il a financés) et des réclamations
d'emprunteur (issues de prêts qu'il a pris) — les deux apparaissent
dans la même liste. Les deux onglets spécifiques au rôle décrivent
ce que chaque type de réclamation rend.

<a id="claim-center.claims:lender"></a>

#### Si tu es le prêteur

Ta réclamation de prêteur rend le principal du prêt plus les
intérêts accumulés, moins la coupe de trésorerie sur la portion
d'intérêts. Cette coupe est le pourcentage fixé à la création de ton
prêt — un changement ultérieur des frais du protocole ne la modifie
pas. Les prêts créés au taux actuel portent une coupe de
`{liveValue:treasuryFeeBps}`%. Elle devient réclamable dès que le prêt est
réglé — remboursé, en défaut ou liquidé. La réclamation consomme
ton NFT de position de prêteur de manière atomique — une fois
exécutée, ce côté du prêt est entièrement clos.

<a id="claim-center.claims:borrower"></a>

#### Si tu es l'emprunteur

Si tu as remboursé le prêt en totalité, ta réclamation d'emprunteur
te rend le collatéral que tu as verrouillé au début. En cas de
défaut ou de liquidation, vérifie quand même. On ne prélève que
la valeur qu'exigent la dette et les frais de sa clôture, et tout
ce qui dépasse est enregistré comme tien. Sa forme dépend de la
manière dont le prêt s'est terminé : si le collatéral a été vendu
via une place de marché, le reste te parvient dans l'actif du prêt
lui-même. S'il a été remis à la place, c'est le collatéral lui-même
qui t'attend. Plusieurs choses le remettent, quelle que soit la manière dont le prêt
s'est terminé : un liquidateur qui le prend directement avec une décote,
une clôture appariée à l'intérieur du protocole contre une position
opposée plutôt que vendue, ou une vente qui n'a pas pu se faire — là tu as le collatéral, sauf si le prêteur apporte une cotation qui
fonctionne au moment de la réclamation — tu es alors payé dans l'actif
du prêt ; la plupart n'en apportent aucune. Une liquidation
ordinaire comme un défaut cherchent cet appariement interne avant
d'aller sur le marché, donc aucun de ces deux-là ne finit toujours
pareil : lis la réclamation plutôt que de le déduire de la façon dont
le prêt s'est clos. La prise avec décote fait exception, et elle est
prévisible dans l'autre sens : elle ne vend jamais, donc il te reste
toujours le collatéral. Souvent — sur un
défaut portant sur un collatéral que nous ne pouvons pas
valoriser — tout le panier part et il ne reste rien, et sur cette voie c'est la règle, non une issue malheureuse. Réclamer consomme ton NFT de position
d'emprunteur. L'inverse n'est pas vrai : un NFT encore présent
après une liquidation ne prouve pas que quelque chose t'attend.
S'il ne restait rien, il n'y a rien à récupérer, la tentative est
refusée, et le NFT peut rester quand même. Lis ce que dit la créance plutôt que de
prendre le NFT pour une promesse.

---

<a id="chapter.activity"></a>

## Activité

<a id="activity.feed"></a>

### Flux d'activité

Chaque événement on-chain impliquant ton wallet sur la chaîne à
laquelle tu es connecté — chaque offre que tu as publiée ou
acceptée, chaque prêt, chaque remboursement, chaque réclamation,
chaque liquidation. Tout est lu en direct depuis la chaîne
elle-même ; il n'y a aucun serveur central qui pourrait tomber. Les
plus récents en premier, regroupés par transaction pour que les
choses faites en un même clic restent ensemble.

---

<a id="chapter.vpfi"></a>

## VPFI

<a id="buy-vpfi.overview"></a>

### Obtenir du VPFI

VPFI est librement transférable. Procure-t'en sur le marché ouvert
partout où il s'échange, ou transfère-le par bridge — VPFI est un
token Chainlink CCIP, donc il circule entre les chaînes prises en
charge via le bridge officiel et atterrit dans ton wallet sur
n'importe quelle chaîne à laquelle tu es connecté.

<a id="buy-vpfi.discount-status"></a>

### Votre statut de remise VPFI

Lecture rapide du tier de remise dans lequel tu te trouves
actuellement. Le tier vient de la quantité de VPFI dans ton
**vault** (pas dans ton wallet). La carte t'indique aussi (a)
combien de VPFI supplémentaires il faudrait dans l'vault pour
passer au tier suivant, et (b) si l'interrupteur de consentement du
Tableau de bord est activé — la remise ne s'applique que tant
qu'il l'est.

<a id="buy-vpfi.deposit"></a>

### Dépose le VPFI dans ton vault

Le VPFI dans ton wallet ne compte pas pour le palier de remise.
Pour débloquer la remise sur les frais, tu dois déplacer le VPFI
dans ton vault toi-même. C'est toujours un clic explicite —
l'application ne déplace jamais ton VPFI sans que tu le demandes.
Une transaction (ou une seule signature, sur les chaînes qui le
supportent) et c'est réglé.

<a id="buy-vpfi.unstake"></a>

### Désengage du VPFI de ton vault

Tu veux récupérer du VPFI dans ton wallet ? Cette carte le renvoie
de l'vault vers toi. Attention : retirer du VPFI fait baisser ton
tier de remise **immédiatement**. Si tu as des prêts ouverts, le
calcul de la remise bascule au tier inférieur à partir de cet
instant.

---

<a id="chapter.rewards"></a>

## Récompenses

<a id="rewards.overview"></a>

### À propos des récompenses

Vaipakam te verse une **récompense d'interaction avec la
plateforme** : chaque dollar d'intérêts qu'un prêt auquel tu
participes parvient réellement à régler te rapporte une part
journalière d'une enveloppe de récompenses communautaire.

Les récompenses sont versées en VPFI, mintées directement sur la
chaîne où tu te trouves. Pas de pont, pas de changement de chaîne.

<a id="rewards.claim"></a>

### Réclamer les récompenses

Un seul bouton réclame tes récompenses accumulées en une seule
transaction. La part de l'enveloppe d'interaction se règle une fois
par jour, donc si tu en as gagné depuis le dernier règlement, elle
ne devient effective que peu après la fermeture de la prochaine
fenêtre journalière.

---

<a id="chapter.loan-details"></a>

## Détails du prêt

<a id="loan-details.overview"></a>

### Détails du prêt (cette page)

Tout sur un prêt unique, sur une seule page. Les conditions sous
lesquelles il a été ouvert, sa santé actuelle, qui est de chaque
côté, et chaque bouton sur lequel tu peux appuyer en fonction du
rôle que tu joues — rembourser, réclamer, liquider, clôturer
anticipativement, refinancer.

<a id="loan-details.terms"></a>

### Conditions du prêt

Les parties fixes du prêt : quel actif a été prêté, combien, le
taux d'intérêt, la durée, et combien d'intérêts se sont accumulés
jusqu'à présent. Aucun de ces éléments ne change une fois le prêt
ouvert. (Si des conditions différentes sont nécessaires, refinance
— l'application crée un nouveau prêt et règle celui-ci dans la même
transaction.)

<a id="loan-details.collateral-risk"></a>

### Collatéral & Risque

Le collatéral sur ce prêt, plus les chiffres de risque en direct —
Health Factor et LTV. Le **Health Factor** est un score de sécurité
unique : au-dessus de 1, le collatéral couvre confortablement le
prêt ; proche de 1, c'est risqué et le prêt pourrait être liquidé.
Le **LTV** mesure "combien a été emprunté par rapport à la valeur
de ce qui a été déposé". Les seuils où la position devient
dangereuse figurent sur la même carte.

Si le collatéral est illiquide (un NFT ou un token sans flux de
prix en direct), ces chiffres ne peuvent pas être calculés. Les
deux parties ont accepté ce résultat lors de la création de
l'offre.

<a id="loan-details.collateral-risk:lender"></a>

#### Si tu es le prêteur

Voilà le collatéral de l'emprunteur — ta protection. Tant que HF
reste au-dessus de 1, tu es bien couvert. Quand HF baisse, ta
protection s'amincit ; s'il franchit 1, n'importe qui (toi inclus)
peut déclencher la liquidation, et le swap DEX convertit le
collatéral en ton actif principal pour te rembourser. Sur un
collatéral illiquide, le défaut te transfère le collatéral
intégralement — tu prends ce qu'il vaut.

<a id="loan-details.collateral-risk:borrower"></a>

#### Si tu es l'emprunteur

Voilà ton collatéral verrouillé. Garde HF confortablement au-dessus
de 1 — quand il s'en approche, tu es à risque de liquidation. Tu
peux généralement remonter HF en ajoutant du collatéral ou en
remboursant une partie du prêt. Si HF franchit 1, n'importe qui
peut déclencher la liquidation, et le swap DEX vendra ton
collatéral à des prix érodés par le slippage pour rembourser le
prêteur. Sur un collatéral illiquide, le défaut transfère
l'intégralité de ton collatéral au prêteur sans aucune réclamation
résiduelle pour toi.

<a id="loan-details.parties"></a>

### Parties

Les deux adresses de wallet sur ce prêt — prêteur et emprunteur —
et les coffres d'vault qui détiennent leurs actifs. Chaque côté
a aussi reçu un "NFT de position" à l'ouverture du prêt. Ce NFT
_est_ le droit à la part de résultat de ce côté — garde-le en
sécurité. Si un détenteur le transfère à quelqu'un d'autre, le
nouveau détenteur peut réclamer à sa place.

<a id="loan-details.actions"></a>

### Actions

Chaque bouton disponible sur ce prêt. L'ensemble que tu vois
dépend de ton rôle sur ce prêt précis — les onglets spécifiques au
rôle ci-dessous listent les options de chaque côté. Les boutons
indisponibles pour le moment sont grisés, avec une petite
info-bulle expliquant pourquoi.

<a id="loan-details.actions:lender"></a>

#### Si tu es le prêteur

- **Réclamer** — une fois le prêt réglé (remboursé, en défaut ou
  liquidé), débloque le principal plus les intérêts, moins la
  coupe de trésorerie fixée à la création de ton prêt
  (`{liveValue:treasuryFeeBps}`% pour les prêts créés au taux
  actuel). Consomme ton NFT de prêteur.
- **Initier un retrait anticipé** — mets en vente ton NFT de
  prêteur à un autre acheteur en cours de prêt. L'acheteur prend
  le relais de ton côté ; tu repars avec le produit de la vente.
- **Liquider** — n'importe qui (toi inclus) peut déclencher cela
  quand HF descend sous 1 ou quand la période de grâce expire.

<a id="loan-details.actions:borrower"></a>

#### Si tu es l'emprunteur

- **Rembourser** — total ou partiel. Le remboursement partiel
  abaisse ton solde restant et améliore HF ; le remboursement
  total clôt le prêt et débloque ton collatéral via Réclamer.
- **Clôture anticipée** — clôt le prêt avant terme. Voie directe :
  payer le solde restant complet depuis ton wallet maintenant.
  Voie offset : vendre une partie du collatéral sur un DEX,
  utiliser le produit pour rembourser, récupérer ce qui reste.
- **Refinancer** — basculer vers un nouveau prêt avec de nouvelles
  conditions ; le protocole solde l'ancien prêt depuis le nouveau
  principal en une seule transaction. Le collatéral ne quitte
  jamais l'vault.
- **Réclamer** — une fois le prêt réglé, rend ton collatéral en
  cas de remboursement total. En cas de défaut il peut rester un
  excédent : on ne prélève que le collatéral qu'exigent la dette et
  le coût de sa clôture, et ce que tu avais déposé en plus est
  enregistré comme ta créance. Ce que c'est dépend du chemin —
  voir la section Claim Center.

---

<a id="chapter.allowances"></a>

## Allowances

<a id="allowances.list"></a>

### Allowances

Quand tu acceptes une offre, ton wallet "approuve" parfois Vaipakam
à déplacer un token spécifique en ton nom. Certains wallets ont
tendance à laisser ces approbations ouvertes plus longtemps que
nécessaire. Cette page liste chaque approbation que tu as donnée à
Vaipakam sur cette chaîne et te permet d'en désactiver n'importe
laquelle en un clic. Les approbations non nulles (celles
réellement actives) apparaissent en haut.

Une liste d'approbations propre est une habitude d'hygiène — comme
sur Uniswap ou 1inch.

---

<a id="chapter.alerts"></a>

## Alertes

<a id="alerts.overview"></a>

### À propos des alertes

Quand le prix de ton collatéral baisse, le score de sécurité de
ton prêt (son Health Factor) baisse avec lui. Les alertes te
permettent de t'inscrire pour recevoir un avertissement **avant**
que quiconque puisse te liquider. Un petit service off-chain
surveille tes prêts toutes les cinq minutes et t'envoie un ping au
moment où le score traverse une bande de danger. Aucun coût en gas ;
rien ne se passe on-chain.

<a id="alerts-inbox"></a>

### La boîte des Alertes

La page Alertes liste les alertes que l'index du protocole garde pour votre wallet sur le réseau où vous êtes, les plus récentes d'abord. C'est gratuit et il n'y a rien à souscrire. Une alerte est écrite quand un prêt démarre, est remboursé en partie ou en totalité, fait défaut ou est liquidé, approche de son échéance, entre dans son délai de grâce ou en sort, ou que sa santé passe sous 1,5, 1,2 ou 1,05, et quand une entrée de récompense approche de sa date limite de réclamation ou la dépasse. Chaque alerte ouvre le prêt, dont la page le lit sur la chaîne, ou Claims pour une récompense. La cloche à côté de votre wallet, en haut, compte les alertes arrivées depuis votre dernière ouverture de la page dans ce navigateur. Si l'index ne peut pas être lu, la page le dit au lieu d'afficher une boîte vide. Telegram, push, les alertes de santé et les rappels de paiement se configurent juste sous la boîte. Chaque alerte décrit la situation au moment où elle a été écrite ; ouvrez le prêt pour voir où il en est maintenant.

<a id="activity-history"></a>

### Votre activité

La page Activité, accessible depuis Positions et depuis Alertes, liste tout ce qui a impliqué votre portefeuille sur le réseau actuel, du plus récent au plus ancien : les événements de tout prêt dans lequel vous avez détenu une position, et les événements qui nomment votre portefeuille, comme vos offres, votre coffre, vos réglages et vos récompenses. Chaque transaction tient sur une ligne, menée par ce qui s'est passé, le reste de la transaction étant replié dessous. Une ligne indique son prêt ou son offre, le portefeuille auquel elle est attribuée, qui n'est pas forcément celui qui l'a envoyée, et quand, et renvoie à la transaction.

Un montant n'est affiché que si l'index en a enregistré un ; sinon, la ligne indique qu'aucun montant n'a été enregistré. Les événements des blocs les plus récents viennent en premier, marqués non définitifs, car un bloc peut encore changer. Un prêt dont la fin a été trouvée par une vérification, plutôt que vue comme un événement, le dit. Tant que l'index lit encore l'historique ancien, la page indique qu'une activité plus ancienne peut manquer, et une page à laquelle l'index n'a pas pu répondre n'est jamais présentée comme un historique vide.

<a id="alerts-channels"></a>

### Telegram, push et alertes

> Les alertes Push ne sont pas encore proposées : rien n’est envoyé sur Push et rien n’est facturé pour cela. Ce que cette section dit de Push s’applique dès qu’elles seront proposées. Telegram transmet les mêmes alertes, gratuitement.

Sous la boîte, la page Alertes configure les alertes qui vous atteignent hors de l'application. Chaque changement est une signature gratuite dans votre portefeuille, pas une transaction. Pour lier Telegram, appuyez sur Lier Telegram, envoyez le code à usage unique au bot Vaipakam dans les dix minutes, puis envoyez une alerte de test : le lien fonctionne dès que ce message arrive dans votre discussion. Push n'est proposé que lorsque le service d'alertes dit pouvoir envoyer maintenant ; vous vous abonnez aussi au canal Vaipakam dans votre application push, et vous vous désabonnez là-bas pour arrêter. Les alertes de santé sont toujours actives dès que Telegram ou push est configuré, à une santé de 1,5, 1,2 et 1,05. Les rappels de paiement se désactivent et se réactivent. La page montre ce que ce navigateur a fait ; un lien ou un réglage fait sur un autre appareil peut exister.

<a id="alerts-paid-push"></a>

### Alertes push payantes

> Les alertes Push ne sont pas encore proposées : rien n’est envoyé sur Push et rien n’est facturé pour cela. Ce que cette section dit de Push s’applique dès qu’elles seront proposées. Telegram transmet les mêmes alertes, gratuitement.

Sur certains réseaux, le service d'alertes facture de petits frais en VPFI pour les alertes push liées à un prêt. Il ne peut vous les facturer que si vous avez d'abord accepté sur la chaîne, et au plus à hauteur de ce que vous avez accepté de payer. La section Alertes push payantes indique les frais sur ce réseau et si le service les facture ici. Les frais sont pris sur le VPFI libre de votre coffre, au plus une fois par côté du prêt, lors de l'envoi de la première alerte push payante sur ce prêt ; des frais déjà facturés ne sont pas remboursés, et les alertes Telegram sont gratuites. Une hausse des frais dans la limite de votre plafond est facturée sans nouvelle demande. Vous pouvez retirer votre accord à tout moment.

<a id="alerts.threshold-ladder"></a>

### Échelle de seuils

Les bandes de danger qu'utilise le watcher. Passer dans une bande
plus dangereuse déclenche une fois. Le ping suivant n'arrive que si
tu traverses une autre bande encore plus profonde. Si tu remontes
dans une bande plus sûre, l'échelle se réinitialise. Les valeurs
par défaut sont calibrées pour des prêts typiques ; si tu détiens
un collatéral très volatil, tu peux vouloir fixer des seuils plus
élevés.

<a id="alerts.delivery-channels"></a>

### Canaux de livraison

> Les alertes Push ne sont pas encore proposées : rien n’est envoyé sur Push et rien n’est facturé pour cela. Ce que cette section dit de Push s’applique dès qu’elles seront proposées. Telegram transmet les mêmes alertes, gratuitement.

Là où les pings arrivent réellement. Tu peux choisir Telegram (un
bot t'envoie un DM), ou Push Protocol (notifications directement
dans ton wallet), ou les deux. Les deux canaux partagent la même
échelle de seuils ci-dessus — tu ne les règles pas séparément.

---

<a id="chapter.position-lookup"></a>

## Rechercher une position

<a id="position-lookup.check"></a>

### Vérifier une position

*Disponible avec la prochaine version de l'application.*

Les positions Vaipakam sont des tokens, et elles peuvent apparaître
sur des places de marché. Avant d'en acheter une, ou pour voir ce que
détient un wallet, ouvrez **Rechercher une position** dans l'app
(`app.vaipakam.com/lookup`). Aucun wallet n'est nécessaire, et rien ne
vous y demande de signer.

Collez l'un de ces deux éléments :

- **Un lien de place de marché ou d'explorateur vers le token.** L'app
  lit ce token sur la blockchain et vous indique s'il s'agit d'une
  position Vaipakam, sur quel réseau il se trouve, l'état de son prêt
  ou de son offre, et qui le détient aujourd'hui. Un lien vers tout
  autre contrat est signalé comme n'étant pas le nôtre.
- **Une adresse de wallet.** L'app liste les positions Vaipakam que ce
  wallet détient sur tous nos réseaux, et relit chacune sur la
  blockchain avant de l'afficher. La liste provient de notre registre,
  qui peut avoir quelques minutes de retard sur la blockchain ; pour
  trancher sur un token précis, collez son lien.

Le token de position est le droit de réclamer ce que doit son prêt.
Vaipakam ne vous demande jamais de connecter un wallet ni de signer
quoi que ce soit pour rechercher une position. Une page de recherche
qui le fait est fausse.

---

<a id="chapter.keeper-settings"></a>

## Paramètres des keepers

<a id="keeper-settings.overview"></a>

### À propos des keepers

Un "keeper" est un wallet en qui tu as confiance pour effectuer des
actions de maintenance spécifiques sur tes prêts à ta place —
finaliser un retrait anticipé, finaliser un refinancement, ce
genre de choses. Les keepers ne peuvent jamais dépenser ton argent
— rembourser, ajouter du collatéral, réclamer et liquider restent
réservés à l'utilisateur. Tu peux approuver jusqu'à 5 keepers, et
tu peux désactiver l'interrupteur principal à tout moment pour les
désactiver tous d'un coup.

<a id="keeper-settings.approved-list"></a>

### Keepers approuvés

Chaque keeper de la liste ne peut faire **que les actions que tu
as cochées** pour lui. Donc un keeper avec uniquement "finaliser
retrait anticipé" autorisé ne peut pas en démarrer un en ton nom —
il ne peut que finaliser celui que tu as démarré. Si tu changes
d'avis, modifie les coches ; si tu veux qu'un keeper disparaisse
totalement, retire-le de la liste.

---

<a id="chapter.public-analytics-dashboard"></a>

## Tableau de bord d'analytique publique

<a id="public-dashboard.overview"></a>

### À propos de Public Analytics

Une vue du protocole sans wallet, sur un réseau : celui que l'app
lit. Tu n'as rien à connecter. La page s'appuie sur deux sources
publiques et indique d'où vient chaque chiffre — l'indexeur
public, que chacun peut interroger sans clé, et le contrat de la
plateforme lui-même —, pour que tu n'aies jamais à croire un
chiffre sur parole.

<a id="public-dashboard.loans-offers"></a>

### Prêts et offres

Le nombre de prêts par état (actifs, remboursés, en défaut,
liquidés, etc.) et d'offres par état, depuis l'indexeur public. Un
nombre que l'indexeur n'a pas fourni s'affiche « non fourni »,
jamais zéro. Seules les offres on-chain sont comptées : les ordres
signés sans gas ne le sont pas ici, même s'ils apparaissent dans
l'Offer Book. Le total des offres correspond aux offres
actuellement enregistrées, pas à un total historique.

<a id="public-dashboard.recycling"></a>

### Compte de recyclage et bouclage

D'où venait la réserve de récompenses de chaque jour et combien
en a été prélevé, et quelle part du VPFI de récompense versé par
les réclamations reste dans la plateforme. Ce sont des écritures
comptables de l'indexeur public ; un chiffre encore inconnu le dit
au lieu d'afficher zéro.

<a id="public-dashboard.transparency"></a>

### Transparence & source

L'adresse du contrat de la plateforme, avec un lien pour l'ouvrir
dans un explorateur de blocs, le réseau, le dernier bloc lu par
l'indexeur et depuis combien de temps. Les chiffres de l'indexeur
ne sont à jour que jusqu'à ce bloc, d'où l'affichage de son
âge.

<a id="public-dashboard.vpfi-transparency"></a>

### Jeton VPFI

Lu directement dans le contrat de la plateforme, pas dans
l'indexeur : l'adresse du jeton VPFI et son offre sur ce réseau.
Sur le réseau où VPFI est émis, la page montre aussi le plafond
d'offre, ce qui peut encore être émis en dessous, et la seule
adresse autorisée à émettre. Sur un réseau que VPFI atteint par
pont, elle ne montre que l'offre de ce réseau.

<a id="public-dashboard.fees"></a>

### Frais et trésorerie

Également lus dans le contrat : les frais enregistrés par le
protocole depuis le début de l'enregistrement, sur le dernier jour
et sur la dernière semaine, et l'adresse de trésorerie où ils
vont. La page indique le bloc lu, l'âge de cette lecture et les
fonctions appelées, et énonce chaque raison pour laquelle les
chiffres des frais peuvent être inférieurs à ce qui a réellement
été perçu. Après un changement de devise de référence, les frais
antérieurs restent dans l'ancienne unité, ce qui peut écarter un
total dans un sens comme dans l'autre ; la page le dit aussi. Un
chiffre qui n'a pas pu être lu le dit au lieu d'afficher zéro.

---

<a id="chapter.refinance"></a>

## Refinancer

Cette page est réservée aux emprunteurs — le refinancement est
initié par l'emprunteur sur le prêt de l'emprunteur.

<a id="refinance.overview"></a>

### À propos du refinancement

Le refinancement bascule ton prêt existant vers un nouveau sans
toucher à ton collatéral. Tu publies une nouvelle offre côté
emprunteur avec les nouvelles conditions ; une fois qu'un prêteur
accepte, le protocole solde l'ancien prêt et ouvre le nouveau dans
une seule transaction. À aucun moment ton collatéral n'est sans
protection.

<a id="refinance.position-summary"></a>

### Votre position actuelle

Un instantané du prêt que tu refinances — ce qui reste dû, combien
d'intérêts se sont accumulés, sa santé, ce qui est verrouillé.
Sers-toi de ces chiffres pour dimensionner la nouvelle offre
intelligemment.

<a id="refinance.step-1-post-offer"></a>

### Étape 1 — Publie la nouvelle offre

Tu publies une offre d'emprunteur avec l'actif, le montant, le
taux et la durée que tu veux pour le refinancement. Tant qu'elle
est listée, l'ancien prêt continue normalement — les intérêts
s'accumulent encore, ton collatéral reste en place. Les autres
utilisateurs voient cette offre dans le Carnet d'offres.

<a id="refinance.step-2-complete"></a>

### Étape 2 — Finaliser

Une fois qu'un prêteur a accepté ton offre de refinancement,
clique sur Finaliser. Le protocole, atomiquement : rembourse
l'ancien prêt depuis le nouveau principal, ouvre le nouveau prêt,
et garde ton collatéral verrouillé tout du long. Une transaction,
deux états changés, aucune fenêtre d'exposition.

---

<a id="chapter.preclose"></a>

## Clôture anticipée

Cette page est réservée aux emprunteurs — la clôture anticipée
(preclose) est initiée par l'emprunteur sur son prêt.

<a id="preclose.overview"></a>

### À propos de la clôture anticipée

La clôture anticipée, c'est "fermer mon prêt avant terme". Tu as
deux voies :

- **Direct** — payer la totalité du solde restant depuis ton
  wallet maintenant.
- **Offset** — vendre une partie de ton collatéral sur un DEX et
  utiliser le produit pour solder le prêt. Tu récupères ce qui
  reste.

Direct revient moins cher si tu as les liquidités. Offset est la
réponse quand tu ne les as pas, mais que tu ne veux plus non plus
laisser le prêt courir.

<a id="preclose.position-summary"></a>

### Votre position actuelle

Un instantané du prêt que tu clos en avance — solde restant,
intérêts accumulés, santé actuelle. Clore en avance est juste sur
le plan des frais — il n'y a pas de pénalité forfaitaire ; le
calcul VPFI pondéré dans le temps du protocole gère la
comptabilité.

<a id="preclose.in-progress"></a>

### Offset en cours

Tu as démarré un offset preclose il y a un instant et l'étape de
swap est en plein vol. Tu peux soit le finaliser (le produit règle
le prêt et tout reliquat te revient), soit — si le prix a bougé
pendant ta réflexion — l'annuler et réessayer avec une nouvelle
cotation.

<a id="preclose.choose-path"></a>

### Choisis une voie

Choisis **Direct** si tu as les liquidités pour solder le prêt
maintenant. Choisis **Offset** si tu préfères vendre une partie du
collatéral en sortie. L'une ou l'autre voie clôt le prêt en
totalité ; tu ne peux pas faire une demi-clôture en preclose.

---

<a id="chapter.early-withdrawal-lender"></a>

## Retrait anticipé (prêteur)

Cette page est réservée aux prêteurs — le retrait anticipé est
initié par le prêteur sur son prêt.

<a id="early-withdrawal.overview"></a>

### À propos de la sortie anticipée du prêteur

Si tu veux sortir d'un prêt avant la fin de la durée, tu peux
mettre ton NFT de prêteur en vente via le protocole. L'acheteur te
paie pour ; en retour, il prend ton côté du prêt — il encaisse le
remboursement éventuel + les intérêts. Tu repars avec ton argent
plus la prime éventuelle versée par l'acheteur.

<a id="early-withdrawal.position-summary"></a>

### Votre position actuelle

Un instantané du prêt dont tu sors — principal, intérêts accumulés
jusqu'à présent, temps restant, et le score de santé actuel de
l'emprunteur. Ce sont les chiffres qu'un acheteur regardera pour
décider de la valeur de ton NFT.

<a id="early-withdrawal.initiate-sale"></a>

### Initier la vente

Tu fixes le prix demandé, le protocole met en liste ton NFT de
prêteur, et tu attends un acheteur. Dès qu'un acheteur accepte, le
produit atterrit dans ton wallet et le prêt continue — mais tu
n'es plus engagé dessus. Tant que la mise en vente est ouverte et
non remplie, tu peux l'annuler.

<a id="chapter.next-app"></a>

## La prochaine app

La prochaine version de l'app Vaipakam se construit page par page, à
côté de l'actuelle. Une page pas encore construite le dit et vous
renvoie vers l'app actuelle, qui la sert toujours. Ce chapitre
explique les pages déjà construites.

<a id="advanced-mode"></a>

### Basic et Advanced

Basic montre ce dont la plupart des gens ont besoin. Advanced ajoute
les outils de sortie et de règlement, l'automatisation, les ordres
signés, l'état des keepers et le détail comptable. Changer de mode ne
masque jamais un consentement à donner, ce qui vous bloque, ni le
moyen d'y remédier. Chaque bouton d'information (i), après la phrase qu'il explique,
ouvre l'explication complète, et son lien « En savoir plus » ouvre ce guide dans le mode
que vous utilisez.

<a id="wallet"></a>

### Votre wallet et l'origine de vos chiffres

L'app lit vos loans, votre vault et vos claims d'abord par la propre
connexion de votre wallet au réseau. Ce n'est que si le wallet n'en
propose aucune qu'elle utilise un proxy en lecture seule. Vos
chiffres ne viennent jamais de l'index partagé. L'adresse et le
réseau affichés en haut sont ceux auxquels appartient chaque chiffre
de la page. Si votre wallet est sur un réseau que l'app ne sert pas,
rien de vous n'est affiché tant que vous ne changez pas. Sélectionnez votre adresse en haut pour la voir en entier, la copier, passer à un autre réseau que l'app dessert ou vous déconnecter. L'app affiche l'adresse elle-même, pas un nom issu d'un service de noms, car elle ne lit rien sur le réseau principal d'Ethereum.

<a id="deployments"></a>

### Ce que le déploiement prend en charge

Avant de proposer une action, l'app lit quelles fonctions le contrat
du protocole prend en charge en ce moment sur votre réseau. Une mise
à jour peut changer cette liste, et la lire permet à l'app de vous
dire ce qui a changé au lieu d'échouer. Si la liste est illisible,
aucune étape de signature n'est proposée.

<a id="home-start"></a>

### Home : choisir une tâche

Home commence par « Je veux… » : emprunter, prêter, louer un NFT,
mettre votre NFT en location ou gérer ce que vous avez. Chaque choix
ouvre une page guidée. Emprunter et prêter montrent d'abord les
offres qui correspondent et vous laissent publier la vôtre si aucune
ne convient. La location couvre les deux côtés : utiliser le NFT de
quelqu'un d'autre, ou laisser quelqu'un utiliser le vôtre pendant
qu'il reste dans un vault. Avec un wallet connecté, Home montre aussi
trois courtes cartes de démarrage, que vous pouvez masquer.

<a id="home-status"></a>

### Home : état du protocole

Home indique toujours si le protocole tourne sur votre réseau.
Pendant une pause liée à un incident, les nouvelles positions, les
claims, les retraits, les liquidations, les défauts et les étapes des
keepers s'arrêtent. Le remboursement total, le remboursement partiel
et l'ajout de collatéral restent ouverts, et le temps de pause
s'ajoute à l'échéance de chaque loan ouvert. Une pause automatique
dure un temps fixe, et une nouvelle ne peut commencer qu'après un
délai de carence. Le service des keepers peut être mis en pause à
part ; cela ne bloque jamais ce que vous faites vous-même. Si l'état
est illisible, Home le dit en haut au lieu de supposer que tout
tourne.

<a id="home-payouts"></a>

### Home : prêt à encaisser

Un paiement est prêt quand un loan est terminé et qu'un claim vous
paierait maintenant : le remboursement pour le prêteur, le collatéral
rendu (ou ce qu'il en reste) pour l'emprunteur, ou un NFT rendu à la
fin d'une location. Home les liste en premier et vous envoie vers
Claims, qui montre chaque montant avant l'encaissement.

<a id="home-loans"></a>

### Home : vos loans

Chaque loan en cours montre votre côté, ses conditions, son
collatéral et sa prochaine échéance, la plus urgente d'abord. Un loan
est dû à sa date d'échéance. Ensuite court un délai de grâce pendant
lequel l'emprunteur peut encore rembourser avec des frais de retard.
Une fois ce délai écoulé, n'importe qui peut lancer le défaut, qui
règle le loan sur le collatéral. Le health factor compare la valeur
du collatéral à la dette : sous 1, le loan peut être liquidé. Un loan
dans un actif sans prix n'a pas de health factor. Les loans ouverts à
partir d'une de vos offres sont montrés ensemble.

Un loan qui paie des intérêts périodiquement a aussi des échéances intermédiaires, jusqu'à son échéance finale incluse. Les intérêts encore dus à la fin du délai de grâce d'une échéance peuvent être payés en vendant du collatéral, et le loan reste ouvert ; Home montre la prochaine échéance et place en premier une échéance impayée, même si elle tombe à l'échéance finale, car son délai de grâce peut finir avant celui du loan. Le protocole peut désactiver ce règlement ; Home indique alors qu'aucun collatéral n'est vendu à une échéance.

<a id="home-exposure"></a>

### Home : prêté et emprunté

Quand vous prêtez et empruntez à la fois, Home compare les deux côtés
selon leur valeur du jour. Les loans impossibles à évaluer, comme les
NFT ou les actifs sans prix, sont comptés et laissés de côté, et Home
ne nomme le côté le plus grand que s'ils ne pourraient pas changer la
réponse.

<a id="home-faucet"></a>

### Home : actifs de test

Sur un réseau de test, Home propose des jetons et des NFT de test pour essayer d'emprunter, de prêter et de louer sans argent réel. Ils n'ont aucune valeur et sont frappés par des contrats de jetons de test, pas par le protocole. Certains jetons de test ont un prix de test, donc les prêts qui les utilisent ont un facteur de santé ; d'autres n'en ont pas, donc un défaut remet la garantie elle-même. Les NFT de test peuvent être loués. Chaque frappe affiche d'abord un reçu, et le résultat est vérifié ensuite sur la chaîne.

<a id="home-fee-discount"></a>

### Home : remise sur les frais

La remise sur les frais est un seul réglage par réseau pour tout votre wallet. Tant qu'elle est désactivée, vos frais n'ont aucune remise, quel que soit le VPFI que vous détenez. Tant qu'elle est activée, les frais payés quand vous empruntez sont réduits, de même que les frais sur les intérêts que vous gagnez comme prêteur, selon votre niveau de remise VPFI au moment où chaque frais est prélevé ; au niveau 0, il n'y en a pas. Sur certains réseaux, la remise du prêteur est payée en VPFI depuis votre vault, et le reçu indique lequel s'applique avant que vous confirmiez. L'activer exige d'avoir accepté les Conditions en vigueur ; la désactiver, jamais. Pendant une pause du protocole, elle ne peut être modifiée dans aucun sens. Un prêt dans un actif prêté illiquide paie toujours les frais complets, et aucune remise ne dépasse jamais la moitié des frais. Sur un prêt que vous accordez, elle ne dépasse jamais votre remise au moment où vous avez pris cette position de prêteur ; le VPFI ajouté ensuite ne l'augmente donc pas sur ce prêt.

<a id="home-rewards"></a>

### Home: Récompenses

Les récompenses sont des remises d'usage sur vos prêts et emprunts sur ce réseau, comptées par jour de récompense et versées en VPFI. Home affiche exactement ce que paierait une réclamation faite maintenant, car l'app exécute d'abord la réclamation en aperçu. Si cet aperçu ne peut pas s'exécuter, Home affiche à la place une borne inférieure, indiquée comme telle, et ne propose la réclamation qu'une fois le montant exact calculable. Une réclamation paie jusqu'à 30 jours de récompense ; s'il en reste, Home propose de réclamer à nouveau, et s'arrêter en cours de route est sans risque. Une réclamation est livrée dans votre coffre, prête à l'emploi, ou dans votre portefeuille quand le coffre ne peut pas la recevoir ; une réclamation n'ouvre jamais de coffre. Une réclamation faite depuis un portefeuille qui est un contrat, comme un portefeuille multisignature, va plutôt dans ce portefeuille. En mode Avancé, vous pouvez choisir votre coffre ou votre portefeuille avant de vérifier une réclamation ; le VPFI de votre coffre n'est pas bloqué. Sur le réseau d'origine du VPFI, le VPFI de votre coffre compte pour votre palier de réduction des frais et celui de votre portefeuille non ; sur les autres réseaux, votre palier vient du réseau d'origine, donc le choix ne le change pas. Avec le mode protégé activé, une réclamation va toujours dans votre coffre, et l'en sortir attend le délai de votre compte. Quand un jour de récompense attend encore sa finalisation entre réseaux, ou que son financement atteigne ce réseau, Home nomme ce jour au lieu de proposer une réclamation qui échouerait. Les récompenses ne sont ni des intérêts ni un rendement, et réclamer ne met jamais rien en staking ni ne réinvestit rien. Il arrive qu'un claim ne paie rien tout en dépassant des jours de récompense qui ne vous ont rien payé, afin que les jours suivants puissent être payés ; Home le dit et le propose quand même.

Quand une réclamation attend un jour de récompenses, l'Accueil indique aussi ce que ce jour attend : les rapports d'autres réseaux avant de pouvoir être finalisé, l'arrivée des chiffres du réseau d'origine sur ce réseau, ou le financement du jour, avec la part déjà arrivée. Les jours suivants attendent derrière lui, et aucune action de votre part ne met fin à l'attente ; n'importe qui peut lancer l'étape qui y met fin. Sur un réseau sans rôle de récompenses défini, ou qui a quitté le réseau de récompenses, aucune étape que quiconque peut lancer ne met fin à l'attente, et l'Accueil le dit. Un jour dont le financement est arrivé en parties annonçant des totaux différents peut être clos sans paiement après un délai d'attente. Quand le VPFI qui paie une réclamation n'est pas détenu ici en ce moment, ou est réservé à des règlements en attente, l'Accueil le dit avec les montants ; une fois l'enveloppe de VPFI neuf du programme entièrement versée, les récompenses ne sont payées qu'à partir de VPFI recyclé. Quand le protocole est en pause, l'Accueil nomme la pause et indique que le remboursement total ou partiel et l'ajout de garantie restent ouverts.

L’accueil affiche aussi ce que vous avez réclamé jusqu’ici sur ce réseau, et la part livrée dans votre coffre. Chaque réclamation compte le jour UTC où elle a été payée, quelle que soit sa destination. Ces totaux viennent de l’index : l’accueil indique jusqu’à quand il a enregistré toutes les réclamations ; si l’index ne répond pas, le total est affiché comme inconnu, jamais comme zéro.

<a id="home-rewards-expiry"></a>

### Home: Dates de retrait des récompenses

Sur un réseau où les récompenses non réclamées peuvent être retirées, Home affiche la date de retrait estimée la plus proche parmi vos récompenses, et un dernier avis dans les 90 derniers jours avant celle-ci. Réclamer avant garde toujours la récompense. L'estimation n'est jamais postérieure à la date réelle en l'état : le temps pendant lequel la récompense ne peut pas être réclamée repousse la date réelle, mais une modification de la fenêtre de réclamation du réseau peut l'avancer, vérifiez donc à nouveau avant de vous y fier. Si toutes les récompenses n'ont pas pu être vérifiées, Home le dit au lieu d'affirmer que rien n'est dû. Là où le réseau ne retire rien, aucune date n'est affichée.

<a id="home-rewards-held"></a>

### Home: Récompenses retenues

Si le filtrage des sanctions signale votre portefeuille, rien ne lui est versé tant que le signalement demeure. Les récompenses gagnées avant le signalement sont retenues pour lui, bloquées mais pas perdues, et libérées dès que le portefeuille n'est plus signalé ; Home propose alors de réclamer exactement ce solde seul. Tant qu'un signalement est confirmé, les récompenses gagnées sont perdues définitivement et le VPFI de votre coffre ne peut pas être déplacé. S'il est impossible de lire si le portefeuille est toujours signalé, rien n'est libéré.

<a id="borrow-start"></a>

### Borrow: Comment ça marche

Pour emprunter, vous acceptez l'offre ouverte d'un prêteur : un montant d'un token, un taux, une durée et la garantie que le prêteur demande. L'accepter ouvre le prêt en une seule transaction. Votre garantie passe de votre wallet à votre propre vault, où elle reste bloquée tant que le prêt est ouvert, et le montant, moins de petits frais d'ouverture, arrive dans votre wallet. Vous remboursez le montant plus les intérêts avant l'échéance. Si aucune offre ne convient, vous pouvez aussi publier votre propre demande d'emprunt et attendre un prêteur.

<a id="borrow-pair"></a>

### Borrow: Choisir les tokens

Choisissez d'abord ce que vous empruntez et ce que vous bloquez. L'app suggère des tokens du réseau, ou vous pouvez coller une adresse de token ; aucun contrôle de sécurité des tokens n'est fait, vérifiez donc vous-même une adresse collée. Pour chaque token, l'app lit ce que le protocole en dit maintenant. Un token liquide a un prix : le prêt a un facteur de santé et peut être liquidé si la garantie perd de la valeur. Un token illiquide est évalué à zéro, et en cas de défaut le prêteur reçoit la garantie elle-même. Quand le protocole ne fait pas confiance au prix d'un token, les nouveaux prêts sur celui-ci sont fermés jusqu'à ce qu'il lui fasse de nouveau confiance ; les prêts déjà ouverts ne sont pas concernés.

Chaque jeton choisi indique aussi son rang par valeur de marché, d'après deux listes publiques de jetons. La correspondance se fait par l'adresse de contrat du jeton sur le réseau, jamais par son nom. Une valeur sûre (blue chip) figure dans le top 20 et est valorisée par le protocole ; viennent ensuite le top 100, 200, 300 et 500. Un jeton hors du top 500 est signalé comme utilisé à vos propres risques. Un jeton qui reprend le nom ou le symbole d'un jeton classé à une autre adresse est signalé comme copie possible, avec l'adresse du vrai jeton, et quand les deux listes ne s'accordent pas sur l'adresse d'un jeton, il est signalé comme non vérifié. La date des listes est affichée, et un rafraîchissement échoué est indiqué. Sur un réseau de test, les jetons n'ont ni valeur de marché ni classement. Pour trouver un jeton, tapez son nom ou son symbole dans le champ Un autre jeton : les jetons classés viennent en premier, chacun avec son niveau et son adresse complète, et en choisir un remplit l'adresse. Vérifiez l'adresse, pas le nom. Le niveau n'est qu'un repère et ne change rien à ce que fait le protocole.

<a id="borrow-offers"></a>

### Borrow: Choisir une offre

La page liste les offres ouvertes des prêteurs pour vos deux tokens, lues dans le protocole lui-même. Chacune indique le montant, le taux et la durée, la garantie demandée, le ratio prêt-valeur aux prix du jour, le mode de calcul des intérêts, l'éventuel calendrier d'intérêts, la fin de l'offre et ce que vous recevriez après les frais. Une offre s'accepte en entier, au montant complet du prêteur et à son taux le plus bas. Si le protocole refuserait une offre, la page dit pourquoi et n'affiche pas de bouton. L'ordre est une commodité, pas un conseil.

La page nomme d'abord les deux façons d'emprunter : prendre une offre maintenant, ou fixer votre propre taux avec une demande et attendre un prêteur. Les offres sont regroupées par taux, le plus bas d'abord, et chaque palier indique combien d'offres il contient et le montant de chacune ; les montants ne sont jamais additionnés, puisque vous prenez une offre entière. Vous pouvez saisir le taux le plus élevé que vous acceptez, qui ne fait que masquer des offres et indique combien. À côté de la demande, la page montre les prêteurs prêts pour votre paire : un service de rapprochement remplit une demande à partir de leurs fonds quand ses conditions entrent dans leurs limites, donc un remplissage est probable mais ni immédiat ni garanti. Si ce réseau a désactivé l'appariement avec ces prêteurs, la page le dit à la place, et si cela ne peut pas être lu, elle dit qu'on ne sait pas si une demande serait remplie. Vos propres offres permanentes ne sont jamais comptées. Les prêteurs permanents ne remplissent que les demandes qui facturent les intérêts de toute la durée et n'acceptent pas de remboursement partiel ; dans le formulaire de demande, un choix qui les exclut est signalé. Si le protocole a mis en pause tous les keepers de ce réseau, la page dit que le service de rapprochement n'en remplit aucune jusqu'à leur reprise, même si un prêteur peut toujours remplir une demande depuis sa propre offre permanente. Les prêteurs permanents ne remplissent pas non plus une demande qui paie les intérêts selon un calendrier. Un prêteur qui ne laisse remplir contre lui que les remplisseurs qu'il a choisis est affiché à part, sans le remplissage probable, car on ne sait pas si le service de rapprochement en fait partie. Tant que le protocole est en pause, la page indique qu'aucune demande n'est publiée ni remplie contre eux jusqu'à sa reprise.

<a id="borrow-review"></a>

### Borrow: Vérifier et signer

Avant que votre wallet ne s'ouvre, la vérification montre chaque chiffre : ce que vous recevez, les frais, ce que vous bloquez, le taux, ce que vous devez à l'échéance, le délai de grâce et ce que vous pouvez perdre. Vous cochez une case pour accepter les Informations sur les risques et les Conditions ; si les chiffres changent avant votre confirmation, la case se décoche. Votre wallet vous demande ensuite de signer les conditions, ce qui ne coûte rien, d'approuver exactement la garantie si nécessaire, puis d'envoyer l'acceptation, que l'app essaie d'abord à blanc. Si cela s'arrête après une approbation, l'app demande de la remettre et dit si c'est fait. Ensuite, l'app vérifie sur la chaîne le prêt ouvert, ce qui est arrivé et ce qui a été bloqué. Il indique aussi les conditions du prêt sur sa durée, chacune même lorsqu'elle est celle par défaut : remboursement partiel, vente de la garantie, et tout refinancement ou prêt lié. Le montant dû suppose aucune pause : une pause repousse l'échéance et les intérêts continuent de courir pendant celle-ci. La vérification indique aussi la valeur que le protocole donne maintenant au montant et à la garantie ; ces chiffres sont informatifs et suivent le prix. Lorsque la garantie a un prix, votre signature enregistre aussi le seuil de liquidation et la décote que la vérification a montrés, et le prêt ne s'ouvre pas si l'un d'eux a depuis évolué en votre défaveur : un seuil plus bas ou une décote plus forte. Une demande d'emprunt que vous publiez enregistre la même limite.

<a id="borrow-fee"></a>

### Borrow: Les frais d'ouverture

Ouvrir un prêt coûte une petite part du montant, prélevée une fois, dans le token emprunté, et déduite de ce que vous recevez ; la vérification montre le taux en vigueur. Vous devez des intérêts sur le montant entier. Votre niveau de remise réduit les frais quand la remise sur les frais est activée et que le token emprunté est liquide. Aucun VPFI n'est pris ni conservé pour ces frais, et rien n'est remboursé plus tard. Rien de ces frais ne vous revient : une part n'en est versée qu'à une personne extérieure au prêt qui soumet un appariement.

<a id="borrow-risks"></a>

### Borrow: Risques

Un prêt peut vous coûter votre garantie. Si vous n'avez pas remboursé à la fin du délai de grâce, le prêt est en défaut et le prêteur est payé sur votre garantie : vendue pour lui là où le protocole le peut, remise telle quelle sinon. Avec une garantie liquide, si sa valeur baisse jusqu'à ce que le facteur de santé passe sous 1, n'importe qui peut liquider le prêt et vous perdez de la garantie. Avec des intérêts sur toute la durée, vous devez les intérêts de toute la durée même en remboursant tôt. Avec un calendrier d'intérêts, une période manquée est payée en vendant une partie de votre garantie. Votre garantie reste bloquée jusqu'au remboursement ou au règlement du prêt.

<a id="borrow-request"></a>

### Borrow : Publier votre propre demande

Si aucune offre ne convient, vous pouvez publier votre propre demande d'emprunt pour vos deux tokens : le montant exact, le taux que vous paierez, la durée et la garantie que vous bloquez. La publication déplace la garantie de votre wallet vers votre propre vault, où elle reste tant que la demande est ouverte. Un prêteur qui l'accepte ouvre le prêt aussitôt, à vos conditions, sans vous redemander ; le montant, moins les frais d'ouverture, arrive dans votre wallet. Vous pouvez annuler à partir de cinq minutes après la publication, et la garantie revient dans votre wallet. Une demande expirée ne peut plus être acceptée ; sa garantie reste dans votre vault jusqu'à ce que vous, ou n'importe qui, la clôturiez, puis revient uniquement dans votre wallet. Tant que la page Offres de la prochaine app n'est pas construite, vous suivez, annulez et clôturez une demande sur la page Offres de l'app actuelle ; la vérification le dit avant que quoi que ce soit ne soit bloqué. Sous chaque montant que vous saisissez, le formulaire indique la valeur que le protocole lui donne maintenant, dans sa propre unité ; pour un actif sans prix, il le dit au lieu d'afficher un chiffre.

<a id="borrow-request-terms"></a>

### Borrow : Les conditions de la demande

Un seul prêteur prend tout le montant, ou personne. Chaque chiffre est lu exactement comme vous le saisissez : plus de décimales que n'en a le token sont refusées, jamais arrondies, et le taux va jusqu'à 100 % par an avec deux décimales. Les durées proposées s'arrêtent à la plus longue que le réseau autorise ; vous pouvez aussi saisir une durée en jours. La demande reste ouverte jusqu'à son acceptation ou son annulation, ou pendant le nombre de jours choisi, jusqu'à un an. Les intérêts sur toute la durée, le choix habituel, sont dus en entier même si vous remboursez tôt ; au prorata, seule la période où le prêt est ouvert est facturée. Au prorata, un appariement peut aussi associer votre demande à l'offre au prorata d'un prêteur sur une durée plus longue ; votre prêt dure toujours exactement la durée demandée. Le formulaire montre ce que vous recevriez au taux de frais d'aujourd'hui et devriez à l'échéance si un prêteur l'acceptait maintenant.

<a id="borrow-request-review"></a>

### Borrow : Vérifier et publier une demande

Si une offre ouverte d'un prêteur correspond déjà à votre demande, l'app vous la montre d'abord : acceptez-la maintenant, à ses propres conditions et dans chaque limite que vous avez fixée, ou publiez quand même. Avant que votre wallet ne s'ouvre, l'app demande au protocole d'essayer votre demande à blanc, si bien que la vérification montre la réponse du protocole lui-même. Elle indique ce que vous bloquez maintenant, le montant, le taux et la durée, ce que vous recevriez et comment les frais sont fixés (le taux de frais en vigueur quand un prêteur l'accepte, moins votre niveau de remise sur les frais à ce moment-là ; le chiffre affiché utilise le taux d'aujourd'hui), ce que vous devriez, chaque condition du prêt, quand la demande expire, le ratio prêt-valeur et si une approbation est nécessaire. Vous cochez une case pour accepter les Informations sur les risques et les Conditions. Votre wallet approuve exactement la garantie si nécessaire, l'app essaie de nouveau la demande, puis seulement la publie. Si cela s'arrête après une approbation, l'app demande de la remettre et dit si c'est fait. Ensuite, l'app vérifie sur la chaîne la demande enregistrée et la garantie bloquée.

<a id="borrow-nft-collateral"></a>

### Borrow : un NFT en garantie

Une demande peut bloquer un NFT au lieu d'un jeton. Choisissez la collection comme ce que vous bloquez (les collections de test sont marquées comme NFT, ou collez une adresse) ; qu'une adresse soit un jeton ou une collection de NFT est lu dans son contrat. Saisissez ensuite le numéro du NFT, son identifiant de jeton, affiché dans votre portefeuille ou sur la page de la collection ; le formulaire indique aussitôt si votre portefeuille le détient. Le protocole évalue un NFT à zéro, quel que soit son prix ailleurs : un prêt garanti par un NFT n'a ni ratio prêt-valeur ni liquidation fondée sur un prix, et si vous ne remboursez pas avant la fin du délai de grâce, le prêteur reçoit le NFT lui-même. La publication demande à votre portefeuille d'autoriser le protocole pour ce seul NFT, jamais pour le reste de votre collection, et son transfert dans votre coffre efface cette autorisation de lui-même ; si la demande s'arrête après l'autorisation, l'application demande de la rétablir et dit si c'est fait. Les NFT qui existent en quantités (collections multi-jetons) fonctionnent de la même façon, avec une quantité : saisissez le numéro du jeton et combien en bloquer, et le formulaire indique combien votre portefeuille en détient. Une telle collection ne peut pas autoriser un seul jeton, seulement tous les vôtres qu'elle contient : la publication accorde donc cette autorisation pour cette demande seulement et la retire ensuite par une étape de plus dans le portefeuille, que la demande ait abouti ou non ; une autorisation que vous aviez déjà donnée reste telle que vous l'aviez réglée. Accepter l'offre d'un prêteur qui demande un NFT se fait encore dans l'application actuelle pour l'instant.

<a id="borrow-request-range"></a>

### Borrow: Une fourchette de montants (Avancé)

En mode Avancé, une demande peut accepter une fourchette : le plus petit et le plus grand montant qu'un prêteur peut prêter, à votre taux unique, et, si vous le souhaitez, une garantie plus faible pour le plus petit prêt. Un prêteur qui accepte la demande directement prête le plus petit montant et ne bloque que la garantie fixée pour lui ; le reste revient à votre portefeuille. Les appariements peuvent prêter davantage, jusqu'au plus grand montant, tant que l'appariement est activé sur le réseau ; la vérification indique s'il l'est, et que tant qu'il est désactivé la fourchette n'est remplie qu'une fois. Le protocole refuse un plus grand montant que votre garantie ne couvre pas aux prix du jour, et la vérification indique le maximum qu'elle couvre. La vérification affiche le ratio prêt-valeur aux deux extrémités et avertit lorsqu'un prêteur ne pourrait pas accepter la demande directement aux prix du jour. Les options définies en mode Avancé s'appliquent encore si vous passez en mode Basique : le formulaire le dit et vous permet de les effacer. Un appariement ne bloque que la garantie que demande son prêteur, au moins le plancher ; la revue indique donc le plus grand appariement de toute votre garantie jusqu'au seul plancher, et avertit qu'un prêt apparié peut démarrer plus risqué qu'un prêt direct. Tant que l'appariement est activé, la garantie qu'un appariement ne bloque pas reste avec la demande pour les appariements suivants et ne revient à votre portefeuille qu'à la clôture de la demande ou quand vous l'annulez.

<a id="borrow-request-fill"></a>

### Borrow: Comment une demande est remplie (Avancé)

Une demande d'une seule taille ne se remplit jamais qu'en entier : sans fourchette, elle est donc publiée en tout ou rien ; partiel et immédiat ou annulé demandent une fourchette. Partiel, le mode par défaut, laisse les appariements remplir la demande en un ou plusieurs prêts jusqu'à ce qu'elle soit remplie, annulée ou expirée. Tout ou rien n'admet qu'un seul remplissage du montant entier et ne peut donc pas servir avec une fourchette. Immédiat ou annulé remplit comme partiel, mais seulement jusqu'à l'expiration de la demande, et exige donc une date d'expiration. Le mode de remplissage ne peut pas être modifié après la publication ; pour le changer, annulez la demande et publiez-en une nouvelle. Le protocole permet de modifier les montants, le taux et la garantie tant que la demande est ouverte, jamais en dessous de ce que les appariements ont déjà utilisé, mais cette application ne le propose pas encore : pour l'instant, un changement implique d'annuler et de republier.

<a id="borrow-request-cadence"></a>

### Borrow: Un échéancier d'intérêts (Avancé)

En mode Avancé, une demande peut payer les intérêts selon un échéancier plutôt que tout au remboursement : chaque mois, trimestre, semestre ou année. Le formulaire ne propose que les échéanciers que le protocole autorise pour vos conditions et indique sous chacun de ceux qui sont fermés pourquoi : les intérêts périodiques sont désactivés sur le réseau, un actif n'a pas de prix, le prêt vaut moins que le seuil du protocole (les deux chiffres sont affichés), ou la période n'est pas plus courte que le prêt. La revue montre les intérêts de chaque période et le délai de grâce d'une période manquée. Si une période n'est pas payée avant la fin de son délai de grâce, n'importe qui peut vendre une partie de votre garantie pour la payer, et le prêt reste ouvert. L'échéancier ne peut plus être modifié après publication. Comme les autres options avancées, il continue de s'appliquer si vous passez en mode Basique, et le formulaire le dit.

<a id="borrow-request-tariff"></a>

### Borrow: Le tarif de frais Full (Avancé)

En mode Avancé, une demande peut prendre le tarif de frais Full : des frais en VPFI, prélevés dans votre coffre à l'ouverture de chaque prêt, qui ajoutent dix points à la remise sur les frais de prêt, jusqu'au plafond de 50 % du protocole. Les frais de prêt restent facturés dans l'actif prêté, et le tarif n'est pas remboursé. Le formulaire ne le propose que tant que le protocole l'a activé, et affiche le tarif du jour pour votre montant et votre durée. Vous fixez le maximum de VPFI qu'un prêt peut prendre (laissé vide : le tarif du jour pour le plus grand prêt) et ce qui arrive à un prêt qui ne peut pas prendre le tarif à son ouverture : il est refusé, ou il s'ouvre sans lui. Un prêt ne peut le prendre que si, à ce moment, le tarif est activé, l'actif prêté a un prix et est liquide, son tarif reste dans votre maximum et votre coffre détient assez de VPFI libres. Le tarif est fixé par une seconde transaction après la publication ; un prêteur qui prend la demande avant sa confirmation ouvre donc un prêt sans lui.

<a id="lend-start"></a>

### Lend: Comment ça marche

Pour prêter, vous financez la demande ouverte d'un emprunteur : un montant d'un jeton, le taux qu'il paiera, une durée et une garantie que l'emprunteur a déjà bloquée dans son propre coffre. La financer ouvre le prêt en une seule transaction. Le montant quitte votre portefeuille, l'emprunteur le reçoit moins ses frais d'ouverture, et la garantie reste bloquée pour vous jusqu'à la fin du prêt. Votre côté du prêt est un jeton de position dans votre portefeuille, et c'est son détenteur qui est remboursé. L'emprunteur rembourse le montant plus les intérêts avant l'échéance, et le protocole garde sa part des intérêts. Si aucune demande ne convient, vous pouvez publier votre propre offre de prêt depuis la même page.

<a id="lend-offers"></a>

### Lend: Choisir une demande

Choisissez d'abord ce que vous prêtez et la garantie que vous acceptez ; ce doivent être des jetons différents, et cette page ne propose que des jetons. La page liste les demandes d'emprunt ouvertes pour cette paire, lues dans le protocole lui-même. Chacune indique le montant, le taux et la durée, la garantie bloquée, le ratio prêt-valeur aux prix du jour, le mode de calcul des intérêts, un éventuel calendrier d'intérêts et la part des frais de l'emprunteur qui vous revient. Une demande se finance en entier : si elle indique une fourchette, vous prêtez le plus petit montant de l'emprunteur à son taux le plus élevé. Quand le protocole refuserait une demande, la page dit pourquoi et ne propose aucun bouton. Vos propres demandes, les demandes avec un NFT et les ventes de prêts en cours sont comptées, pas listées. L'ordre (d'abord les demandes que vous pouvez financer, puis le taux le plus élevé) est une commodité, pas un conseil.

<a id="lend-review"></a>

### Lend: Vérifier et signer

Avant l'ouverture de votre portefeuille, la vérification affiche chaque chiffre : ce qui quitte votre portefeuille, ce que reçoit l'emprunteur, les frais et votre part de ceux-ci, la garantie détenue pour vous, le taux, les intérêts dus à l'échéance, la part du protocole sur ceux-ci, ce qui vous revient, le délai de grâce et ce que vous pouvez perdre. Elle indique aussi chaque condition du cycle de vie, même quand c'est la valeur par défaut. Si votre portefeuille détient moins que le montant, la vérification dit combien il manque et ne propose aucune signature. Vous cochez une case pour accepter les Avertissements sur les risques et les Conditions ; si les chiffres changent avant votre confirmation, la case se décoche. Votre portefeuille vous demande ensuite de signer les conditions, ce qui ne coûte rien, d'approuver exactement le montant si nécessaire, et d'envoyer l'acceptation, que l'application essaie d'abord à blanc. Si cela s'arrête après une approbation, l'application propose de rétablir l'approbation et dit si c'est fait. Ensuite, l'application vérifie sur la chaîne le prêt ouvert, ce qui a quitté votre portefeuille et ce qui y est revenu.

<a id="lend-fee"></a>

### Lend: Les frais et la part du protocole

Les frais d'ouverture sont à la charge de l'emprunteur : une petite part du montant, prélevée une fois dans l'actif prêté et déduite de ce que reçoit l'emprunteur. Vous prêtez le montant entier, et l'emprunteur le doit en totalité avec les intérêts. Rien de ces frais ne vous revient, même si vous envoyez vous-même l'acceptation : une part n'en est versée qu'à une personne extérieure au prêt qui soumet un appariement. Si l'emprunteur a choisi le tarif de frais Full et qu'il s'applique à l'ouverture du prêt, les frais sont plus bas. Quand des intérêts sont payés, le protocole garde sa part, au taux en vigueur à l'ouverture du prêt ; votre palier de remise sur les frais peut réduire cette part tant que votre réglage de remise est activé. La vérification affiche le taux du jour et le maximum que cette part peut prendre.

<a id="lend-risks"></a>

### Lend: Risques

Prêter peut vous faire perdre de l'argent. Si l'emprunteur n'a pas remboursé à la fin du délai de grâce, le prêt est en défaut et vous êtes payé sur la garantie : vendue pour vous là où le protocole le peut, remise telle quelle sinon, et une vente peut rapporter moins que ce qui vous est dû. Avec une garantie liquide, n'importe qui peut liquider le prêt dès que son facteur de santé passe sous 1 ; la vente vous rembourse en premier, mais une forte baisse peut laisser moins que ce qui vous est dû. Un jeton illiquide est valorisé à zéro, il n'y a donc pas de liquidation fondée sur le prix, et en cas de défaut vous recevez toute la garantie, quelle que soit sa valeur. Vous ne pouvez pas reprendre le montant avant la fin du prêt ; sortir plus tôt signifie vendre votre position à un autre prêteur. Avec des intérêts au prorata, un remboursement anticipé vous rapporte moins. Une pause repousse l'échéance, et les intérêts continuent de courir pendant celle-ci.

<a id="lend-offer"></a>

### Lend : Publier votre propre offre

Si aucune demande ne convient, vous pouvez publier votre propre offre de prêt pour vos deux jetons : le montant exact que vous prêtez, le taux que vous demandez, la durée et la garantie qu'un emprunteur doit bloquer. La publication déplace le montant de votre portefeuille vers votre propre coffre, où il reste bloqué tant que l'offre est ouverte. Un emprunteur qui l'accepte ouvre le prêt aussitôt, à vos conditions, sans vous redemander : il reçoit le montant moins ses frais d'ouverture, et sa garantie est bloquée dans son coffre pour vous. Tant que l'appariement est activé sur le réseau, n'importe qui peut aussi associer votre offre à la demande d'un emprunteur ; sans parts, ce prêt prête tout votre montant à votre taux, contre au moins la garantie que vous demandez. La vérification indique si l'appariement est activé en ce moment. Vous pouvez annuler à partir de cinq minutes après la publication, et le montant revient dans votre portefeuille. Une offre expirée ne peut plus être acceptée ; son montant reste dans votre coffre jusqu'à ce que vous, ou n'importe qui, la fermiez, puis revient uniquement dans votre portefeuille. Tant que la page Offres de la prochaine application n'est pas construite, vous suivez, annulez et fermez une offre sur la page Offres de l'application actuelle ; la vérification le dit avant que rien ne soit bloqué. Si une demande d'emprunt ouverte correspond déjà à votre offre, l'app vous la montre d'abord : financez-la maintenant, à ses propres conditions et dans chaque limite que vous avez fixée, ou publiez quand même.

<a id="lend-offer-terms"></a>

### Lend : Les conditions de l'offre

Sauf si vous fixez des parts en mode avancé, un seul emprunteur prend tout le montant, ou personne, et doit bloquer exactement la garantie que vous fixez. Le formulaire indique combien du jeton prêté votre portefeuille détient. Chaque chiffre est lu exactement comme vous le saisissez : plus de décimales que le jeton n'en a sont refusées, jamais arrondies, et le taux va jusqu'à 100 % par an avec deux décimales. Les durées proposées s'arrêtent à la plus longue que le réseau autorise. L'offre reste ouverte jusqu'à son acceptation ou son annulation, ou pendant le nombre de jours que vous choisissez, jusqu'à un an. Les intérêts sur toute la durée, le choix habituel, signifient qu'un remboursement anticipé ne réduit pas ce que vous gagnez ; au prorata, vous n'êtes payé que pour le temps où le prêt est ouvert. Au prorata, la durée que vous fixez est la plus longue pour laquelle vous prêtez : un appariement peut associer votre offre à une demande au prorata sur une durée plus courte, et ce prêt ne dure, et ne vous rapporte des intérêts, que pendant la durée de l'emprunteur ; un emprunteur qui prend votre offre directement obtient toute votre durée. Vous pouvez aussi permettre à l'emprunteur de rembourser une partie en avance. Le formulaire montre ce que l'emprunteur vous devrait à l'échéance s'il acceptait l'offre maintenant. En mode avancé, une offre peut aussi être prêtée en parts, porter un mode d'exécution, payer les intérêts selon un échéancier et prendre le tarif de frais Full.

<a id="rate-check"></a>

### Comparer votre taux aux prêts récents

Sous le taux, sur les deux formulaires de publication, l'offre d'un prêteur et la demande d'un emprunteur, l'application affiche le taux médian des prêts ouverts sur la même paire et la même durée au cours des 30 derniers jours, et leur nombre. Si votre taux s'en écarte de plus de cinq points, elle vous avertit et indique dans quel sens : un prêteur très en dessous du marché, ou un emprunteur très au-dessus, publie l'offre prise en premier quand les taux bougent ; dans l'autre sens, l'offre risque de rester sans preneur. Ce n'est qu'un avertissement, vous pouvez quand même publier. S'il n'y a aucun prêt récent à comparer, si la garantie est un NFT ou si l'index du protocole ne peut pas être lu, le formulaire le dit au lieu de se taire.

<a id="public-queue"></a>

### Réseaux à file d'attente publique

Sur Ethereum, BNB Chain et Polygon (et BNB Testnet et Polygon Amoy), une transaction envoyée attend dans une file publique avant d'être incluse, et quiconque observe cette file, robots compris, peut la voir et agir avant vous : prendre une offre avant que votre annulation n'arrive, ou agir sur un prêt avant votre remboursement. Sur ces réseaux, la revue de la publication, de la prise ou de l'annulation d'une offre, du remboursement et de l'ajout de garantie le signale donc avant l'ouverture de votre portefeuille. Certains portefeuilles peuvent envoyer une transaction en privé ; regardez dans leurs réglages de réseau ou de sécurité. L'application ne peut pas choisir cette voie pour vous, et l'envoi habituel ne change que qui peut voir la transaction avant qu'elle n'arrive. Base, Arbitrum et Optimism n'ont pas de file publique : rien n'y est affiché.

<a id="lend-offer-parts"></a>

### Lend : Une offre en parts (Avancé)

En mode avancé, une offre de prêt peut être prêtée en parts. Le montant saisi reste le montant entier : la publication bloque tout, et un emprunteur qui prend votre offre directement emprunte tout. Vous ajoutez la plus petite part qu'un appariement peut prêter. Tant que l'appariement est activé sur le réseau, les apparieurs peuvent prêter votre offre à plusieurs emprunteurs, chaque prêt entre la plus petite part et ce qui reste, à votre taux. Chacun demande au moins la part de votre garantie qui correspond à sa part, arrondie vers le bas, et la vérification montre ce que demande la plus petite part. Dès qu'un appariement a prêté une part, aucun emprunteur ne peut prendre le reste directement ; seuls d'autres appariements le peuvent, et vous pouvez annuler l'offre pour reprendre le reste. Quand il reste moins que la plus petite part, le protocole le renvoie à votre portefeuille et ferme l'offre. La vérification indique si l'appariement est activé en ce moment ; tant qu'il est désactivé, seul un emprunteur qui prend tout ouvre un prêt. Le mode d'exécution fonctionne comme pour une demande : partiel par défaut, tout ou rien pour un seul prêt du montant entier (donc sans parts), ou immédiat ou annulé, qui exige une expiration ; il ne peut pas être modifié après la publication. Le protocole refuse une offre qui demande moins de garantie que le montant entier n'en exige aux prix du jour, et la vérification indique le minimum demandé. Les options fixées en mode avancé s'appliquent toujours si vous passez en mode Basic : le formulaire le dit et vous permet de les effacer. Sans parts, une offre ne se remplit jamais qu'en entier : elle est donc publiée en tout ou rien ; partiel et immédiat ou annulé demandent des parts.

<a id="lend-offer-schedule"></a>

### Lend : Un échéancier d'intérêts sur une offre (Avancé)

En mode Avancé, une offre de prêt peut porter un échéancier d'intérêts, comme une demande : chaque mois, trimestre, semestre ou année. Le formulaire ne propose que les échéanciers que le protocole autorise pour vos conditions, et indique sous chaque échéancier fermé pourquoi. Avec des parts, le protocole vérifie la plus petite part à la publication, donc une plus petite part sous son seuil ferme les échéanciers plus fins ; chaque prêt est vérifié à nouveau à son ouverture. La revue montre les intérêts de chaque période si un emprunteur prend tout et, avec des parts, sur un prêt de la plus petite part, ainsi que le délai de grâce d'une période manquée. Si une période n'est pas payée à la fin de son délai de grâce, n'importe qui peut vendre une partie de la garantie de l'emprunteur pour vous la payer, et le prêt reste ouvert. L'échéancier ne peut pas être modifié après la publication.

<a id="lend-offer-tariff"></a>

### Lend : Le tarif de frais Full sur une offre (Avancé)

En mode Avancé, une offre de prêt peut prendre le tarif de frais Full : des frais en VPFI, prélevés dans votre coffre à l'ouverture de chaque prêt issu de l'offre, calculés selon le montant et la durée de ce prêt. En échange, la part du protocole sur les intérêts de ce prêt reçoit dix points de remise de plus, jusqu'à son plafond de 50 % ; la part reste prélevée dans l'actif prêté. Les points supplémentaires valent pour la durée du prêt : si le prêt est prolongé pour une nouvelle durée, ils cessent pour celle-ci. Ils appartiennent à la position de prêteur, donc celui qui la détient au paiement des intérêts les reçoit. Le tarif n'est pas remboursé. Le formulaire affiche le tarif du jour pour le montant entier, le plus grand prêt que l'offre ouvre. Vous fixez le maximum de VPFI qu'un prêt peut prendre, et si un prêt qui ne peut pas prendre le tarif est refusé ou s'ouvre sans lui. Un prêt ne peut le prendre que si, à ce moment, le tarif est activé, l'actif prêté a un prix et est liquide, son tarif est dans votre maximum et votre coffre détient assez de VPFI libre. Le tarif est fixé par une seconde transaction après la publication, donc un prêt ouvert depuis l'offre avant sa confirmation, par un emprunteur ou par un appariement, s'ouvre sans lui.

<a id="lend-offer-review"></a>

### Lend : Vérifier et publier une offre

Avant l'ouverture de votre portefeuille, l'application demande au protocole d'essayer votre offre à blanc, si bien que la vérification montre la réponse du protocole lui-même. Elle indique ce que vous bloquez maintenant, le montant qu'un emprunteur prend, la garantie qu'il doit bloquer, le taux et la durée, ce que l'emprunteur recevrait au taux de frais d'aujourd'hui, les intérêts à l'échéance, la part du protocole et ce qui vous revient, chaque condition du cycle de vie, quand l'offre expire, le ratio prêt-valeur aux prix d'aujourd'hui et si une approbation est nécessaire. Si votre portefeuille détient moins que le montant, la vérification indique ce qui manque et ne propose aucune signature. Vous cochez une case pour accepter les Avertissements sur les risques et les Conditions. Votre portefeuille approuve exactement le montant si nécessaire, l'application essaie de nouveau l'offre, et seulement alors la publie. Si tout s'arrête après une approbation, l'application demande de remettre l'approbation en l'état et dit si c'est fait. Ensuite, l'application vérifie sur la chaîne l'offre enregistrée et le montant bloqué dans votre coffre.

<a id="lend-offer-fee"></a>

### Lend : Les frais de votre offre

Publier une offre ne vous coûte aucuns frais. Les frais d'ouverture sont ceux de l'emprunteur : une petite part du montant, prélevée une fois dans l'actif prêté quand un emprunteur accepte votre offre, au taux en vigueur à ce moment, et retirée de ce qu'il reçoit. Vous prêtez tout le montant, et l'emprunteur vous le doit en entier avec les intérêts. Quand les intérêts sont payés, le protocole garde sa part, au taux en vigueur à l'ouverture du prêt ; votre palier de réduction des frais peut baisser cette part tant que votre réglage de réduction est activé. La vérification montre le taux d'aujourd'hui et le maximum que cette part peut prendre ; si ce taux ne peut pas être lu, la vérification le dit au lieu d'afficher un chiffre.

<a id="positions"></a>

### Positions : vos positions de prêt

Positions liste chaque prêt que vous avez accordé ou contracté sur ce réseau, à partir des jetons de position détenus par votre wallet ; une position transférée à quelqu'un d'autre quitte donc votre liste. Les paiements prêts à être récupérés viennent d'abord et ouvrent Claims. Viennent ensuite les prêts en cours, l'échéance la plus urgente d'abord, comme sur Home. Les prêts terminés viennent en dernier, chacun avec sa fin : remboursé, en défaut, réglé ou clos par un appariement. Un prêt terminé dont le paiement attend encore vous renvoie vers Claims.

Tous, Prêtés et Empruntés filtrent les trois listes à la fois. Positions n'affirme que vous n'avez rien qu'après avoir tout lu ; si une liste n'a pas pu être lue en entier, il le dit. Chaque prêt ouvre sa propre page, qui montre les actions qui vous sont ouvertes. La liste elle-même ne signe jamais rien.

Avec deux prêts en cours ou plus, un récapitulatif vient en premier. Pour chaque côté, il indique le principal encore dû ou encore prêté, par jeton (des montants en jetons différents ne sont jamais additionnés, et les locations de NFT sont comptées), la prochaine date d'échéance d'un paiement avec un lien vers son prêt, et les prêts en retard ou en repli (fallback), chacun avec son lien. Les intérêts ne sont pas inclus dans ces totaux ; la page de chaque prêt indique ce que coûte son remboursement maintenant. Pour une location, cette date est sa clôture sur le loyer payé d'avance ; elle n'est donc jamais appelée remboursement.

<a id="position"></a>

### Position : un prêt

Chaque prêt a sa propre page. Elle commence par le statut du prêt, puis votre rôle : le côté que votre wallet détient maintenant, car les jetons de position peuvent être vendus ou transférés. Si vous ne détenez aucun côté, vous consultez le prêt. Une échéance qui vous concerne est formulée pour votre côté. Une fois le délai de grâce écoulé, la page indique que n'importe qui peut lancer le défaut, et seulement quand le protocole le confirme.

Viennent ensuite les dates du prêt (l'échéance de la période en cours avant tout crédit de pause, le temps ajouté pendant une pause du protocole, l'échéance et la fin du délai de grâce), ses conditions telles qu'elles sont maintenant (un remboursement partiel réduit le capital encore dû), son facteur de santé et l'endroit où sa garantie est détenue. Un chiffre qui n'a pas pu être lu est affiché comme inconnu. Si la garantie n'a pas de prix, un défaut remet au prêteur la garantie elle-même, et la page le dit. Si le réseau réserve une bande juste au-dessus du seuil de liquidation à un appariement interne avec un autre prêt, la page l'indique : dans cette bande, aucune vente externe ne peut clore le prêt. Une location de NFT n'a pas de garantie : en cas de défaut, l'usage du locataire prend fin, le loyer prépayé va au prêteur moins la part du protocole et la réserve va à la trésorerie. Le remboursement intégral, le remboursement partiel, l'ajout et la reprise de garantie sont ses premières actions ; les autres arrivent dans de prochaines mises à jour.

Si vous détenez le côté prêteur d'un prêt en cours, la page affiche aussi votre remise sur les frais pour ce prêt : la remise sur la part du protocole dans vos intérêts. C'est la plus basse entre votre remise au moment où vous avez pris la position et votre remise à chaque règlement, et la page indique quand la première la plafonne. Elle ne compte que tant que votre réglage de remise sur les frais est activé, et la page indique quand il est désactivé. Le mode Avancé affiche en plus les deux valeurs, la façon dont ce réseau accorde la remise et si un tarif de frais Full s'y ajoute. Là où les contrats de ce réseau ne la communiquent pas encore, la page le dit au lieu d'afficher une absence de remise.

<a id="repay"></a>

### Rembourser intégralement

Sur un prêt en cours, la page propose de le rembourser intégralement. Tout le monde peut rembourser, sauf le prêteur. Si vous ne détenez pas la position d'emprunteur, payer ne vous donne aucun droit sur la garantie : seul son détenteur peut la récupérer. Le remboursement est suspendu dès la fin du délai de grâce (le prêt passe alors en défaut) et tant qu'un ordre de swap-to-repay est en attente.

Ce que vous devez augmente à chaque seconde, et le protocole prend le montant au moment où votre remboursement est confirmé. L'examen montre deux chiffres : ce que cela coûte maintenant et ce que cela coûterait environ trente minutes plus tard. Votre portefeuille approuve exactement le second chiffre. Si vous aviez déjà approuvé davantage, même un montant illimité, l'approbation est ramenée à ce chiffre pour le remboursement, car le remboursement ne fixe lui-même aucun maximum. L'approbation limite le montant, pas le temps : un remboursement confirmé plus tard ne passe que tant que ce qui est dû y tient encore, sinon il est refusé et rien ne bouge. Sur un prêt qui facture la durée entière, le montant ne grandit pas avant l'échéance, donc un remboursement plus tardif peut encore passer. Ce que le remboursement n'utilise pas de l'approbation est remis en place ensuite. Puis l'emprunteur récupère la garantie et le prêteur récupère le principal et les intérêts dans Claims.

Si le prêt a dépassé son échéance et se trouve dans son délai de grâce, la vérification décompte jusqu'à la fin du délai selon l'horloge de la chaîne. Ensuite, le protocole refuse un remboursement et n'importe qui peut déclarer un défaut ; la transaction minée en premier l'emporte, alors envoyez votre remboursement bien avant. À une heure ou moins de la fin, la vérification vous dit de l'envoyer maintenant. Un paiement partiel affiche le même décompte.

<a id="interest-schedule"></a>

### Échéancier des intérêts

Un prêt assorti d'un échéancier doit des intérêts à chaque période (un mois, un trimestre, six mois ou un an), pas seulement à la fin. Sa page montre la période en cours : quand elle se termine, quand son délai de grâce se termine, les intérêts qu'elle doit, ce qui a été payé et ce qui reste dû. Les intérêts d'une période sont calculés sur le capital et le taux tels qu'ils sont maintenant, donc un remboursement partiel les réduit.

Une fois une période et son délai de grâce écoulés, n'importe qui peut la régler. Une période payée fait seulement avancer l'échéance ; pour une période encore incomplète, juste assez de garantie de l'emprunteur est vendue pour couvrir ce qui est dû et les frais de la vente. La page indique si le règlement est ouvert maintenant. Elle nomme l'interrupteur de règlement périodique du réseau lorsqu'il est coupé (rien ne peut alors être réglé et aucune garantie n'est vendue) et la pause du protocole tant qu'elle dure (le règlement s'arrête et le temps de pause s'ajoute aux dates de la période). Une pause repousse les dates de la période de la durée de pause, mais les intérêts qu'une période doit restent ceux d'une période ; les intérêts continuent de courir pendant la pause, et tout intérêt payé par un remboursement compte pour la période.

<a id="partial-repay"></a>

### Rembourser une partie d'un prêt

Le détenteur de la position emprunteur peut rembourser une partie du principal d'un prêt en cours depuis sa page, lorsque les conditions du prêt le permettent. Saisissez la part du principal : le protocole accepte au moins sa part minimale pour le jeton prêté, et moins que la totalité du principal (tout rembourser, c'est « Rembourser en totalité »). Les intérêts courus depuis le dernier paiement d'intérêts du prêt s'y ajoutent. Le prêt continue avec le principal réduit, et sa date d'échéance ne bouge pas.

La vérification montre la part, les intérêts, le principal restant et ce que couvre l'autorisation. Sur un prêt au prorata avant son échéance, les intérêts sont exacts. Sur un prêt à intérêts sur toute la durée, ou après l'échéance, on lit « au plus » : le chiffre du protocole que lit l'application compte aussi le reste de la durée ou des pénalités de retard, qu'un paiement partiel ne facture pas. Le paiement partiel est suspendu tant qu'une demande de refinancement du prêt ou une offre de compensation sur la position emprunteur est active, et dès la fin du délai de grâce.

<a id="add-collateral"></a>

### Ajouter de la garantie

Le détenteur de la position emprunteur peut ajouter de la garantie à un prêt en cours depuis sa page. Cela relève le facteur de santé du prêt et abaisse son ratio prêt-valeur, ce qui l'éloigne de la liquidation. Vous ajoutez davantage du même jeton que le prêt détient déjà : le protocole n'en accepte pas d'autre. Vous pouvez en ajouter que son prix soit lisible ou non ; tant qu'il ne l'est pas, le facteur de santé et le ratio prêt-valeur ne sont pas connus, et un prêt en fallback ne repart pas. Un prêt garanti par un NFT ne peut pas être complété. Saisissez le montant ; le formulaire indique ce que détient votre portefeuille.

L'examen montre la garantie avant et après, où elle est conservée (dans votre coffre, liée au prêt jusqu'à sa fin), ainsi que le facteur de santé et le ratio prêt-valeur du prêt maintenant. Votre portefeuille approuve exactement le montant si votre approbation ne le couvre pas déjà, et l'application essaie d'abord le complément en simulation. Ensuite, l'application affiche le facteur de santé et le ratio prêt-valeur calculés par le protocole après le complément. L'ajout reste possible même quand le protocole est en pause. Un prêt en fallback repart s'il retrouve, grâce au complément, les limites d'ouverture du protocole ; sinon la garantie est ajoutée et le prêt reste en fallback. La garantie ajoutée peut être perdue avec le reste si le prêt est liquidé ou fait défaut. Si vous avez repris la position emprunteur et que le prêt est en fallback, le complément va dans le coffre de l'emprunteur que le prêt enregistre, et ne passe dans le vôtre que s'il remet le prêt en cours.

<a id="take-back-collateral"></a>

### Reprendre de la garantie

Tant qu'un prêt court, le détenteur de la position d'emprunteur peut reprendre, depuis la page du prêt, la garantie au-delà de ce dont le prêt a besoin. Le protocole calcule le maximum pour que le facteur de santé reste au minimum du prêt ou au-dessus et que le ratio prêt/valeur reste sous son plafond d'ouverture. Cette limite évolue avec les prix et à mesure que les intérêts courent, et le formulaire l'affiche pendant la saisie. Reprendre de la garantie rapproche le prêt de la liquidation.

La revue montre la garantie maintenant et après, qu'elle passe de votre coffre à votre portefeuille, la limite actuelle, ainsi que le facteur de santé et le ratio prêt/valeur actuels. Aucune approbation n'est nécessaire : votre portefeuille demande une seule confirmation, après que l'app a testé le retrait en simulation. Le protocole revérifie ses limites à la confirmation : si les prix ont bougé et que le montant ne passe plus, le retrait est refusé et rien ne bouge. Une pause du protocole, un ordre swap-to-repay en attente, une demande de refinancement en cours ou une mise en vente par le prêteur le bloque, et le protocole ne laisse reprendre de garantie que pour un jeton qu'il valorise. Si le mode protégé est activé sur votre compte, la garantie attend dans sa file de paiements pendant le délai du compte avant d'arriver dans votre portefeuille, et la revue le dit.

<a id="collect-a-payout"></a>

### Encaisser un versement

Quand un prêt prend fin, le protocole enregistre ce qui revient à chaque partie, et le détenteur de chaque position l'encaisse depuis la page du prêt ou depuis Réclamations. Il paie celui qui détient la position aujourd'hui : une position que vous avez achetée vous paie. Le versement du prêteur est le principal et les intérêts, ou ce qu'un défaut ou une liquidation a récupéré, plus les fonds retenus pour le prêteur et, pour une location, le NFT loué. Le versement de l'emprunteur est la garantie rendue ou ce qui reste, plus un excédent retenu pour l'emprunteur. L'encaissement brûle votre jeton de position, et une fois que les deux parties ont encaissé, le prêt est soldé.

La revue liste chaque paiement que fait la réclamation et ce que les anciens vendeurs d’une position de prêteur prennent en premier (des intérêts gagnés et non payés). Une réclamation paie votre propre coffre, compté comme vos fonds, vous choisissez donc d’avance : « Claim and withdraw », ou « Claim to my vault » pour prêter de nouveau l’argent ou l’utiliser en garantie. Avec « Claim and withdraw », une fois la réclamation confirmée, l’app ouvre le retrait d’exactement ce qui est arrivé dans votre coffre, et votre portefeuille vous demande une seconde confirmation ; avec le mode protégé activé, ce retrait attend le délai de votre compte. Si un retrait est refusé ou que vous le fermez, la réclamation reste acquise et l’argent reste dans votre coffre, d’où vous pouvez le retirer de nouveau. Aucune approbation n’est nécessaire, et chaque étape est d’abord essayée en simulation. Une pause du protocole arrête toute réclamation. Tant qu’un prêt est en fallback, le paiement de l’emprunteur attend que le prêteur réclame, et la réclamation du prêteur met fin au fallback : l’emprunteur ne peut plus le régulariser. La carte finale montre ce que la transaction a réellement payé. Claims et l’accueil commencent par « Ready to claim » : le total, par jeton, de chaque paiement que vous pouvez réclamer maintenant ; les paiements qui attendent encore ou n’ont pas pu être lus sont nommés, pas ajoutés.

<a id="claim-everything"></a>

### Tout réclamer

Claims s'ouvre sur « Tout réclamer » : chaque versement que vous pouvez encaisser maintenant, réuni en une seule transaction. Il liste les versements des prêts terminés dont vous détenez la position, les récompenses d'interaction, le capital non prêté de vos offres permanentes, le VPFI libre de votre coffre et, si vous êtes bénéficiaire, la paie retirable. Chaque versement a un interrupteur, vous pouvez donc en exclure n'importe lequel. Le VPFI libre du coffre est désactivé sauf si vous l'activez, car il fixe votre niveau de remise sur les frais, de même que le capital d'une offre permanente qui prête encore. Les intérêts qui vous sont dus sur une position vendue, et un prêt en fallback, s'encaissent séparément. Chaque versement s'exécute seul dans la transaction : celui que le protocole refuse est ignoré et reste listé, et les autres sont tout de même payés. Une transaction porte au plus 30 versements ; le reste attend une seconde transaction. Rien ne quitte votre portefeuille, votre portefeuille demande donc une fois, après un essai, et la carte finale montre chaque versement encaissé ou ignoré et où l'argent est arrivé. Une pause arrête toute réclamation. Il offre le même choix qu’un paiement seul : réclamer les paiements de prêts et les retirer vers votre portefeuille, ou les garder dans votre coffre. Chacun des autres paiements va là où sa propre ligne l’indique, et chaque jeton retiré demande une confirmation de plus à votre portefeuille. Le VPFI libre part comme un retrait : quand la limite de retrait de la plateforme s'applique, le montant entier attend dans votre file de versements.

<a id="payout-queue"></a>

### Versements en attente dans votre file

Avec le mode protégé actif, tout ce qui quitte votre coffre vers votre portefeuille attend le délai de votre compte dans une file de versements. Sans lui, seul un retrait au-delà de la limite de retrait de la plateforme y attend, et c'est alors le montant entier qui attend. Réclamations liste ce qui y attend, le plus proche d'abord, chacun avec un court code de demande : chaque alerte sur un versement affiche le même code, ce qui vous permet de relier un message à une demande. Chaque ligne indique ce qu'elle paie, où elle va et quand elle peut être libérée. Une fois un versement dû, n'importe qui peut le libérer, et il ne paie que la destination qu'il a enregistrée ; si cette destination n'est plus autorisée, le libérer l'annule. Vous, ou l'un de vos signataires secondaires, pouvez annuler un versement à tout moment, même pendant une pause, et l'actif reste dans votre coffre. Si votre compte exige une approbation, un signataire secondaire approuve d'abord chaque versement ; un signataire trouve votre compte en mode avancé en collant son adresse. Une pause retient les libérations jusqu'à sa fin ou, après une longue pause, jusqu'à l'ouverture de sa voie de sortie. Chaque action sollicite votre portefeuille une fois, et la carte de fin montre ce que la transaction a fait.

<a id="seller-interest"></a>

### Les intérêts d'une position que vous avez vendue

Quand vous vendez une position de prêteur, les intérêts gagnés pendant que vous la déteniez et pas encore payés restent à vous, sous forme de créance sur le prêt. Claims liste chaque prêt sur lequel vous détenez une telle créance, avec ce qui vous est dû après la part d'intérêts du protocole et ce qui attend déjà dans votre coffre. Tant que le prêt court, chaque paiement d'intérêts règle d'abord les créances ouvertes, la plus ancienne d'abord, dans le coffre de chaque vendeur ; tant que rien n'atteint le vôtre, il n'y a rien à retirer. Une fois le prêt terminé, le retrait répartit d'abord ce que le côté prêteur a récupéré : le principal du détenteur d'abord, puis chaque créance de vendeur, la plus ancienne d'abord. Toutes les créances ouvertes se ferment alors, et ce qu'une créance ne reçoit pas reste impayé. Les prêts viennent de l'index de l'app ; s'il ne peut pas les lister, cherchez un prêt par son numéro, lu sur la chaîne seule. Aucune approbation n'est nécessaire : votre portefeuille demande une fois, après une simulation, et la carte finale montre ce que la transaction a payé.

<a id="frozen-proceeds"></a>

### Quand un paiement est gelé

Si le contrôle des sanctions signale votre portefeuille, le protocole ne prend rien de ce qui vous est dû et n'empêche jamais un prêt de se clore : l'autre partie reçoit quand même ce que son côté récupère. Votre part est mise de côté dans un coffre, verrouillée, et libérée dès que votre portefeuille est retiré de la liste. Claims et la page du prêt affichent alors « Gelé, en attente de retrait de la liste » et ne proposent aucun bouton pour encaisser. Si le contrôle ne peut pas être lu et que votre portefeuille a déjà été confirmé comme signalé, un paiement gelé reste verrouillé jusqu'à ce que le contrôle réponde à nouveau, et un paiement dû à votre portefeuille pendant ce temps est mis de côté de la même façon, car le protocole le traite toujours comme signalé ; une panne seule ne gèle jamais un portefeuille qui n'a jamais été confirmé comme signalé. Sur un prêt en cours, sa page indique aussi ce que le prêt a déjà payé et qui est réservé à la position du prêteur jusqu'à ce qu'il l'encaisse, et un prêt remboursé indique s'il attend un excédent que l'emprunteur n'a pas encore encaissé.

<a id="extension-reserves"></a>

### Réserves de prolongation

Si vous détenez la position d'emprunteur d'un prêt, vous pouvez mettre de côté le jeton du prêt dans votre propre coffre pour ses prolongations. Une prolongation, celle du keeper ou la vôtre, puise d'abord dans cette réserve. La réserve reste la vôtre. Claims liste chaque prêt où il vous en reste, et indique si une prolongation peut encore y puiser : seulement tant que le prêt court et que vous détenez sa position d'emprunteur. Vous pouvez reprendre toute la réserve à tout moment tant que le protocole n'est pas en pause, quel que soit l'état du prêt ; si le prêt court encore, sa prochaine prolongation puise alors dans votre autre solde du jeton. Les prêts sont trouvés dans l'index de l'app ; s'il ne peut pas les lister, recherchez un prêt par son numéro. Aucune approbation n'est nécessaire, votre portefeuille demande donc une fois, après un essai, et la carte finale montre où l'argent est arrivé.

<a id="vault-holdings"></a>

### Votre coffre

La page Coffre montre votre propre coffre sur le réseau auquel vous êtes connecté : son adresse complète, avec un lien vers l'explorateur. C'est un contrat que le protocole tient pour votre seul portefeuille ; rien de ce qu'il contient n'est mis en commun avec les avoirs d'autrui, et les actifs n'en sortent que selon les règles du protocole. Si vous n'avez pas encore de coffre, la page le dit et propose d'en créer un ; votre premier dépôt ou votre première offre le créerait de toute façon. Le créer ne déplace rien et ne demande aucune autorisation, donc votre portefeuille demande une fois. Chaque actif affiche trois chiffres du protocole : Dans votre coffre (ce que le protocole y compte comme vôtre), Libre à retirer maintenant et Retenu par vos positions (ce que gardent vos prêts, offres, réclamations, réserves ou paiements en file). Un jeton envoyé dans votre coffre par un simple transfert n'est pas compté et ne peut être retiré tant que vous ne l'avez pas adopté ; la ligne le dit et renvoie à l'endroit où l'adopter ou le désavouer. La page liste les actifs que vous avez déposés et ceux que nomment vos prêts, les offres que vous avez créées et vos offres permanentes ; un jeton envoyé par simple transfert n'apparaît donc que si l'un d'eux le nomme. Les petites lignes et les lignes vides sont masquées derrière un interrupteur qui les compte. Le VPFI de votre coffre fixe votre palier de remise sur les frais ; le détenir pour cela ne le met pas en gage, et le VPFI que vous engagez pour un prêt ou une offre apparaît comme retenu. Chaque actif dont une part est libre a un bouton Retirer.

<a id="vault-deposit"></a>

### Déposer dans votre coffre

Déposer, sur la page Coffre, déplace un jeton ou un NFT de votre portefeuille vers votre propre coffre, hors de tout prêt. Choisissez ce que vous déposez : un jeton suggéré ou une collection de test, ou collez une adresse ; s'il s'agit d'un jeton, d'un NFT ou d'une collection multi-jetons est lu dans son contrat. Saisissez ensuite le montant, l'identifiant du NFT, ou l'identifiant du jeton et la quantité. Si des Conditions d'utilisation sont en vigueur et que vous ne les avez pas acceptées, l'application les demande d'abord, et de nouveau avant la signature si vous passez à un portefeuille qui ne les a pas acceptées. La revue indique ce qui quitte votre portefeuille et vers quel coffre ; si vous n'avez pas encore de coffre, le dépôt le crée. Un jeton demande une approbation pour exactement le montant, un NFT pour ce seul jeton, et une collection multi-jetons une approbation retirée juste après le dépôt, en une étape de portefeuille de plus. Le protocole vérifie le dépôt avant que votre portefeuille l'envoie, et refuse un jeton qui n'arrive pas en entier, comme un jeton prélevant des frais au transfert. Si le dépôt n'aboutit pas, l'application propose de remettre l'approbation. Ce qui arrive est compté comme vôtre. Sans le mode protégé, vous pouvez le retirer aussitôt ; avec lui, un retrait attend le délai de votre compte, et rien ne sort tant que le compte est verrouillé. La revue indique ce qui s'applique. La limite de retrait de la plateforme peut aussi faire attendre un retrait, avec ou sans le mode protégé. Tant que le protocole est en pause, les dépôts sont fermés.

<a id="vault-withdraw"></a>

### Retirer de votre coffre

Retirer, sur un actif de la page Coffre, renvoie la part libre vers votre portefeuille. Libre signifie qu'aucun prêt, offre, réclamation, offre permanente ni paiement en file ne la retient ; le chiffre du protocole lui-même décide, et le formulaire l'affiche et refuse davantage. Un NFT que votre registre de dépôts ne nomme que par sa collection se retire en saisissant son identifiant sous cette collection. L'application ne retire que vers le portefeuille qui signe. La revue indique ce qui quitte quel coffre et où cela va. Sans le mode protégé, cela arrive aussitôt dans votre portefeuille. Avec lui, le protocole le met en file pour le délai de votre compte, avec l'approbation d'un signataire secondaire si votre compte l'exige ; vous pouvez annuler un retrait en file depuis la file des paiements de la page Réclamations, et il reste alors dans votre coffre. Quand la limite de retrait de la plateforme s'applique, le montant entier attend dans votre file de versements. Tant que le compte est verrouillé, rien ne peut être retiré. Rien ne quitte votre portefeuille et aucune approbation n'est demandée. Tant que le protocole est en pause, les retraits sont fermés jusqu'à l'ouverture de sa voie de secours ; voir Quand le protocole est en pause.

<a id="vault-safety"></a>

### Sécurité du compte

La carte Sécurité du compte de la page Coffre indique si votre compte fonctionne en mode protégé, son délai, si un signataire secondaire doit approuver chaque libération, si vos NFT de position sont protégés, combien de paiements attendent dans sa file et chaque changement encore en attente. Activer le mode protégé fait attendre un délai à chaque paiement de votre coffre vers votre portefeuille : un voleur qui prend votre portefeuille ne peut pas vider votre coffre avant que vous le remarquiez ; un paiement qui vous vient du coffre de quelqu'un d'autre arrive dans votre coffre, et rien de ce que vous devez aux autres n'est retardé. En mode simple, le délai est le plus court que le protocole permet, deux jours, et la protection des NFT de position reste désactivée ; le mode avancé vous laisse choisir jusqu'à cinq jours et protéger vos NFT de position. Verrouiller maintenant annule chaque paiement en file (les actifs restent dans votre coffre), bloque les nouvelles positions et abandonne chaque changement en attente ; rembourser et ajouter une garantie restent possibles, et un verrouillage fonctionne même pendant une pause. Déverrouiller est une demande qui ne prend effet qu'après le délai de votre compte ; une fois échue, Appliquer les changements échus l'applique, avec tout autre changement échu. Votre file de paiements s'affiche sous la carte. Si le protocole de ce réseau n'a pas de mode protégé, la carte dit qu'il est indisponible ; s'il ne peut pas être lu, la carte n'offre aucune commande et dit de ne pas supposer qu'il est désactivé. Chaque action sollicite votre portefeuille une fois, et la carte finale montre ce que le protocole a enregistré.

<a id="vault-escape"></a>

### Quand le protocole est en pause

Tant que le protocole est en pause, la page Coffre l'indique en haut : les retraits sont fermés, tandis que le remboursement total ou partiel et l'ajout de garantie restent ouverts. S'il s'agit d'une pause administrative, elle indique aussi quand sa voie de secours s'ouvre, telle que le protocole la publie, avec un compte à rebours. Une fois la voie ouverte, Retirer sur tout actif ayant une part libre renvoie ce qui vous appartient directement vers votre portefeuille ; la revue dit que cela passe par la voie de secours, et la voie ne rend jamais ce qu'un prêt, une offre ou une réclamation retient. Si une adresse de récupération est en vigueur sur votre compte, le retrait est versé aussitôt à cette adresse et non à votre portefeuille. Avec le mode protégé et sans adresse de récupération en vigueur, rien de nouveau ne peut être mis en file, et vous pourrez de nouveau retirer à la fin de la pause. Une pause automatique, ou un protocole pas encore lancé, n'ouvre aucune voie de secours, et la page indique qu'aucune n'est prévue.

<a id="protection-addresses"></a>

### Adresses enregistrées

La page Protection, accessible depuis la carte Sécurité du compte, conserve les adresses auxquelles vous confiez vos paiements, pour chaque réseau et chaque portefeuille. La liste n'existe que dans ce navigateur ; un autre navigateur ou appareil a la sienne. Pour enregistrer un portefeuille que vous contrôlez, donnez-lui un nom et collez son adresse : la page l'affiche en entier et vous demande de cocher que vous l'avez vérifiée. Elle crée alors un lien. Ouvrez-le dans l'application de portefeuille qui détient cette adresse, connectez ce portefeuille et signez ; la signature ne déplace rien et ne coûte rien. Collez dans la page le code affiché, et le portefeuille est enregistré comme vérifié. Une adresse de dépôt d'une plateforme d'échange ne peut pas signer : elle est donc enregistrée non vérifiée sous le nom de la plateforme, une fois que vous acceptez trois risques : une adresse erronée perd ce qui est envoyé, la plateforme peut ne pas créditer un dépôt venant de votre coffre, et elle peut attribuer l'adresse à quelqu'un d'autre plus tard. Partout où l'application reçoit une adresse pour des fonds ou un contrôle, elle refuse celle dont les trois premiers et trois derniers caractères correspondent à une adresse que vous utilisez déjà alors que le reste diffère : c'est ainsi que l'empoisonnement d'adresse piège ceux qui copient depuis leur historique.

<a id="protection-destinations"></a>

### Destinations de paiement

Avec le mode protégé activé, la page Protection affiche aussi vos destinations de paiement : en plus de votre propre portefeuille, au plus cinq adresses vers lesquelles un paiement protégé peut aller. Une destination se choisit uniquement parmi vos adresses enregistrées. Demander d'en ajouter une ne change rien d'abord : elle devient utilisable après le délai de votre compte, doit ensuite être activée dans un délai supplémentaire, sinon elle expire et peut être redemandée. Vous, ou un signataire secondaire, pouvez annuler une demande en attente, et un verrouillage annule toutes les demandes. Retirer une destination prend effet immédiatement et annule chaque paiement en file vers elle ; les actifs restent dans votre coffre. Chaque changement demande une fois votre portefeuille, son récapitulatif affiche l'adresse en entier, et la carte finale montre ce que le protocole a enregistré. Mode protégé désactivé, les paiements ne vont qu'à votre portefeuille et la page indique que les destinations ne s'appliquent pas.

<a id="protection-signers"></a>

### Signataires secondaires

Avec le mode protégé activé, la page Protection liste aussi vos signataires secondaires : d'autres portefeuilles que vous détenez, par exemple un portefeuille matériel, qui protègent le compte. Un signataire peut annuler toute modification en attente, verrouiller le compte, annuler un paiement en file ou le cosigner lorsque les cosignatures sont exigées, retirer une destination et, avec les autres signataires, approuver le remplacement de votre portefeuille principal. Il ne peut jamais sortir quoi que ce soit de votre coffre, ouvrir une position, ni ajouter une destination ou un signataire. Un signataire se choisit uniquement parmi vos portefeuilles enregistrés qui ont prouvé leur contrôle en signant. La demande ne change rien au départ : la page fournit un lien que le portefeuille sollicité ouvre pour accepter, avec sa propre clé. Une fois votre délai écoulé et l'acceptation faite, la demande doit être activée dans un délai supplémentaire, sinon elle expire et doit être annulée avant de redemander. Retirer un signataire attend aussi votre délai, et un autre signataire peut annuler ce retrait. Vous pouvez aussi exiger la cosignature d'un signataire sur chaque paiement : l'activation est immédiate, la désactivation attend votre délai, et retirer votre dernier signataire la désactive aussi. Vous pouvez avoir au plus cinq signataires.

<a id="my-offers"></a>

### Vos offres

Offres liste chaque offre que vous avez créée sur le réseau auquel vous êtes connecté, et chaque offre dont vous détenez le jeton de position, la plus récente d'abord. Chacune affiche l'état que rapporte le protocole : ouverte, exécutée, vendue, expirée ou annulée, et les filtres au-dessus de la liste comptent chaque état. Une demande d'emprunt apparaît comme vendue quand sa garantie a été vendue par son annonce sur la place de marché avant que quiconque l'accepte : aucun prêt n'a été ouvert, et le produit de la vente est allé dans le coffre de son créateur. Une offre ouverte garde dans votre coffre ce qu'elle prête ou engage jusqu'à ce qu'elle soit exécutée ou annulée ; une offre expirée l'y garde jusqu'à ce qu'elle soit nettoyée. Quand le protocole annule une offre que rien n'a exécutée, il efface ses conditions, donc la page n'affiche que son numéro et son état. Si un autre portefeuille détient le jeton de position d'une offre que vous avez créée, vous pouvez toujours l'annuler et le retour vous revient ; si vous détenez celui d'une offre créée par un autre portefeuille, seul celui-ci peut l'annuler avant son expiration. Sous vos offres se trouve le carnet d'offres, décrit ci-dessous.

<a id="offer-book"></a>

### Le carnet d'offres

Sous vos offres, le carnet d'offres liste toutes les offres ouvertes du réseau, la plus récente d'abord ; il n'est lu qu'une fois un portefeuille connecté. Des onglets séparent les prêts d'un jeton des locations de NFT, un filtre affiche les offres des prêteurs, les demandes des emprunteurs ou les deux, et une fois connecté vous pouvez masquer vos propres offres. Les offres plus anciennes se chargent avec « Afficher les offres plus anciennes » ; les filtres s'appliquent à ce qui a été lu, et la ligne de décompte indique combien. Le carnet vient de l'index du protocole, qui peut avoir quelques minutes de retard sur la chaîne ; il ne fait donc que vous signaler des offres : ouvrez-en une pour la voir telle que la chaîne la détient. Une offre dont l'échéance est passée est marquée expirée ; n'importe qui peut la nettoyer, et ce qu'elle bloquait revient à son créateur. Si l'index ne peut pas être lu, le carnet le dit au lieu d'afficher qu'il n'y a aucune offre.

<a id="offer-detail"></a>

### La page d'une offre

Chaque offre a sa propre page, lue sur la chaîne une fois un portefeuille connecté. Elle indique qui l'a publiée, le montant, ce qui est déjà pourvu, la garantie, la durée et quand l'offre expire. De là, vous pouvez prendre en entier une offre de prêt ouverte, avec la même revue et le même consentement que dans Emprunter et Prêter : emprunter sur l'offre d'un prêteur, ou financer la demande d'un emprunteur. Annuler et Nettoyer y fonctionnent comme sur vos offres. Les locations, les offres avec garantie NFT, les ventes d'un prêt en cours et les offres de clôture anticipée se prennent pour l'instant dans l'application actuelle, et la page y renvoie. Une offre n'est pas réservée pendant que vous l'examinez ; quelqu'un d'autre peut la prendre ou l'annuler avant vous. Sur une offre ouverte token contre token que vous avez publiée, une section explique pourquoi elle n'est pas encore appariée : les offres ouvertes les plus proches de l'autre côté de la paire, et la première chose que le protocole lui-même refuse pour la plus proche, comme le taux, la durée ou une option de remboursement. Elle peut aussi dire qu'une paire serait appariée maintenant et attend seulement que quelqu'un envoie l'appariement, ou que rien ne se trouve de l'autre côté. Elle ne promet jamais d'appariement. Un écart de taux comporte un bouton qui ouvre la modification de l'offre avec le taux qui le comble déjà saisi ; un écart de durée ou d'option de remboursement demande d'annuler l'offre et de la republier, car ceux-ci ne peuvent pas changer.

<a id="offer-cancel"></a>

### Annuler une offre

Annuler sur une offre ouverte que vous avez créée la retire du carnet et rend ce qu'elle bloque encore dans votre coffre : le montant non prêté ou le NFT d'une offre de prêt, la garantie inutilisée d'une demande, ou les frais prépayés et la marge d'une demande de location. Une offre que rien n'a exécutée ne peut pas être annulée pendant ses cinq premières minutes, pour qu'une annulation ne fasse jamais la course avec une acceptation ; la vérification indique quand elle le pourra et lève le blocage d'elle-même. La part déjà exécutée le reste. Une offre expirée a un bouton Nettoyer qui rend de la même façon ce qu'elle bloquait ; n'importe qui peut nettoyer une offre expirée, et le retour va toujours à son créateur. La vérification dit ce qui revient et où : sans mode protégé, cela arrive tout de suite dans votre portefeuille ; avec lui, cela attend le délai de votre compte dans la file des paiements, ou reste dans votre coffre tant que le compte est verrouillé. Quand l'application ne peut pas chiffrer le retour, par exemple pour une offre liée à un prêt en cours, la vérification le dit et la carte finale montre ce qui a bougé. Tant que le protocole est en pause, l'annulation est fermée. Rien ne quitte votre portefeuille et aucune approbation n'est demandée, donc votre portefeuille demande une seule fois.

<a id="offer-edit"></a>

### Modifier une offre

« Modifier cette offre », sur la page d'une offre de prêt ou d'une demande ouverte que vous avez publiée, change sa fourchette de taux, sa fourchette de montant ou sa garantie sans l'annuler. La durée et les options de remboursement restent telles que publiées ; pour les changer, annulez et republiez. Une demande de refinancement ne peut changer que son taux, et une vente ou une offre de clôture anticipée ne peut pas changer. Le formulaire part des chiffres de l'offre elle-même. La vérification montre chaque chiffre avant et après et ce qui bouge : augmenter ce que l'offre bloque fait passer la différence de votre portefeuille à votre coffre, après une autorisation d'exactement ce montant ; le baisser renvoie la différence à votre portefeuille, ou à votre file de paiements quand le mode protégé est actif. Un changement de taux ne déplace rien. Après une modification, l'offre ne peut pas être prise pendant une courte attente, pour que personne ne la prenne à des conditions qu'il n'a pas vues. Si quelqu'un prend toute l'offre avant, la modification est refusée et rien ne bouge. Tant que le protocole est en pause, les modifications sont fermées.

<a id="lend-auto"></a>

### Auto-lend : continuer à prêter une fois remboursé

Dans Prêter, après la paire, vous choisissez comment le prêt fonctionne : une fois, sous forme d'offre qu'un emprunteur peut prendre, ou continuer à prêter une fois remboursé, ce qui met en place Auto-lend. Auto-lend est une instruction permanente, pas une offre. Vous fixez le montant, le taux le plus bas que vous acceptez, combien vous prêtez par rapport à la valeur de la garantie, la durée la plus longue, une date de fin facultative, et si vous prêtez aussi aux emprunteurs qui ne paient des intérêts que pour la durée de l'emprunt. L'argent passe de votre portefeuille à votre propre coffre, mis de côté pour Auto-lend, et un service d'appariement le prête aux demandes d'emprunteurs qui respectent vos limites. Rien ne promet une exécution. La garantie de chaque prêt est calculée à partir de votre plafond, aux prix du moment où il est exécuté. L'argent remboursé est prêté à nouveau jusqu'à ce que vous l'arrêtiez ou que sa date de fin soit passée, et aucun nouveau prêt n'est conclu au-delà de cette date. De nouvelles conditions attendent un court moment avant le premier prêt. La revue montre chaque chiffre ; votre portefeuille approuve exactement le montant, puis une seule transaction enregistre les conditions et déplace l'argent ensemble. Une paire porte un seul Auto-lend, et les vôtres figurent dans Positions. Tant que le protocole est en pause ou que l'appariement ou Auto-lend est désactivé sur le réseau, le choix est fermé et en donne la raison. En mode Avancé, vous pouvez aussi fixer le maximum prêté à la fois et le plus petit prêt. Dans Positions, chaque carte Auto-lend vous permet d'ajouter de l'argent, de reprendre l'argent non prêté et de l'arrêter ; un arrêt peut reprendre l'argent non prêté dans la même étape. La reprise est fermée tant que le protocole est en pause, et avec le mode protégé activé elle attend la fin de votre délai. Depuis la même carte, vous pouvez changer les limites ou relancer un Auto-lend arrêté, en ajoutant de l'argent si vous le souhaitez. Le formulaire s'ouvre sur les limites enregistrées ; un changement relance la courte attente avant le prochain prêt, désactive le routage prioritaire s'il était activé et laisse les prêts déjà faits à leurs propres conditions. L'argent remboursé n'est prêté à nouveau que si vous autorisez le keeper du protocole à le faire pour vous, un réglage de la page Keepers ; sinon il vous revient sous forme de créance. La revue indique ce qui s'applique. L'argent prêté en VPFI n'est jamais reprêté : chaque remboursement vous revient sous forme de créance. Le plus petit prêt ne peut pas dépasser le montant mis de côté, et la revue refuse un plafond de ratio prêt/valeur supérieur à ce que le réseau accepte pour la paire aux prix du jour. Dans Positions, chaque prêt compte en entier contre votre maximum à la fois jusqu'à ce que son remboursement soit réclamé ou reprêté, même après un remboursement partiel. Même si vous l'autorisez, le keeper du protocole ne reprête un remboursement que s'il vaut au moins cent fois les frais de réseau de l'opération, et aucun tant qu'il ne peut pas évaluer ces frais ; un remboursement qu'il ignore attend dans vos créances. Si le réseau met Auto-lend en pause ou le désactive plus tard, Positions l'indique au-dessus de vos cartes : votre instruction reste, mais aucun nouveau prêt n'en est issu tant qu'il n'est pas réactivé. Au-dessus de vos cartes Auto-lend, Positions indique pour chaque actif prêté quelle part de votre argent est en prêts et combien attend dans votre coffre. Les montants dans des actifs différents ne sont pas additionnés, et l’argent derrière un Auto-lend arrêté ou terminé est indiqué à part, car il ne sera pas prêté tant que vous ne le reprenez pas ou ne relancez pas cet Auto-lend. Ces chiffres ne couvrent que les réglages Auto-lend listés : un Auto-lend arrêté sans argent en attente quitte la liste, mais ses prêts continuent, et chacun figure sur sa propre page de prêt. Un prêt que vous avez vendu compte encore ici jusqu'à ce que son remboursement soit réclamé, même si ni lui ni son remboursement ne vous appartiennent plus.

<a id="offers-price-guard"></a>

### Garde de variation de prix

Une offre d'un jeton contre une garantie en jeton peut porter une garde de variation de prix. Pendant que votre offre attend dans le carnet, les prix bougent, et quelqu'un pourrait la prendre au moment où le marché a évolué en sa faveur. Sur la page de l'offre, vous pouvez fixer une limite entre 0,5 % et 50 % : l'offre refuse alors d'être prise tant que le rapport garantie/principal a bougé de plus que cette limite depuis la mise en place de la garde, ou tant que le marché de la paire n'est pas calme. Toute personne qui consulte l'offre voit la garde et si elle permet une prise maintenant. Posée sur une offre déjà publiée, elle ne protège qu'à partir du moment où elle est enregistrée. Elle ne déplace jamais rien, et vous pouvez la modifier ou la retirer tant que l'offre est ouverte. En mode Avancé, vous pouvez aussi ajouter la garde en publiant une offre, pour qu'elle soit protégée dès son arrivée dans le carnet.

<a id="risk-access"></a>

### Risk Access : votre niveau de risque

Chaque compte commence au niveau de risque le plus bas, actifs blue-chip uniquement, et vous seul pouvez le relever. Une paire exige le niveau de son jeton le plus risqué : les jetons blue-chip n'exigent rien, les autres jetons liquides exigent « Actifs liquides », et un jeton illiquide exige « Tout actif, y compris illiquide » ainsi que votre accord pour cette paire précise. Quand accepter une offre ou publier une demande exige une telle étape, la vérification l'indique sur place et la propose en une seule confirmation de portefeuille avec son propre reçu : ce qui change, quelles paires elle couvre, quand elle prend effet et qu'aucun fonds ne bouge. Relever votre niveau, ou donner votre accord pour une paire, peut attendre un délai fixé par le protocole ; pour un niveau relevé, l'application affiche l'heure de prise d'effet, lue sur la chaîne ; pour un accord, elle indique que le protocole ne publie pas encore cette heure ; et elle ne propose jamais deux fois la même étape, car une seconde relancerait l'attente. Abaisser votre niveau prend toujours effet immédiatement. Quand le protocole publie de nouvelles conditions de risque, votre niveau et vos accords cessent de compter jusqu'à ce que vous les confirmiez à nouveau. Si vous avez activé le mode strict, chaque paire liquide exige aussi votre reconnaissance. Un blocage dû au niveau de risque du prêteur est présenté comme le sien : rien dans votre compte ne le changerait.

<a id="wallet-keys"></a>

### Votre portefeuille et ses clés

Vaipakam ne crée ni ne détient de portefeuilles. Il vous faut un portefeuille en autoconservation : une application ou un appareil qui détient les clés de votre propre compte. Personne ici ne peut voir ces clés, déplacer vos fonds ni rétablir votre accès ; si vous perdez les clés, vous perdez l'accès aux fonds. L'application le dit dans le sélecteur de portefeuille et sur l'accueil avant la connexion, et son pied de page renvoie à une courte page sur la façon de garder vos clés en sécurité. Cette page ne cite aucune marque de portefeuille.

À sa création, un portefeuille affiche une phrase de récupération, une liste de mots. Écrivez-la sur papier et gardez-la pour vous. Ne la saisissez jamais sur un site web, ne la stockez jamais en ligne et ne la partagez jamais : personne chez Vaipakam ne vous la demandera. Vérifiez l'adresse du site et lisez ce qu'affiche votre portefeuille avant d'approuver quoi que ce soit. Pour des montants importants, un portefeuille dont les clés restent sur un appareil matériel distinct est plus sûr, et il est prudent d'essayer d'abord avec un petit montant.

Sur un ordinateur, connectez-vous par l'extension de navigateur de votre portefeuille, ou scannez le code du sélecteur avec le portefeuille de votre téléphone. Sur un téléphone, ouvrez l'application dans le navigateur intégré de votre portefeuille, ou choisissez « Other » dans le sélecteur. Sans portefeuille, vous pouvez quand même lire les risques clés et les analyses.

<a id="terms-gate"></a>

### La demande d'acceptation des Conditions

Lorsqu'une version des Conditions d'utilisation est en vigueur, l'app vous demande de l'accepter avant une action qui crée quelque chose de nouveau, comme activer la remise sur les frais, et nomme l'action qui l'a demandé. Elle affiche la version, une empreinte de son texte et un lien vers cette version précise, dont le texte ne change jamais. Accepter tient en une confirmation dans le wallet et ne déplace aucun fonds. Si l'app ne peut pas lire si vous avez accepté, elle le dit et vous laisse réessayer au lieu d'y voir un refus. Rembourser, réclamer, retirer vos propres actifs, annuler vos propres offres et désactiver un consentement ne sont jamais bloqués.

L’invite affiche aussi une courte liste des risques principaux au-dessus de l’étape d’acceptation, pour que vous lisiez ce qui peut mal tourner avant d’accepter. Chaque récapitulatif qui ouvre un prêt ou une location ajoute une ligne, « Si les choses tournent mal », qui dit ce qui arrive à votre côté de ce prêt, avec un lien vers la page des risques principaux. Cette page est aussi dans le pied de page et ne demande aucun portefeuille.

<a id="settings"></a>

### Paramètres

Les paramètres se trouvent en bas du menu. Le mode, le thème et la langue ne demandent aucun portefeuille et restent dans ce navigateur. Le thème suit votre appareil jusqu'à ce que vous en choisissiez un, et une langue pas encore traduite s'affiche en anglais jusqu'à sa traduction. Avec un portefeuille connecté, les paramètres indiquent quelle version des Conditions d'utilisation vous avez acceptée sur ce réseau, ou qu'une version est en vigueur sans être encore acceptée ; elle vous est demandée lors de la première action qui en a besoin, jamais là. Le réglage de la remise sur les frais est le même que sur l'accueil. Les paramètres indiquent aussi ce que ce navigateur conserve pour l'app, que rien de secret n'est conservé et que l'app n'envoie ni rapports d'erreur ni diagnostics. Les paramètres permettent aussi de télécharger dans un fichier les enregistrements de l'app dans ce navigateur, ou d'effacer tout ce que ce site conserve ici. Avant l'effacement, ils indiquent combien d'éléments seront supprimés ; l'effacement déconnecte votre portefeuille, remet le mode, le thème et la langue par défaut, puis montre ce qui a été supprimé. Vos positions sur la chaîne, vos réglages d'alertes auprès du service d'alertes, le site vitrine et votre app de portefeuille ne sont pas touchés.

Les paramètres indiquent aussi en toutes lettres votre niveau de risque sur ce réseau, si ce réseau l'applique et si le mode strict est activé. Si de nouvelles conditions de risque ont suspendu votre niveau, vous pouvez le confirmer à nouveau là, en une étape de portefeuille. Pour relever ou abaisser votre niveau, ou activer ou désactiver le mode strict, passez en mode Avancé : chaque changement est une confirmation de portefeuille avec son propre reçu, et ne déplace aucun fonds. Abaisser prend effet immédiatement et ferme les paires au-dessus du nouveau niveau aux nouvelles offres et demandes, y compris les vôtres encore ouvertes ; vos prêts en cours ne sont pas touchés. Relever peut attendre le délai du protocole, et l'application indique quand il compte.

Les paramètres listent aussi les autorisations permanentes que votre portefeuille donne au protocole sur ce réseau : quelle quantité d'un jeton il peut déplacer sans vous redemander, ou une autorisation sur une collection de NFT ou un seul NFT. Chacune peut être retirée en une confirmation de portefeuille, qui ne déplace aucun fonds. La liste vérifie les actifs suggérés et chaque actif que vos dépôts, prêts et offres ici mentionnent, et vous pouvez ajouter un autre jeton à vérifier ; une autorisation pour tout autre jeton n'y est pas trouvée, votre portefeuille peut donc montrer le reste. Si une autre autorisation couvre aussi le même actif, comme celle de toute la collection pour un NFT, l'examen indique qu'elle reste en place après le retrait.

Les paramètres indiquent aussi si des keepers peuvent agir pour votre portefeuille sur ce réseau, et quels keepers vous avez approuvés. Tout est désactivé au départ. Un keeper n'agit que tant que l'accès des keepers est activé et qu'il détient l'action ; une étape sur un prêt exige en plus que ce prêt ou cette offre nomme le keeper. Un keeper ne reçoit jamais vos fonds et ne peut rien réclamer, retirer ni transférer. Vous pouvez désactiver l'accès ou retirer un keeper en une confirmation dans le portefeuille, dans les deux modes ; pour activer l'accès, approuver un keeper ou changer ce qu'il peut faire, passez en mode Avancé.

Vous pouvez aussi installer l'app sur votre téléphone ou votre ordinateur : elle s'ouvre alors depuis l'écran d'accueil ou la liste des apps, avec des raccourcis vers Offres, Positions, Coffre et Alertes. Utilisez l'option Installer l'app ou Ajouter à l'écran d'accueil de votre navigateur (sur iPhone ou iPad : Safari, puis Partager, puis Sur l'écran d'accueil) ou, en mode Avancé, Installer l'app dans les paramètres lorsque votre navigateur le propose. L'app garde des copies de ses propres fichiers de code pour s'ouvrir plus vite ; vos positions et chaque montant sont toujours lus sur le réseau.

<a id="rent-review"></a>

### Louer : louer un NFT

Louer, dans le menu, liste les NFT que leurs propriétaires proposent à la location sur votre réseau ; si rien n'est proposé sur un réseau de test, la page vous renvoie au faucet pour un NFT et des jetons de test. Une location vous donne le droit d'utiliser un NFT pendant un nombre de jours fixé, jamais le NFT lui-même : il reste dans le coffre du propriétaire, qui vous inscrit comme son utilisateur jusqu'à la fin de la location. Ouvrez une offre et choisissez « Louer ce NFT ». L'examen montre ce qui passe de votre portefeuille à votre propre coffre : le tarif journalier pour toute la durée plus une marge, une petite part du loyer que l'offre a fixée à sa publication. Il montre aussi la règle de loyer (au prorata, c'est-à-dire les jours utilisés, un jour entamé comptant comme entier, ou durée complète), ce qui revient si vous clôturez à temps, le délai de grâce et les frais de retard pris sur la marge. Une location n'a ni garantie ni facteur de santé. Si votre portefeuille détient moins que le loyer plus la marge, l'examen le dit avant toute étape de portefeuille. Votre portefeuille vous demande ensuite de signer les conditions, ce qui ne coûte rien, d'approuver exactement ce montant si besoin et de lancer la location, que l'application essaie d'abord à blanc. Ensuite l'application vérifie sur la chaîne la location lancée, le paiement dans votre coffre et que vous êtes désormais l'utilisateur du NFT.

<a id="rent-risks"></a>

### Louer : risques

Vous ne possédez jamais un NFT loué, et votre droit de l'utiliser prend fin avec la location. Le loyer et la marge restent dans votre coffre pour la location et ne peuvent pas être retirés tant qu'elle est ouverte. Une fois tous les jours convenus réglés, ce que n'importe qui peut faire, la location se clôture d'elle-même et vous pouvez réclamer votre marge. D'ici là, clôturez-la vous-même depuis sa page de position. Clôturer pendant le délai de grâce coûte des frais de retard, pris sur la marge ; après ce délai la location fait défaut, le loyer restant dans votre coffre va au propriétaire et la marge au protocole, et rien ne vous revient. Avec un loyer sur la durée complète, toute la durée est due même si vous clôturez plus tôt.

<a id="rent-list"></a>

### Louer : proposer votre NFT à la location

Dans Louer, « Proposer un NFT à la location » ouvre un court formulaire : la collection (une collection de test sur un réseau de test, ou une adresse collée), le numéro du jeton et, pour une collection multi-jetons, la quantité ; le jeton dans lequel les locataires paient ; le tarif journalier, un seul chiffre ; la durée en jours ; la règle de loyer, au prorata ou durée complète ; et combien de temps l'offre reste ouverte. Il n'y a aucun champ de garantie ni de taux : une location n'a ni l'un ni l'autre. L'examen montre que le NFT passe de votre portefeuille à votre propre coffre, ce qu'un locataire paie d'avance, la part de marge que cette offre fixe au réglage du jour, ce que vous recevez (le loyer dû, moins la part du protocole, fixée quand un locataire prend l'offre), le délai de grâce et ce que fait un défaut. Si votre portefeuille ne détient pas le NFT, l'examen le dit avant toute étape de portefeuille. Votre portefeuille vous demande ensuite d'autoriser le protocole à déplacer ce seul jeton (pour une collection multi-jetons, toute la collection pour cette offre seulement, retirée ensuite en une étape de plus) et de publier l'offre, que l'application essaie d'abord à blanc. Ensuite l'application vérifie sur la chaîne que l'offre a été enregistrée et que le NFT est arrivé dans votre coffre, et renvoie vers la page de l'offre.

<a id="rent-list-risks"></a>

### Louer : risques de la mise en location

Le NFT reste dans votre coffre tant que l'offre est ouverte et tant qu'il est loué, et vous ne pouvez pas le retirer avant la fin de l'offre ou de la location. Tant que personne ne l'a loué, vous pouvez annuler l'offre depuis sa page après ses cinq premières minutes. Une fois loué, le locataire détient le droit d'utiliser le NFT jusqu'à la fin de la location, et vous ne pouvez pas le reprendre plus tôt. Le loyer arrive dans votre coffre, moins la part du protocole, à mesure que chaque jour écoulé est réglé ; n'importe qui peut le régler. Une fois tous les jours convenus réglés, la location se clôture d'elle-même et le locataire peut réclamer la marge. Avant cela, le locataire peut la clôturer, ou après le délai de grâce n'importe qui peut la clôturer comme défaut. Si le locataire la clôture, vous pouvez réclamer le loyer pas encore réglé et d'éventuels frais de retard, moins la part du protocole, et le reste de la marge revient au locataire. En cas de défaut, vous pouvez réclamer le loyer restant, moins cette part, et la marge va au protocole. Une pause arrête le règlement quotidien et repousse les dates des frais de retard et du défaut, mais n'allonge jamais l'usage du locataire. Une offre expirée garde le NFT dans votre coffre jusqu'à sa clôture.

<a id="rent-request"></a>

### Louer : demander à louer un NFT

Dans Louer, Publier une demande de location ouvre le même court formulaire qu'une offre, rédigé pour vous en tant que locataire : la collection et le numéro du jeton (et, pour une collection multi-jetons, la quantité), le jeton dans lequel vous payez, le tarif journalier en un seul chiffre, la durée en jours, la règle de location et la durée pendant laquelle la demande reste ouverte. La vérification montre que le loyer de toute la durée et une marge passent dès maintenant de votre portefeuille à votre propre coffre, la part de marge que cette demande fixe au réglage du jour, que la durée court à partir du moment où un propriétaire accepte la demande, et qu'un propriétaire qui l'accepte démarre la location aussitôt, sans autre étape de votre part. Si votre portefeuille détient trop peu, ou détient déjà ce NFT, la vérification le dit avant toute étape dans le portefeuille ; un jeton qui n'existe pas encore est signalé. Votre portefeuille approuve ensuite exactement le loyer et la marge et publie la demande, que l'application essaie d'abord en simulation. Ensuite, l'application vérifie sur la chaîne que la demande a été enregistrée et que le loyer et la marge sont arrivés dans votre coffre, et renvoie vers la page de la demande.

<a id="rent-request-risks"></a>

### Louer : risques d'une demande de location

Le loyer et la marge restent dans votre coffre tant que la demande est ouverte, et vous ne pouvez pas les retirer avant de l'annuler ou qu'elle prenne fin. Tant qu'aucun propriétaire ne l'a acceptée, vous pouvez annuler la demande depuis sa page après ses cinq premières minutes, et ils reviennent dans votre portefeuille. Un propriétaire qui l'accepte démarre la location aussitôt à exactement ces conditions : vous détenez le droit d'utiliser le NFT, jamais le NFT lui-même. Une fois tous les jours convenus réglés, ce que n'importe qui peut faire, la location se clôt d'elle-même et vous pouvez réclamer votre marge ; d'ici là, clôturez-la depuis sa page de position. Clôturer en retard coûte des frais de retard pris sur la marge, et en cas de défaut le loyer va au propriétaire et la marge au protocole. Une demande expirée laisse le loyer et la marge dans votre coffre jusqu'à ce qu'elle soit fermée. La part de marge est le réglage du protocole au moment où la demande est enregistrée : s'il change après votre vérification, une part plus élevée est refusée si votre portefeuille a approuvé exactement ce montant, et prélevée si une approbation antérieure la couvre ; le résultat indique ce qui a bougé.

<a id="rent-take"></a>

### Louer : accepter la demande d'un locataire

La demande d'un locataire propose de louer un NFT à des conditions fixées, et le locataire a déjà placé le loyer et une marge dans son propre coffre. Sa page l'indique et propose « Mettre votre NFT en location ». L'examen montre que le NFT passe de votre portefeuille à votre propre coffre, qui est le locataire et qu'il obtient dès maintenant, pour la durée, le droit de l'utiliser, jamais le NFT lui-même. Il montre aussi le tarif journalier, la durée et la règle de loyer que fixe la demande, le loyer et la marge déjà dans le coffre du locataire, ce que vous recevez (le loyer, moins la part du protocole, fixée au début de la location, dans votre coffre à mesure que chaque jour écoulé est réglé, le reste à la clôture), le délai de grâce et ce que fait un défaut. Si votre portefeuille ne détient pas ce NFT, ou trop peu d'unités, l'examen le dit avant toute étape de portefeuille, et relit de lui-même dès qu'il le détient. Votre portefeuille vous demande ensuite de signer les conditions, ce qui ne coûte rien, d'autoriser le protocole à déplacer ce seul jeton (pour une collection multi-jetons, toute la collection pour cette location seulement, reprise ensuite en une étape de plus) et de lancer la location, que l'application essaie d'abord à blanc. Ensuite l'application vérifie sur la chaîne la location lancée, que le NFT a atteint votre coffre et que votre coffre inscrit le locataire comme son utilisateur, et renvoie vers la location.

<a id="rent-take-risks"></a>

### Louer : risques de l'acceptation d'une demande

Le NFT reste dans votre coffre pendant toute la location, et vous ne pouvez pas le retirer tant qu'elle est ouverte. Le locataire détient le droit de l'utiliser jusqu'à la fin de la location, et vous ne pouvez pas le lui reprendre plus tôt. Les conditions sont celles de la demande : vous ne pouvez changer ni le tarif journalier, ni la durée, ni la règle de loyer, ni la marge. Le loyer arrive dans votre coffre, moins la part du protocole, à mesure que chaque jour écoulé est réglé ; n'importe qui peut le régler. Une fois tous les jours convenus réglés, la location se clôture d'elle-même et le locataire peut réclamer la marge. Avant cela, le locataire peut la clôturer, ou après le délai de grâce n'importe qui peut la clôturer comme défaut. Si le locataire la clôture, vous pouvez réclamer le loyer pas encore réglé et d'éventuels frais de retard, moins la part du protocole, et le reste de la marge revient au locataire. En cas de défaut, vous pouvez réclamer le loyer restant, moins cette part, et la marge va au protocole. Une pause arrête le règlement quotidien et repousse les dates des frais de retard et du défaut, mais n'allonge jamais l'usage du locataire. Une demande qui n'a enregistré aucune marge propre prend le réglage du jour au début de la location.

<a id="rent-close"></a>

### Louer : clôturer une location

La page d'une location en cours vous propose, en tant que locataire, Clôturer la location. La clôture paie le loyer dû et d'éventuels frais de retard sur le loyer et la marge que vous avez prépayés dans votre propre coffre : rien n'est pris dans votre portefeuille et il n'y a pas d'autorisation. La revue montre le loyer dû si la clôture a lieu maintenant et à un moment un peu plus tard, compté selon la règle du loyer (au prorata : les jours utilisés depuis le début, un jour entamé compté en entier, moins les jours déjà réglés ; durée complète : chaque jour convenu pas encore réglé), les jours déjà réglés, d'éventuels frais de retard, ce qui vous revient sous forme de réclamation et ce que reçoit le propriétaire : le loyer et les frais de retard, moins la part du protocole. Si le prépaiement ne couvre pas la clôture, la revue le dit avant l'ouverture de votre portefeuille. Votre portefeuille vous demande ensuite une seule fois de clôturer la location, que l'application essaie d'abord en simulation. Ensuite l'application vérifie sur la chaîne que la location est clôturée, la réclamation enregistrée pour vous et la fin de votre usage. Ce qui vous revient s'encaisse sur la page Claims.

<a id="rent-close-risks"></a>

### Louer : risques de la clôture

La clôture met fin tout de suite à votre droit d'utiliser le NFT, même s'il reste des jours convenus, et ne peut pas être annulée. Le loyer est compté quand la clôture est confirmée : un jour qui commence avant est payé en entier ; avec une durée complète, chaque jour convenu pas encore réglé est payé, aussi tôt que vous clôturiez. Après la fin de la durée, des frais de retard sont pris sur votre marge : 1 % du loyer total plus 0,5 % par jour de retard, au plus 5 % et jamais plus que la marge. Après le délai de grâce, le protocole refuse la clôture ; la location finit alors quand ses jours restants sont réglés un à un, ce que n'importe qui peut faire, ou par un défaut, selon ce qui arrive en premier. Le moment ultérieur que montre la revue n'est ni une échéance ni un plafond : une clôture confirmée plus tard est comptée à ce moment-là, donc plus de loyer ou des frais de retard plus élevés peuvent être pris et moins vous revient. Ce qui vous revient reste dans votre propre coffre sous forme de réclamation jusqu'à ce que vous l'encaissiez.

<a id="rewards-programme"></a>

### Récompenses : le programme fonctionne-t-il ici ?

En haut de la page Récompenses, une phrase indique si le programme de récompenses fonctionne sur votre réseau : il fonctionne et détient du VPFI pour payer les récompenses ; il fonctionne, mais ne détient rien pour les payer en ce moment ; il n'a pas de date de début ; il démarre à un moment indiqué ; ou le réseau a quitté le réseau de récompenses, si bien que rien de nouveau n'y devient réclamable. Si aucun rôle de récompenses n'est défini sur le réseau, elle indique qu'aucun jour de récompenses ne peut encore y être finalisé ni réclamé. Une réclamation ne paie qu'à partir du VPFI déjà détenu pour les récompenses sur ce réseau. Sur un réseau financé depuis le réseau d'origine de VPFI, le VPFI envoyé pour un jour donné peut aussi payer les récompenses de ce jour ; la phrase ne le compte pas, si bien qu'elle n'y dit jamais que rien ne peut payer. Si une donnée derrière la phrase ne peut pas être lue, la page le dit et n'affiche jamais le programme comme en marche. Quand le protocole est en pause, la page le dit : les réclamations de récompenses et les retraits s'arrêtent, tandis que le remboursement total ou partiel et l'ajout de garantie restent ouverts. Les récompenses sont une remise sur votre propre usage du protocole, jamais un rendement pour la détention de VPFI.

<a id="rewards-vpfi"></a>

### Récompenses : le VPFI dans votre coffre

Récompenses, dans le menu, affiche vos récompenses sur ce réseau, votre VPFI et votre accord pour la remise sur les frais. Vos récompenses sont les remises d'usage qu'affiche Home, réclamées de la même façon. En dessous, la page affiche votre VPFI : dans votre wallet, compté dans votre propre coffre, libre de retrait maintenant, et retenu pour des prêts, des offres, des réclamations ou des versements. Le VPFI compté fixe votre niveau de remise, et ce niveau réduit vos frais seulement tant que votre accord est activé. Le VPFI envoyé directement à votre coffre, sans dépôt, n'est pas compté et n'élève jamais votre niveau ; la page l'affiche et vous renvoie à la page Vault pour l'adopter. « Déposer du VPFI » fait passer du VPFI de votre wallet à votre propre coffre, que seul votre wallet contrôle, après que vous avez accepté les Conditions si ce n'est pas déjà fait ; le premier dépôt crée le coffre. « Retirer du VPFI » renvoie le VPFI libre vers votre wallet. Chaque examen indique ce que l'opération fait à votre niveau et si votre accord est activé, puis l'app vérifie le résultat sur la chaîne. Sur un réseau où le VPFI n'est pas configuré, la page l'indique et ne propose ni l'un ni l'autre. Seul le VPFI dans votre coffre sur le réseau d'origine du VPFI fixe votre niveau ; les autres réseaux appliquent une copie du niveau calculé là-bas, donc sur eux la page et chaque examen indiquent que déplacer du VPFI ne change aucun niveau.

<a id="rewards-vpfi-risks"></a>

### Récompenses : risques du déplacement de VPFI

Votre niveau n'est pas votre solde du jour. Il est nul tant que votre détention actuelle n'a pas duré un nombre minimal de jours. Il suit ensuite une moyenne de vos soldes quotidiens qui pondère davantage les jours récents. Par ailleurs, il ne dépasse jamais le niveau le plus bas que vous avez eu un jour de votre détention actuelle, avec un regard en arrière de 30 jours au plus. Un dépôt n'élève donc votre niveau qu'avec le temps, et un bref complément ne le relève pas. Retirer une partie de votre VPFI compté peut abaisser votre niveau, et tout retirer fait repartir votre durée de détention de votre prochain dépôt. Le VPFI retenu pour un prêt, une offre, une réclamation ou un versement ne peut être retiré qu'une fois libéré, et le retrait d'un compte protégé attend d'abord son délai. Le retrait d'un compte protégé ne modifie votre VPFI compté et votre niveau qu'au moment où il est libéré, et un retrait annulé ne modifie ni l'un ni l'autre. Le VPFI dans votre coffre n'est pas une garantie et ne couvre aucun prêt. Le protocole ne vend pas de VPFI, n'en donne aucun prix et ne paie rien pour le détenir.

<a id="rewards-tier"></a>

### Récompenses : votre niveau de remise sur les frais

Sous votre VPFI, la page affiche le niveau de remise que le protocole applique maintenant à vos frais, lu directement dans le protocole, et ce qu'il en retire. Tant que votre accord pour la remise sur les frais est désactivé, aucun niveau ne s'applique. Une nouvelle détention ne compte pleinement qu'avec le temps, aussi la page indique quand les règles de détention maintiennent votre niveau sous celui que donnerait votre seul VPFI compté. Sur le réseau d'origine du VPFI, un tableau présente chaque niveau : le VPFI compté qu'il requiert, sa remise, ainsi que les frais d'initiation de prêt et les frais sur les intérêts perçus avec cette remise, calculés à partir des réglages actuels du réseau. Chaque niveau commence à son seuil, sauf le plus haut, qui commence juste au-dessus. Aucune remise ne dépasse jamais la moitié d'un frais. Sur les autres réseaux, la page affiche le niveau envoyé depuis le réseau d'origine, et le tableau n'est pas affiché. La page nomme la règle de détention qui retient votre niveau et, l'accord désactivé, indique quel niveau s'appliquerait s'il était activé.

<a id="rewards-tier-elsewhere"></a>

### Récompenses : votre niveau sur les autres réseaux

Votre niveau de remise sur les frais est établi sur le réseau d'origine de VPFI, et chaque autre réseau que sert le protocole en garde une copie envoyée depuis celui-ci. Sur le réseau d'origine, la page Récompenses affiche le niveau enregistré pour l'envoi et, pour chaque autre réseau, ce que ce réseau lui a envoyé en dernier et si quelque chose lui est encore dû. Le protocole envoie un niveau inférieur à ses propres frais, pour qu'une remise ne survive jamais à votre VPFI. Un niveau supérieur, une première remise ou un niveau sous une nouvelle table de niveaux ne part que si quelqu'un paie ses frais de message ; d'ici là, l'autre réseau garde ce qu'il a reçu en dernier, et une copie sous une table de niveaux plus ancienne y compte comme aucune remise. Quand votre niveau a augmenté depuis son dernier enregistrement, la page le dit et propose Mettre à jour votre enregistrement, qui ne coûte que le gaz du réseau. Envoyer aux autres réseaux paie alors les frais de chaque réseau à qui votre niveau est encore dû, affichés avant la signature, plus une petite marge ; ce que les messages n'utilisent pas revient dans la même transaction. Hors du réseau d'origine, la page indique qu'un niveau supérieur est envoyé depuis celui-ci. Advanced affiche aussi le numéro de chaque enregistrement, sa version de table de niveaux et sa date d'expiration. Qu'une copie soit arrivée et s'applique sur un autre réseau se lit sur ce réseau, pas ici. Chaque autre réseau cesse aussi de compter une copie dès qu'elle dépasse son propre âge maximal (60 jours sauf si ce réseau en a fixé un autre), ce qui peut y mettre fin avant la fin portée par le message.

<a id="rewards-vpfi-sign"></a>

### Récompenses : signer au lieu d'approuver

Si votre portefeuille a déjà approuvé Permit2 pour le VPFI, un contrat partagé que de nombreuses applications utilisent pour déplacer des jetons par signature, l'examen du dépôt de VPFI propose « Signer au lieu d'approuver ». Vous signez alors un transfert unique d'exactement le montant, valable 30 minutes, puis vous envoyez le dépôt : deux étapes dans le portefeuille et aucune approbation au protocole. La signature ne peut servir qu'une fois, seulement dans une transaction que votre propre portefeuille envoie, et seulement vers votre propre coffre ; inutilisée, elle expire. L'application ne vous demande jamais d'approuver Permit2 lui-même, car cette approbation est illimitée et partagée avec d'autres applications. Sans elle, l'examen garde l'approbation habituelle d'exactement le montant. Sur un réseau sans Permit2, ce choix n'est pas proposé.

<a id="desk-markets"></a>

### Rate desk : marchés et échelles de taux

Le Rate desk, sous Avancé dans le menu, présente les offres ouvertes de prêt de jetons sur ce réseau, regroupées en marchés : un jeton prêté contre un jeton en garantie, pour une durée. Chaque marché indique combien d'offres de prêteurs et de demandes d'emprunteurs il contient, et le meilleur taux de chaque côté. En choisissant un marché, vous voyez son échelle de taux : les offres des prêteurs du taux le plus bas vers le haut, les demandes des emprunteurs du taux le plus haut vers le bas. Chaque taux indique combien d'offres s'y trouvent et leurs montants ouverts additionnés. Ce total est une profondeur, pas un montant que vous pouvez prendre d'un coup : chaque offre reste acceptée séparément, avec sa propre garantie et ses propres conditions. Le taux médian se situe à mi-chemin entre les deux meilleurs taux ; l'application le calcule, le protocole ne le publie pas. Le desk lit l'index du protocole, qui peut avoir quelques minutes de retard sur la chaîne, et la page propre d'une offre la vérifie sur la chaîne avant que vous l'acceptiez. Les ordres signés sont comptés dans les marchés et listés sous l'échelle, à part. En mode Basique, une carte en haut explique ce qu'est la page et renvoie vers Borrow et Lend, qui font la même chose étape par étape.

<a id="desk-signed-book"></a>

### Rate desk : ordres signés d'un marché

Sous l'échelle d'un marché, le Rate desk liste les ordres signés de tous les émetteurs sur ce marché, tels que le carnet d'offres les liste : ceux des prêteurs du taux le plus bas vers le haut, ceux des emprunteurs du taux le plus haut vers le bas. Chacun montre ses conditions, qui l'a signé (ou que c'est vous), quand il expire et où en est la chaîne : ouvert, rempli en partie avec ce qui reste, rempli en entier ou annulé, arrêté parce que son nonce a été annulé, ou expiré. Un ordre signé ne met rien de côté, donc chaque ordre encore remplissable indique aussi si le vault de son émetteur détient libre maintenant ce qu'un remplissage prélèverait, ou combien il manque. Les ordres d'un même émetteur partagent ce vault et chacun est comparé seul à lui : un remplissage peut donc utiliser des fonds dont un autre ordre a besoin. Un ordre ouvert signé par quelqu'un d'autre porte un bouton « Review a fill ». Il ouvre le même examen que l'acceptation d'une offre, avec des chiffres que le protocole calcule pour ce remplissage : qui l'a signé, et ce que le remplissage prélève dans le vault de l'émetteur face à ce que ce vault détient de libre maintenant. Un remplissage prend l'ordre entier en une seule transaction : si quelqu'un le remplit avant vous ou si son émetteur l'annule, votre remplissage échoue et aucun prêt ne s'ouvre. Si le vault de l'émetteur détient trop peu, l'examen le dit et rien ne peut être envoyé. L'examen montre aussi le contrôle d'accès au risque du protocole pour ce remplissage. Si le propre réglage de risque de l'émetteur ne couvre plus la paire, il le dit et rien ne peut être envoyé, car aucune étape de votre part ne le lève. Si le vôtre ne la couvre pas, l'examen propose l'étape qui le lève avant que vous ne signiez quoi que ce soit. Lorsque ce contrôle ne peut pas être lu, il est fait lors de la simulation après votre signature ; s'il refuse alors, rien n'est envoyé et l'étape qui le lève est proposée quand le refus vous concerne. Un ordre déjà rempli en partie ne peut pas être rempli ici, ni le vôtre. Quand la chaîne remplace quelques blocs récents, le carnet d'offres revérifie les ordres qu'il détient et en laisse certains hors de cette liste jusqu'à la fin ; la page dit alors combien sont retenus.

<a id="desk-match"></a>

### Rate desk : apparier un chevauchement

Quand la meilleure offre d'un prêteur sur un marché ne demande pas plus que ce que paie la meilleure demande d'un emprunteur, les deux côtés se chevauchent. Un appariement demande aussi un taux accepté des deux côtés, car chaque offre indique une fourchette de taux ; si aucune fourchette d'un prêteur ne rejoint celle d'un emprunteur, la bande dit que rien ne peut être apparié. Sous l'échelle, une bande d'appariement montre alors une paire que le protocole confirme pouvoir apparier maintenant : l'offre du prêteur et la demande de l'emprunteur, le montant, le milieu des taux que les deux acceptent, la garantie que l'emprunteur bloque et le maximum que peut atteindre votre part. Tout le monde peut envoyer l'appariement. Il ouvre le prêt entre les deux qui ont publié les offres ; vous ne prenez aucun côté et n'y engagez aucun de vos fonds. Vous payez le gaz, et une petite part des frais d'initiation que paie l'emprunteur vous revient, seulement si l'appariement aboutit. La part affichée est un maximum, car une remise de frais ou une réduction sur invitation de l'emprunteur, fixées seulement à l'appariement, la réduisent. Quelqu'un d'autre peut apparier ou prendre l'une des offres avant vous : si cela épuise une offre, votre appariement échoue et ne déplace rien ; s'il en reste une partie, votre appariement peut ouvrir un prêt plus petit et payer une part plus petite. L'appariement est un réglage du protocole que chaque réseau peut désactiver ; tant qu'il est désactivé, la bande le dit. Ensuite, l'application vérifie sur la chaîne que le prêt s'est ouvert et combien vous est parvenu. Les paires qui comprennent une offre que vous avez publiée sont écartées, car apparier votre propre offre mettrait vos propres fonds dans le prêt.

<a id="offer-terms-wait"></a>

### Quand une offre vient d'être publiée ou modifiée

Une offre ou une demande ne peut être prise qu'une fois que ses conditions sont en place depuis quelques secondes après sa publication ou sa dernière modification. Si vous l'ouvrez plus tôt, la vérification indique combien de temps les conditions doivent rester en place et environ combien de temps il reste, et n'affiche aucune étape à signer. Vous n'avez rien à faire : la vérification relit d'elle-même et vous laisse continuer une fois le délai écoulé. Rien n'est envoyé pendant l'attente.

<a id="desk-tape"></a>

### Rate desk : vos offres, les prêts récents et les taux convenus

Sous l'échelle d'un marché, le Rate desk présente trois autres éléments. D'abord, vos propres offres sur cette échelle, avec la part de chacune déjà prise et la part encore ouverte, telles que l'index les a enregistrées en dernier ; la page propre d'une offre la vérifie sur la chaîne. Ensuite, les prêts récents du marché, les plus récents en premier : chaque ligne est un prêt conclu sur ce marché, au taux et pour le montant fixés à son ouverture, que les remboursements ou prolongations ultérieurs ne modifient pas. Enfin, un graphique des taux auxquels des prêts ont été conclus sur les 7, 30 ou 90 derniers jours, ou depuis le début. Chaque palier est le taux du dernier prêt conclu dans sa période, et la barre ombrée couvre le taux le plus bas et le plus haut de cette période. Un vide signifie qu'aucun prêt n'a été conclu alors ; rien n'est tracé par-dessus. La ligne pointillée est le taux médian actuel de l'échelle, calculé par l'application, et les mêmes chiffres figurent dans un tableau sous le graphique. Lorsque l'index ne peut pas confirmer la durée d'un prêt, il ne le place dans aucun marché ; le desk indique combien de prêts de ce type compte la paire de jetons.

<a id="desk-history"></a>

### Rate desk : vos prêts en cours et votre historique

Sous l'activité d'un marché, le Rate desk liste vos prêts en cours sur ce marché. Ils proviennent de la lecture que l'application fait elle-même de vos positions sur la chaîne, la même que celle de Positions. Chacun indique le côté que vous détenez, le montant et le taux, et son facteur de santé ou l'absence de lecture, et ouvre la page du prêt, où vous le gérez. En dessous se trouve votre historique : chaque prêt de jetons contre une garantie en jetons dont vous avez détenu un côté, quel que soit son statut, du plus récent au plus ancien, vingt à la fois. Le statut affiché est l'enregistrement de l'index, qui peut être en retard sur la chaîne ; la page du prêt fait foi. « Afficher les prêts plus anciens » n'apparaît que s'il en existe vraiment, et si l'historique ne peut pas être lu, le desk le dit au lieu d'afficher une liste vide.

<a id="desk-ticket"></a>

### Rate desk : le ticket d'ordre

Sous l'échelle d'un marché, le Rate desk propose un ticket d'ordre. Il sert à publier une offre de prêt ou une demande d'emprunt sur ce marché sans passer par les étapes guidées. Le marché fixe déjà les deux tokens et la durée du prêt. Vous choisissez votre côté, le montant, la garantie, le taux, la durée d'ouverture et la façon dont il peut être rempli. Si vous l'autorisez à se remplir par parties, vous fixez aussi le plus petit remplissage : une offre d'une seule taille se remplit toujours en entier. Le taux est un taux exact, ni plancher ni plafond : une correspondance exige que la plage de taux de l'autre partie l'inclue. Le ticket n'affiche, sous le bouton, que le premier obstacle, pour que vous corrigiez une chose à la fois. « Fill to balance » saisit tout le solde de votre wallet pour le token que vous bloqueriez, exactement. Le ticket indique aussi les conditions qu'il fixe pour vous et les frais aux tarifs du jour. Publié, il va sur la chaîne : vous payez le gas, et ce que vous bloquez attend dans votre propre vault jusqu'à une correspondance. Vous pouvez aussi le signer sans gas, comme l'explique la section suivante. « Review » ouvre la même vérification que les pages Emprunter et Prêter, où vous acceptez et confirmez.

<a id="desk-sign"></a>

### Rate desk : signer un ordre sans gas

Dans le ticket d'ordre, vous pouvez choisir « Signed without gas » au lieu de publier. Vous signez les conditions de l'ordre dans votre wallet, l'app envoie l'ordre signé au carnet d'offres, et rien n'atteint la chaîne tant que personne ne le remplit. Rien n'est mis de côté : quand quelqu'un le remplit, le montant ou la garantie est prélevé dans votre propre vault à ce moment-là, et le remplissage échoue si votre vault ne peut pas le couvrir. Un ordre signé se remplit en entier, en une fois, et il doit expirer : « Until taken or cancelled » n'est pas permis, car seule une annulation sur la chaîne l'arrêterait jamais. La vérification montre exactement l'ordre que vous signerez : quand il expire, ce qu'un remplissage prélèverait dans votre vault et combien de ce token votre vault détient libre maintenant. S'il en détient trop peu, la vérification indique combien ajouter ; elle ne vous bloque pas. Une fois que vous avez accepté et signé, elle montre la réponse du carnet d'offres : listé, refusé avec sa raison, ou inconnue. Si la réponse est inconnue, l'app garde l'ordre signé pour que vous puissiez le renvoyer. Un ordre listé apparaît sous vos ordres signés, où vous pouvez l'annuler sur la chaîne.

<a id="desk-signed"></a>

### Rate desk : vos ordres signés

Un ordre signé est une offre que vous acceptez en la signant, sans payer de gas. Le carnet d'offres conserve votre signature, et rien n'atteint la chaîne tant que personne ne le remplit. Sous le ticket d'ordre d'un marché, le Rate desk liste les ordres signés de votre wallet sur ce marché, tels que le carnet d'offres les liste, et vérifie chacun sur la chaîne : ouvert, partiellement rempli par des appariements (le reste peut encore être rempli jusqu'à votre annulation), entièrement rempli ou annulé, arrêté parce que son nonce a été annulé, ou expiré. Rien n'est mis de côté pour un ordre signé : un remplissage prélève le montant ou la garantie dans votre propre vault à ce moment-là, et échoue si votre vault ne le couvre pas. Retirer un ordre du carnet d'offres ne l'arrêterait pas, car quiconque détient déjà la signature peut encore l'envoyer. La seule façon d'en arrêter un avant son expiration est de l'annuler sur la chaîne, ce qui coûte du gas et ne rend rien, puisque rien n'était retenu. Vous pouvez annuler un ordre ou, quand plusieurs de vos ordres ouverts partagent un nonce, tous à la fois ; cela arrête aussi tout autre ordre que vous avez signé avec ce nonce, sur n'importe quel marché. Un remplissage envoyé avant votre annulation peut encore passer en premier. Quand la chaîne remplace quelques blocs récents, le carnet d'offres revérifie vos ordres et les laisse hors de la liste partagée jusqu'à la fin. Un tel ordre est signalé ici. Son état est toujours lu sur la chaîne et, tant que la chaîne le montre ouvert, quiconque détient déjà sa signature peut encore le remplir et vous pouvez encore l'annuler.

<a id="console-source"></a>

### Console du protocole : d’où viennent les réglages

La Console du protocole liste les réglages et interrupteurs du protocole sur le réseau que vous consultez. Elle est publique et en lecture seule : aucun portefeuille n’est nécessaire et rien ne peut y être modifié. La page n’affiche la copie enregistrée par l’index que tant qu’elle a moins d’un jour et n’est pas en retard sur un changement de gouvernance ; sinon, elle lit les réglages directement sur la chaîne et dit pourquoi. Si aucune réponse n’est utilisable, les réglages sont affichés comme inconnus, jamais comme non définis ni comme zéro. Un changement de réglage ne modifie jamais le prix d’un prêt déjà ouvert.

<a id="console-switches"></a>

### Console du protocole : interrupteurs et pause globale

Chaque interrupteur est listé avec sa classe et ce qu’il arrête. Les interrupteurs de nouvelles positions n’arrêtent que les nouvelles offres et les nouveaux prêts. Ceux du cycle de vie arrêtent aussi une fonction sur les prêts ouverts, tandis que le remboursement, l’ajout de garantie et les réclamations restent ouverts. Les interrupteurs des keepers changent seulement qui exécute une étape ; vous pouvez toujours l’exécuter vous-même. La pause globale est lue en direct : tant qu’elle est active, les nouvelles positions, réclamations, retraits, liquidations et défauts s’arrêtent, mais le remboursement total et partiel et l’ajout de garantie restent ouverts. Un interrupteur que la page ne lit pas encore est quand même nommé, avec son état indiqué comme non lu. Une longue pause administrative ouvre une voie de secours qui rend ce qui est libre dans votre coffre, et la Console indique quand elle s’ouvre.

<a id="recover-adopt"></a>

### Récupérer : adopter un actif envoyé directement dans votre coffre

Votre coffre ne compte que ce qui y arrive par le protocole : un dépôt, un prêt, une réclamation. Un jeton ou un NFT envoyé directement à l’adresse de votre coffre, depuis un portefeuille ou une plateforme d’échange, y reste non compté, et vous ne pouvez pas le retirer. La page Récupérer affiche le chiffre du protocole pour ce qui reste non compté. Si vous l’avez envoyé vous-même, adoptez-le : vous indiquez l’adresse d’origine, lisez la déclaration et tapez CONFIRM, puis vous la signez et envoyez l’adoption. Rien ne bouge ; l’actif est compté comme le vôtre et ne sort que par un retrait ordinaire. Le protocole contrôle à nouveau l’origine à la confirmation. Si le filtre de sanctions la signale, rien n’est crédité et votre coffre est bloqué jusqu’au retrait de cette adresse de la liste ; l’application n’envoie donc jamais une adoption pour une origine déjà signalée. L’adoption est fermée pendant une pause du protocole, pour un portefeuille remplacé et pour un compte contrat. N’adoptez jamais ce qu’une autre personne vous a envoyé.

<a id="recover-disown"></a>

### Récupérer : renoncer à un actif

Si votre coffre a reçu quelque chose que vous ne revendiquez pas, renoncez-y. Renoncer inscrit sur la chaîne, à la vue de tous, que vous ne le revendiquez pas. Rien n’est déplacé ni crédité, et l’actif reste dans votre coffre, non compté. Aucune déclaration, signature ni filtre de sanctions n’est demandé, et cela reste ouvert pendant une pause du protocole, pour un portefeuille remplacé et pour un coffre bloqué par une adoption antérieure.

<a id="analytics-figures"></a>

### Analyses : les chiffres publics du protocole

La page Analyses affiche les chiffres du protocole lui-même sur un réseau, sans portefeuille : prêts ouverts, prêts et offres créés depuis le début, portefeuilles ayant participé, taux moyen convenu, valeur sur les prêts ouverts et totaux prêtés depuis le début. Choisissez n’importe quel réseau servi par l’application. Chaque chiffre est lu dans le contrat du protocole à un seul bloc, et la page indique ce bloc, son âge et le bloc où ce déploiement a commencé, là où démarrent les compteurs. Un chiffre illisible le dit au lieu d’afficher zéro, et un taux sans rien à diviser indique qu’il n’y en a pas encore. Les valeurs sont dans la monnaie de référence du protocole, évaluées maintenant selon sa propre règle ; un actif qu’il ne peut pas évaluer compte pour rien dans un total, et la page nomme cet actif et liste ses montants. Les intérêts comptent ce que les emprunteurs ont payé ; la garantie reçue par un prêteur après un défaut n’est pas un intérêt. La page n’affiche aucun taux de défaut : le compteur du protocole qui le sert compte aussi les prêts réglés après un remboursement ordinaire, il ne distingue donc pas un défaut d’une clôture normale.

<a id="analytics-fees"></a>

### Analyses : les frais et la trésorerie

La section des frais affiche la part de la trésorerie sur les intérêts et les frais d’ouverture de prêt tels que fixés maintenant, ainsi que les frais perçus depuis le début, sur le dernier jour et sur la dernière semaine. Chaque frais est évalué dans la monnaie de référence au moment de sa perception, si bien qu’un changement de prix ultérieur ne le modifie pas ; un frais que le protocole n’a pas pu évaluer alors compte pour rien. Les chiffres du jour et de la semaine comptent au plus un nombre fixe des frais les plus récents, et sont donc inférieurs au chiffre réel s’il y en a davantage sur la période. La page nomme et lie la trésorerie à laquelle le code de coffre actuel verse les frais. Un coffre resté sur un code plus ancien verse les frais à la trésorerie que nomme son propre code, et les frais arrivés plus tôt au contrat du protocole y restent ; la page affiche donc aussi ce que détient le contrat, en ne comptant que les actifs des prêts ouverts. La trésorerie n’est pas investie pour obtenir un rendement.

<a id="analytics-vpfi"></a>

### Analyses : le jeton VPFI

La section VPFI de la page Analyses lit le jeton que le protocole désigne sur le réseau choisi : son nom, son symbole, ses décimales et son offre. Le VPFI est émis sur un seul réseau, son réseau d’origine. Là, la page affiche aussi le plafond inscrit dans le jeton, ce qui peut encore être frappé sous ce plafond, le montant frappé au lancement, le frappeur et le propriétaire du jeton. Seul le frappeur peut frapper, et seul le propriétaire peut changer le frappeur. Sur tout autre réseau, la page affiche le VPFI qui s’y trouve et indique que le plafond appartient au réseau d’origine, où chaque VPFI présent ailleurs est adossé à un VPFI verrouillé. En dessous figurent les adresses VPFI sur chaque réseau servi par l’application, et la répartition publiée du plafond de 230 000 000 : chaque ligne est le maximum qui peut être frappé pour elle, et la réserve de 24 % n’est pas décidée, rien n’étant frappé tant que la gouvernance n’a pas choisi.
