import { marketLabels } from '../marketText.ts'
import { routingGuide } from '../../routeOptions.ts'
import type { GuideCopy } from '../catalogue.ts'

export default {
  sections: {
    start: "Premiers pas",
    markets: "Marchés",
    borrowing: "Emprunter",
    lending: "Prêter",
    portfolio: "Portefeuille et coffre",
    automation: "Automatisation",
    settings: "Réglages et alertes",
    private: "Offres privées",
    nfts: "NFT et locations",
  },
  unavailable: "Sujet indisponible. La recherche reste accessible.",
  empty: "Aucun sujet trouvé pour cette recherche.",
  glossary: {
    "markets/interest": ["APR", "Taux annuel fixe servant au calcul des intérêts."],
    "markets/ltv": ["LTV", "Prêt en pourcentage de la valeur de la garantie."],
    "portfolio/vault": ["Coffre", "Compte du réseau où figurent les actifs disponibles et réservés."],
    "portfolio/deadlines": ["Échéance", "Moment où le paiement est dû."],
    "borrowing/repayment": ["Remboursement", "Paiement sur un prêt en cours."],
    "portfolio/claims": ["Droit à percevoir", "Somme libérable dans le coffre du titulaire."],
    "automation/reserves": ["Réserve", "Fonds affectés à un emprunt."],
    "private/lists": ["Liste de portefeuilles", "Adresses signées et noms suggérés pour choisir le destinataire."],
    "settings/channels": ["Alertes", "Avis facultatifs sur les événements pris en charge."],
  },
  articles: {
    "markets/pair": [
      "Jetons du prêt et de la garantie",
      "Le premier jeton est prêté. Le second garantit chaque prêt sur ce réseau.",
      "Sur Accueil, cherchez un symbole. Avec une barre oblique, indiquez le prêt puis la garantie. Le nombre indique les ordres ouverts, sans garantie de correspondance. Le carnet affiche les ordres de la paire en jetons du prêt, sauf indication contraire. Les mêmes symboles sur un autre réseau correspondent à des marchés et soldes distincts.",
    ],
    "markets/apr-groups": [
      "Regroupement par taux annuel",
      "Une ligne peut réunir plusieurs taux. Seul l’affichage change.",
      "Un pas plus petit distingue les taux voisins. Déplier la ligne révèle chaque ordre. Chaque prêt garde son taux fixe, son montant, sa durée et son prêteur.",
    ],
    "lending/records": [
      "Paiements au prêteur",
      "Les intérêts bruts acquis peuvent inclure des intérêts déjà retenus.",
      "Les anciens vendeurs peuvent être prioritaires. La créance est libellée en actif prêté ou en garantie. Son montant peut rester inconnu pendant une avance. Ces chiffres se recoupent. Les frais, avances et créances antérieures influent sur le montant à percevoir indiqué dans la position.",
    ],
    "lending/buyers": [
      "Recherche d’acheteurs",
      "Un acheteur reprend toute la position sans modifier le prêt de l’emprunteur.",
      "La recherche parcourt les offres et règles financées par page. Une offre se saisit par numéro, une règle par portefeuille et numéro. L’achat paie le prix proposé, la reprise le capital restant. Un minimum commun s’applique. Seule la première opération réussie transfère la position.",
    ],
    "lending/listing": [
      "Taux et fin de la vente",
      "Le taux annuel de vente sert au calcul du prix. Le taux du prêt reste fixe.",
      "Indiquez le taux et un nombre entier d’heures sans dépasser l’échéance. Le récapitulatif indique le minimum crédité au coffre et les retenues transférables. L’annonce bloque transferts et autorisations. L’annulation est généralement possible après cinq minutes si la vente n’a pas déjà abouti.",
    ],
    "lending/advance": [
      "Avance et remboursement",
      "Une avance crée une dette distincte et empêche la vente de la position jusqu’au règlement.",
      "La recherche vérifie par page les règles consentantes au bloc affiché. Modifier le montant efface les résultats. Chaque règle a un portefeuille et un numéro. Les frais réduisent le crédit au coffre. Les paiements couvrent d’abord intérêts et capital de l’avance. Le plafond du coffre limite le remboursement.",
    ],
    "lending/instruction": [
      "Autorisation de vente différée",
      "Toute personne peut vendre selon vos conditions sans nouvelle signature.",
      "Une reprise paie le capital restant. Une vente en pourcentage en paie la fraction exacte au moment de l’exécution, même si un acheteur offrirait plus. Les paiements réduisent la base. Délai et durée fixent la validité. Une instruction remplace la précédente. L’annulation doit précéder la vente.",
    ],
    "borrowing/payment-source": [
      "Source et montant du paiement",
      "Le portefeuille peut nécessiter une autorisation. Les fonds disponibles du coffre peuvent être soumis à un délai.",
      "Le paiement intégral couvre le dû à l’exécution. Pour un paiement partiel, saisissez le capital seul. Intérêts et pénalités peuvent s’ajouter. Les intérêts seuls se paient par portefeuille sans changer capital ni échéance. La vérification indique le total et la source.",
    ],
    "borrowing/adjust": [
      "Garantie et santé visée",
      "La cible calcule un montant indicatif aux cours actuels sans créer de règle automatique.",
      "Un ajout augmente la garantie. Un paiement partiel réduit le capital et règle les intérêts. Une libération réduit la couverture et crédite le coffre du titulaire. Les estimations avant et après varient avec le temps et les prix. Une liquidation reste possible.",
    ],
    "portfolio/extension": [
      "Conditions de prolongation",
      "La période de renouvellement exige des fonds et des conditions compatibles des deux côtés.",
      "Les prêts à intérêts périodiques sont exclus même à jour. Un refus peut en masquer d’autres. Fonds et plafond des frais sont vérifiés séparément. La durée part de l’exécution. Le taux concerne la prolongation. Seuls ses frais supplémentaires sont plafonnés. Intérêts et pénalités peuvent s’ajouter.",
    ],
    "portfolio/settlement": [
      "Règlement après le délai de grâce",
      "Un constat de défaut ne règle rien à lui seul. Une transaction confirmée peut déclencher une procédure de remplacement.",
      "La répartition indique les quantités de garantie. Si le prêteur réclame sa part, le remboursement peut devenir impossible. Un nouvel essai peut convertir la garantie ou régler en nature. La part vérifiée revient au coffre du titulaire.",
    ],
    "borrowing/weighted": [
      "Taux annuel pondéré",
      "La moyenne pondère chaque taux par le capital du prêt.",
      "Le détail indique prêteur, montant, taux et durée de chaque prêt. La moyenne ne reflète ni les frais ni les écarts de durée. Chaque prêt garde ses conditions.",
    ],
    "start/movements": [
      "Mouvements de fonds",
      "L’aperçu présente la source, le montant et la destination de chaque étape.",
      "La langue ne change ni adresses ni montants. L’autorisation fixe un plafond et peut subsister après un échec ultérieur ou couvrir les NFT présents et futurs. Un transfert peut nécessiter une autre transaction. Frais et limites peuvent varier avant confirmation dans le portefeuille.",
    ],
    "markets/orders": [
      "Ordres ouverts",
      "Chaque exécution crée un prêt aux conditions convenues. Avec une date limite, seuls les jours entiers restants comptent. L’échéance peut tomber plus tôt.",
      "Choisissez un actif pour filtrer le montant direct. Si un montant est défini, les ordres nécessitant un appariement sont exclus. Filtrez par réseau et paire pour voir le solde et les conditions. Le reliquat peut être annulé dans le portefeuille de positions, même après expiration, sans modifier les prêts existants.",
    ],
    "markets/risks": [
      "Vérifications et risques",
      "Les contrôles indiquent les problèmes connus et les lacunes. L’absence d’alerte ne confirme pas le fonctionnement du jeton.",
      "Les risques sont détaillés par contrat. Un cours absent ou variable et des restrictions de transfert peuvent affecter remboursement et liquidation. L’accès au marché est distinct.",
    ],
    "markets/insights": [
      "Statistiques par réseau",
      "Les chiffres indexés peuvent couvrir plus de prêts que l’échantillon affiché.",
      "Dépliez un réseau pour voir l’heure du relevé, la portée, les montants par jeton et les données manquantes.",
    ],
    "lending/exit": [
      "Options du prêteur",
      "La vente transfère toute la position. Une annonce attend un acheteur. Une avance crée une autre dette.",
      "Avant l’échéance, la gestion distingue vente, avance et renouvellement. La recherche parcourt les offres et règles par pages. Indiquez une source ou jusqu’à huit possibilités avec le même minimum. La première vente conclue transfère la position et parfois les retenues. Une instruction en vigueur permet à quiconque de vendre selon vos conditions. L’annonce bloque transferts et autorisations et peut aboutir avant annulation. Une avance consentie limite la vente jusqu’au règlement.",
    ],
    "lending/instant": [
      "Marché instantané",
      "Les règles de prêt automatique admissibles financent des prêts individuels à prêteur unique.",
      "L’aperçu distingue montants et conditions par prêt. Fonds et admissibilité peuvent changer avant confirmation. Les règles déterminent quels prêts pourront utiliser votre solde.",
    ],
    "borrowing/refinance": [
      "Demandes de refinancement",
      "Une demande propose un prêt de remplacement sans rembourser le prêt actuel.",
      "Le prêteur peut saisir le numéro pour voir taux, durée et garantie. Les obligations courantes persistent jusqu’au remplacement effectif.",
    ],
    "portfolio/deadlines": [
      "Échéance et délai de grâce",
      "Le réseau indique les dates effectives. Des pénalités peuvent courir après l’échéance.",
      "Le paiement ordinaire doit être confirmé avant la fin du délai de grâce. Une panne peut décaler les dates. Ensuite un règlement pour défaut est possible. Ajouter une garantie à un prêt actif en retard ne rétablit pas le paiement et n’empêche pas le défaut. La procédure de remplacement a ses propres règles. Le décompte emprunteur diffère des créances du prêteur. Vérifier les options de vente ou d’avance ne confirme ni acheteur ni financement.",
    ],
    "portfolio/overview": [
      "Rubriques du portefeuille",
      "Le réseau choisi détermine positions, ordres, coffre et automatisations.",
      "Réseaux regroupe les positions indexées. Les opérations se font sur un réseau à la fois. L’index peut suivre la transaction avec retard.",
    ],
    "portfolio/history": [
      "Historique des prêts",
      "Un prêt remboursé peut encore comporter des sommes à réclamer.",
      "Le prêt affiche les conditions enregistrées et les droits de la position. Réclamer et retirer sont deux opérations.",
    ],
    "portfolio/balances": [
      "Solde et disponibilité du coffre",
      "Les deux lignes de retrait répartissent le total du coffre. Le solde du portefeuille est distinct.",
      "Garanties, ordres, paiements en attente et solde prêt à l’emploi peuvent être indisponibles. Les créances estimées suivent le titulaire et peuvent recouper ce total. Des montants égaux ne prouvent pas leur identité. Le mode exact supprime les arrondis.",
    ],
    "settings/networks": [
      "Sélection des réseaux",
      "Filtrer modifie la vue sans changer le réseau du portefeuille.",
      "Choisissez un ou plusieurs réseaux. Réinitialiser les rétablit tous. Réessayer interroge le réseau indisponible, actualiser recharge la sélection. Le portefeuille peut demander un changement avant signature.",
    ],
    "settings/preferences": [
      "Réglages du site",
      "Langue et apparence changent la vue. Les contrôles et accès concernent le portefeuille connecté.",
      "Le mode système suit l’appareil. Certains détails et signatures restent en anglais. Les changements de compte ont leur propre vérification.",
    ],
    "settings/activity": [
      "Registres d’activité",
      "Le marché affiche les prêts récents. L’activité personnelle distingue transactions par réseau, actions ouvertes et changements passés.",
      "La recherche porte sur les lignes chargées. Cet onglet garde jusqu’à 12 identifiants par portefeuille et déploiement. Consulter le reçu ne renvoie rien et peut précéder l’indexation. Effacer la liste n’annule ni opération ni autorisation. Une transaction peut produire plusieurs événements. La réception libère des fonds réservés dans le coffre. Un changement d’autorisation ou la mention de l’exécutant n’ajoute aucun fonds. L’historique peut être incomplet après la récupération du portefeuille.",
    ],
    "settings/changes": [
      "Modifications du compte",
      "Ces événements décrivent des changements passés de contrôle, d’accès et de permissions. L’index peut tarder.",
      "Le point signale les changements des dernières 24 heures de l’échantillon. Le nombre compte les actions ouvertes. Les rôles apparaissent en premier. Une date peut changer et une adresse de récupération peut être demandée, remplacée ou annulée. Les réglages d’accès et du compte indiquent l’état actuel du réseau.",
    ],
    "settings/alert-saves": [
      "Enregistrement des alertes",
      "Seules les modifications de ce portefeuille et de ce réseau sont envoyées. L’enregistrement ne confirme pas l’envoi d’une alerte.",
      "Si le compte est protégé, les changements qui réduisent les alertes peuvent être différés. Des demandes antérieures peuvent être en attente. Seules les baisses des seuils de santé sont différées. Le délai commence à la notification du titulaire. Un refus vaut pour cet essai. Sans confirmation, les modifications peuvent déjà être appliquées. Réessayer ne renseigne pas sur l’essai précédent. Le brouillon reste sans renvoi automatique.",
    ],
    "settings/channels": [
      "Alertes Telegram",
      "Le lien associe une discussion à un portefeuille et un réseau. Chaque demande activée exige une signature. Les alertes du navigateur sont facultatives et distinctes.",
      "Même page fermée, seul @VaipakamBot sert aux alertes. Le lien privé laisse dix minutes pour démarrer la discussion privée. Vérifier la disponibilité du service ne nécessite pas de signature. Vérifier la liaison avec la discussion exige une signature du portefeuille.\nLa phrase de 3 à 32 caractères et son emoji facultatif sont enregistrés ensemble. Ils aident à reconnaître le message sans prouver son origine. La phrase couvre tous les réseaux avec une clé, un réseau avec un contrat.\nTelegram et Push partagent les réglages du réseau. Conserver laisse la valeur sans la lire. Les seuils de santé décroissent et dépassent 1. Les rappels incluent la fin du délai de grâce. Par défaut les sorties concernent les comptes protégés. Désactiver coupe aussi les avis de délégation et de code du coffre. La vérification montre les valeurs à signer. Acceptation par le service ne signifie pas réception.",
    ],
    "start/overview": [
      "Fonctionnement de Vaipakam",
      "Chaque prêt associe un prêteur et un emprunteur à un taux annuel fixe et une durée convenue.",
      "Accueil propose dix ordres directs au maximum par taux annuel. La date filtre les échéances sans limiter les remboursements anticipés. Marchés permet les emprunts combinés et les prêts automatiques. L’accueil permet de parcourir les prêts et locations sans connexion. Chaque marché relève d’un réseau. Les opérations demandent un portefeuille. Positions s’ouvre en premier. Ordres inclut offres privées et refinancement. Le coffre montre soldes, autorisations et réserves. Le prêt automatique affiche les intérêts. Historique et Réseaux affichent les anciens prêts et les positions indexées.",
    ],
    "start/wallet": [
      "Portefeuille et réseau",
      "La connexion identifie les positions sans autoriser de dépenses.",
      "Le menu du portefeuille se charge à l’ouverture. Aucune signature n’est demandée à ce stade. Marchés et Ordres partagent un filtre local. Ouvrir un marché choisit son réseau. Les positions se gèrent sur un seul réseau. Réseaux et Activité ont des filtres indépendants. Filtrer ne change pas le portefeuille. Son adresse permet de changer de réseau ou de se déconnecter. Les opérations exigent le bon réseau et compte. Les réglages incluent accès, thème et langue. Chaque réseau a ses soldes. Pendant le chargement, la croix × en haut de page ou la touche Échap empêche l’ouverture du menu et conserve vos modifications. Les demandes déjà transmises au portefeuille se gèrent dans celui-ci.",
    ],
    "markets/explore": [
      "Explorer les marchés",
      "Le jeton prêté précède la garantie. L’accueil affiche jusqu’à quatre paires selon le nombre d’ordres ouverts.",
      "Filtrez par réseau et actifs. Favoris et tri sont locaux, les marchés récents restent dans l’onglet. Le taux affiché dépend des offres publiées. Montant, date et portefeuille peuvent changer les possibilités. Les prêts récents sont classés par ouverture avec réseau et lien au marché.",
    ],
    "markets/order-book": [
      "Carnet d’ordres",
      "Les offres descendent au taux minimal et les demandes commencent au maximum. Les cumuls directs partent du centre.",
      "Choisir un taux le copie. Changer de côté efface les montants. Dépliez une ligne pour les conditions et taux exacts. La date filtre les deux côtés. Chaque prise directe crée un prêt. L’estimation automatique distincte peut inclure vos règles.",
    ],
    "markets/rate-gap": [
      "Écart de taux",
      "Taux annuel minimal offert moins le maximum demandé, en points de pourcentage. Il faut un ordre direct de chaque côté.",
      "Ni le regroupement ni le prêt automatique ne changent cet écart. Même à taux compatibles, durées, montants, garanties, permissions ou disponibilités peuvent différer. Chaque ordre garde ses conditions.",
    ],
    "markets/interest": [
      "Taux fixe et intérêts",
      "Le taux annuel exprime le coût en intérêts sur un an. Le montant dépend du capital, de la durée et du calcul.",
      "Au prorata, seul le temps utilisé compte. Sinon la durée entière peut être facturée même en cas de remboursement anticipé. La moyenne pondère le capital. Les taux historiques concernent les prêts passés.",
    ],
    "lending/offers": [
      "Offres ponctuelles",
      "Un prêteur peut accepter une demande ou publier ses conditions.",
      "Prêter affiche marché, capital, garantie, taux et durée. Une offre peut rester ouverte. Annuler le solde conserve prêts et autorisations. Accueil et Marchés comparent jusqu’à trois demandes couvrant le montant. Chacune doit respecter votre taux minimal. Vérifiez-les séparément. Aucun fonds n’est réservé.",
    ],
    "lending/auto-lend": [
      "Prêt automatique",
      "Chaque règle occupe un emplacement. Les règles du même jeton utilisent votre solde de prêt sur ce réseau.",
      "Prêter indique taux minimal, plafond par prêt ou exposition, durée et garantie. Alimenter le solde exige la signature du coffre et ne change pas les règles. Réinvestir détermine par règle la réutilisation des fonds. Arrêter laisse les prêts en cours.",
    ],
    "lending/reinvestment": [
      "Réinvestissement",
      "Les paiements admissibles peuvent revenir au solde de prêt avant ou après clôture.",
      "La règle contient la permission. Un relevé réseau peut ignorer un paiement. Retour au solde et nouveau prêt sont deux événements distincts dans l’activité.",
    ],
    "borrowing/routes": [
      "Options d’emprunt",
      "Chaque offre est examinée séparément. Un parcours direct couvre le montant total en un à trois prêts. Une offre trop petite à elle seule peut faire partie du parcours.",
      routingGuide('fr', "La recherche compare les parcours vérifiés. Chaque part a son prêteur, taux, garantie, échéance, intérêts estimés et frais. Une opération indivisible échoue en entier. Avec confirmations séparées, les prêts précédents peuvent subsister.\n" + marketLabels.on.fr + ' ' + marketLabels.fixed.fr),
    ],
    "borrowing/loan-to-value": [
      "Garantie et liquidation",
      "Le ratio prêt sur valeur compare le prêt à la garantie et évolue avec les prix.",
      "L’emprunteur fixe un seuil minimal et une décote maximale. Hors limites le prêt ne s’ouvre pas. Zéro exclut la vente avec décote. Sous 1 de santé, la garantie peut être vendue pour couvrir la dette. Le reste revient au coffre. Si la vente échoue, le prêteur peut recevoir toute la garantie.",
    ],
    "borrowing/repay-all": [
      "Rembourser toutes les parts",
      "Une transaction règle les prêts listés. Un échec annule tout le paiement.",
      "Le portefeuille de positions montre détail et total. L’autorisation est distincte. Les prêts ajoutés plus tard se règlent séparément. Le paiement individuel reste possible.",
    ],
    "borrowing/conversion": [
      "Paiement par conversion",
      "La conversion échange un actif contre le jeton dû. Une vente de garantie utilise les fonds engagés.",
      "Les options indiquent entrée maximale, produit minimal et paiement. Les prix peuvent varier. Une vente manquée laisse la dette en cours.",
    ],
    "borrowing/repayment": [
      "Remboursement et refinancement",
      "Le paiement intégral clôt le prêt et permet au titulaire emprunteur de réclamer le reste de la garantie. Un paiement partiel conserve l’échéance.",
      "Vérifiez le numéro de demande. Le transfert exige ce prêt et la même garantie, avec le même identifiant et autant d’unités ERC-1155 au minimum. Lecture seule. La gestion indique source, montant et limite de libération. Après échéance, intérêts et pénalités sont regroupés. Conditions et automatismes ont leurs réglages. Le règlement groupé couvre les prêts listés. Refinancer rembourse par un nouveau prêt avec vérification distincte.",
    ],
    "nfts/renting": [
      "Location de NFT",
      "La location accorde un droit d’usage temporaire distinct de la propriété.",
      "La vérification porte sur le prix journalier et la possibilité d’accepter. Les annonces proposent un NFT, les demandes en cherchent un. Chaque ordre fixe collection, identifiant et quantité. Le prix journalier couvre toutes les unités. Le propriétaire réserve le NFT. Le locataire prépaye la durée et une provision pour retard. L’approbation et le début sont distincts.\nLe coffre du propriétaire enregistre l’usage. Une collection ERC-721 compatible peut aussi inscrire le locataire. D’autres applications peuvent ignorer ce droit. Le portefeuille indique la fin d’usage. Une pause peut décaler le règlement sans prolonger l’usage.\nLes débits journaliers utilisent le prépaiement. Au retour anticipé tout jour entamé compte, sauf facturation intégrale. Le solde et la provision inutilisée se réclament séparément. En cas de défaut, aucun remboursement. Chaque titulaire réclame dans son coffre.",
    ],
    "nfts/collateral": [
      "Garantie en NFT",
      "Collection et numéro identifient le NFT garantissant le prêt.",
      "Recherche par collection, adresse ou identifiant. L’emprunteur demande des mUSDC. Le prêteur les propose contre le NFT précis. Un ordre couvre toutes les unités à taux annuel et durée fixes. L’estimation à l’échéance inclut capital et intérêts. Les frais figurent à part. Un ordre ERC-721 porte toujours sur un seul NFT. Si la quantité enregistrée diffère, le récapitulatif indique la valeur exacte conservée dans la signature. Pour un ERC-1155, le portefeuille affiche les unités confirmées de la position. Une quantité indisponible ne signifie pas zéro.\nPublier réserve le NFT ou les mUSDC dans le coffre du créateur. L’autorisation ERC-721 concerne un jeton. Celle d’un opérateur ERC-1155 peut couvrir toutes les unités présentes et futures de la collection. L’autorisation seule n’ouvre pas le prêt.\nLe portefeuille affiche le remboursement depuis le portefeuille de l’emprunteur, l’échéance et la fin du délai de grâce. Après ce délai, le défaut peut attribuer toutes les unités au prêteur. Chaque titulaire réclame sa part dans son coffre. Le retrait est distinct."
    ],
    "portfolio/vault": [
      "Votre coffre",
      "Portefeuille et coffre ont des soldes distincts. Les fonds réservés ne sont pas librement retirables.",
      "Seuls les soldes nuls connus sont masqués. Réclamer crédite le coffre. Retirer demande un transfert au portefeuille, parfois différé ou soumis à libération. Des montants peuvent se recouper.",
    ],
    "portfolio/interest": [
      "Intérêts du prêteur",
      "Les intérêts acquis peuvent inclure des retenues et recouper le relevé de 30 jours.",
      "Le prêt automatique affiche le relevé de la période. Les montants bruts précèdent les déductions. Capital et intérêts peuvent revenir au solde. Une répartition manquante peut empêcher le calcul du total.",
    ],
    "portfolio/claims": [
      "Positions et droits",
      "Le NFT désigne le titulaire de chaque côté. Réclamer libère les fonds attribués dans son coffre.",
      "Le portefeuille de positions précise prêts, actifs et destinations. Après confirmation, chaque retrait est examiné séparément. Attente ou refus n’annule pas le crédit. Les paiements en attente indiquent les dates. Chaque partie autorise séparément la réception automatique. Cette autorisation seule ne confirme ni tentative ni paiement.",
    ],
    "automation/reserves": [
      "Réserves et paiements automatiques",
      "La réserve affecte vos fonds à un ou plusieurs prêts du même emprunt.",
      "Automatiser indique paiements, garantie, montants et manque éventuel. Alimenter ne rembourse ni ne renforce la garantie à lui seul. Le solde inutilisé est libérable selon les règles.",
    ],
    "automation/top-ups": [
      "Complément automatique de garantie",
      "Une instruction permanente peut engager les fonds admissibles lorsque ses conditions sont réunies.",
      "Automatiser précise déclencheur, réserve et limites. Le complément peut être ignoré ou tardif. La garantie peut être perdue en liquidation.",
    ],
    "automation/renewal": [
      "Renouvellement",
      "Prolonger exige des autorisations et conditions compatibles.",
      "Automatiser affiche les limites. L’échéance actuelle tient jusqu’à confirmation.",
    ],
    "automation/status": [
      "Relevés du réseau et prix",
      "Un relevé du réseau ne confirme aucune action sur un prêt précis.",
      "Certaines correspondances exigent les deux dernières heures UTC complètes de prix. Revérifier actualise l’état. Fonds, permissions et frais comptent aussi. Le reçu identifie l’opération.",
    ],
    "settings/risk-tiers": [
      "Niveaux de risque et mode strict",
      "Les accès déterminent les conditions et paires admises.",
      "Dans les réglages, Accès au marché indique actifs, portée et délais. Le consentement par paire est distinct. Une permission n’indique aucune valeur. Si les paramètres sont indisponibles, vérifiez le portefeuille et le réseau, puis actualisez l’accès.",
    ],
    "settings/withdrawals": [
      "Contrôles des retraits",
      "Le compte peut plafonner ou différer les retraits.",
      "Les paramètres affichent l’adresse de récupération active et les changements en attente. Le portefeuille de secours signe une preuve pour le portefeuille initial. Le titulaire vérifie l’adresse. Une adresse en attente permet d’activer le délai de retrait, mais ne peut pas encore recevoir de fonds. La récupération en cas de perte exige une autorisation distincte. Débloquer le compte, raccourcir ou désactiver le délai exige une autre transaction après l’attente. La récupération définitive bloque le compte et peut transférer les fonds disponibles à l’adresse active.",
    ],
    "settings/alerts": [
      "Alertes et activité",
      "La cloche indique les actions ouvertes. Les opérations personnelles peuvent apparaître plus tard.",
      "Les échéances indexées peuvent inclure d’autres réseaux. Le marché trie par ouverture. La recherche personnelle porte sur les enregistrements chargés par réseau. Actualiser ou changer de réseau efface les reçus temporaires antérieurs à l’index. Le navigateur exige une autorisation et un onglet actif. L’acceptation ne confirme pas la réception.",
    ],
    "private/offers": [
      "Offres à des portefeuilles choisis",
      "Une offre signée peut limiter l’acceptation. Le lien permet à tous de lire les conditions.",
      "Le partage indique bénéficiaire, durée et montant. Chaque offre est indépendante. Supprimer un lien n’annule pas l’offre sur le réseau.",
    ],
    "private/lists": [
      "Contacts et listes",
      "La recherche porte sur les noms et adresses de l’appareil. Supprimer un contact laisse intactes les listes et offres signées.",
      "L’importation indique signataire, adresses et changements. Les surnoms suggèrent des destinataires. Modifier les contacts ne change pas les offres signées.",
    ],
  },
} satisfies GuideCopy
