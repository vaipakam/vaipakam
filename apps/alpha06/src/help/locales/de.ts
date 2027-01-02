import { marketLabels } from '../marketText.ts'
import { routingGuide } from '../../routeOptions.ts'
import type { GuideCopy } from '../catalogue.ts'

export default {
  sections: {
    start: "Einstieg",
    markets: "Märkte",
    borrowing: "Ausleihen",
    lending: "Verleihen",
    portfolio: "Portfolio und Tresor",
    automation: "Automatisierung",
    settings: "Einstellungen und Hinweise",
    private: "Private Angebote",
    nfts: "NFT und Miete",
  },
  unavailable: "Thema nicht verfügbar. Die Suche bleibt möglich.",
  empty: "Keine Themen zur Suche gefunden.",
  glossary: {
    "markets/interest": ["APR", "Fester Jahreszins zur Zinsberechnung."],
    "markets/ltv": ["LTV", "Kredit in Prozent des Sicherheitenwerts."],
    "portfolio/vault": ["Tresor", "Netzwerkkonto für verfügbare und gebundene Werte."],
    "portfolio/deadlines": ["Fälligkeit", "Zeitpunkt der geschuldeten Zahlung."],
    "borrowing/repayment": ["Tilgung", "Zahlung auf eine offene Schuld."],
    "portfolio/claims": ["Abruf", "Freigabe der Mittel im Tresor des Inhabers."],
    "automation/reserves": ["Reserve", "Für eine Finanzierung gebundene Mittel."],
    "private/lists": ["Wallet-Liste", "Signierte Adressen und Namensvorschläge zur Empfängerauswahl."],
    "settings/channels": ["Hinweise", "Optionale Meldungen zu unterstützten Ereignissen."],
  },
  articles: {
    "markets/pair": [
      "Kredit und Sicherheit",
      "Der erste Token wird verliehen, der zweite dient als Sicherheit im gewählten Netzwerk.",
      "Auf der Startseite nach einem Symbol suchen. Mit Schrägstrich zuerst den Kredit, dann die Sicherheit angeben. Die Zahl zeigt offene Aufträge, keine garantierten Treffer. Das Orderbuch zeigt Beträge des Kredit-Tokens, sofern keine Sicherheit angegeben ist. Gleiche Kürzel in anderen Netzwerken stehen für getrennte Märkte und Guthaben.",
    ],
    "markets/apr-groups": [
      "Zinsgruppen",
      "Eine Zeile kann mehrere Jahreszinssätze zusammenfassen. Das ändert nur die Anzeige.",
      "Kleinere Schritte zeigen feinere Unterschiede. Aufklappen zeigt die Aufträge. Jeder Kredit behält Kreditgeber, Betrag, festen Zins und Laufzeit.",
    ],
    "lending/records": [
      "Zahlungen an Kreditgeber",
      "Bruttozinsen können bereits einbehaltene Zinsen enthalten.",
      "Frühere Verkäufer können Vorrang haben. Ansprüche können in Kredit- oder Sicherheitentoken bestehen und während eines Vorschusses unbeziffert sein. Die Beträge überschneiden sich teilweise. Gebühren, frühere Ansprüche und Vorschüsse beeinflussen die abrufbare Gutschrift in der Position.",
    ],
    "lending/buyers": [
      "Käufersuche",
      "Ein Käufer übernimmt die ganze Position. Die Kreditbedingungen bleiben gleich.",
      "Die Suche prüft seitenweise Angebote und finanzierte Regeln. Alternativ gelten Angebotsnummer oder Wallet und Regelnummer. Ein Kauf zahlt den genannten Preis, eine Übernahme die Restschuld. Für alle gilt dieselbe Mindestgutschrift. Nur der erste erfolgreiche Käufer erhält die Position.",
    ],
    "lending/listing": [
      "Verkaufszins und Ablauf",
      "Der Verkaufszins bestimmt den Preis für den Käufer. Der Kreditzins bleibt fest.",
      "Anzugeben sind Jahreszins und ganze Stunden bis höchstens zur Fälligkeit. Die Vorschau zeigt Mindestgutschrift im Tresor und übertragbare Einbehalte. Das Inserat sperrt Übertragungen und Freigaben. Nach meist fünf Minuten ist eine Stornierung möglich, falls der Verkauf nicht schon erfolgte.",
    ],
    "lending/advance": [
      "Vorschuss und Rückzahlung",
      "Der Vorschuss schafft eine eigene Schuld und sperrt den Verkauf bis zur Tilgung.",
      "Die Suche prüft zugelassene Regeln seitenweise am genannten Block. Ein neuer Betrag löscht die Treffer. Wallet und Nummer kennzeichnen die Regel. Die Gebühr mindert die Gutschrift. Zahlungen decken zuerst Vorschusszinsen und Kapital. Das Tresorlimit begrenzt die Tilgung.",
    ],
    "lending/instruction": [
      "Späteren Verkauf erlauben",
      "Jeder darf zu Ihren Bedingungen ohne erneute Unterschrift verkaufen.",
      "Eine Übernahme zahlt die Restschuld, ein anteiliger Verkauf genau den festgelegten Anteil bei Ausführung, auch wenn mehr möglich wäre. Zahlungen senken die Basis. Verzögerung und Dauer bestimmen die Gültigkeit. Die neue Anweisung ersetzt die alte. Ein Widerruf muss vor Ausführung bestätigt sein.",
    ],
    "borrowing/payment-source": [
      "Zahlungsquelle und Betrag",
      "Die Wallet braucht ggf. eine Freigabe. Für verfügbares Tresorguthaben können Wartezeiten gelten.",
      "Vollzahlung deckt den bei Ausführung fälligen Betrag. Bei Teilzahlung zählt die eingegebene Tilgung zuzüglich möglicher Zinsen und Verzugsgebühren. Reine Zinszahlungen über die Wallet lassen Kapital und Fälligkeit unverändert. Die Vorschau zeigt Quelle und Gesamtbetrag.",
    ],
    "borrowing/adjust": [
      "Sicherheit und Zielwert",
      "Der Gesundheitszielwert berechnet einen Entwurf zu aktuellen Preisen ohne Automatik.",
      "Aufstocken erhöht die Sicherheit. Teilzahlung tilgt Kapital und begleicht Zinsen. Freigabe verringert die Deckung und schreibt dem Tresor des Inhabers Mittel gut. Die Schätzwerte vor und nach Freigabe ändern sich mit Zeit und Kursen. Liquidation ist möglich.",
    ],
    "portfolio/extension": [
      "Verlängerungsbedingungen",
      "Im Zeitfenster müssen beide Seiten zustimmen und die Mittel ausreichen.",
      "Planmäßige Zinszahlungen schließen eine Verlängerung auch ohne Rückstand aus. Weitere Hindernisse können hinter der ersten Ablehnung liegen. Finanzierung und Gebührenlimit werden separat geprüft. Die Laufzeit beginnt bei Ausführung. Der neue Zins gilt für die Verlängerung. Das Limit betrifft nur deren Zusatzgebühr. Zinsen und Verzugskosten können hinzukommen.",
    ],
    "portfolio/settlement": [
      "Abrechnung nach der Nachfrist",
      "Eine Prüfung auf Ausfall löst keine Abrechnung aus. Eine bestätigte Transaktion kann ins Ersatzverfahren führen.",
      "Die Aufteilung dort zeigt Sicherheiten. Der Abruf des Kreditgebers kann die Rückzahlung beenden. Ein neuer Versuch tauscht ggf. in den Kredit-Token oder rechnet direkt in Sicherheiten ab. Der belegte Anspruch geht an den Tresor des Inhabers.",
    ],
    "borrowing/weighted": [
      "Gewichteter Jahreszins",
      "Jeder Zinssatz zählt im Verhältnis zum jeweiligen Kapital.",
      "Die Aufteilung zeigt Kreditgeber, Betrag, Zins und Laufzeit je Kredit. Gebühren und Laufzeitunterschiede fehlen im Mittelwert. Jeder Kredit behält seine Bedingungen.",
    ],
    "start/movements": [
      "Geldbewegungen",
      "Die Vorschau nennt Quelle, Betrag und Ziel jedes Schritts.",
      "Die Sprache ändert weder Beträge noch Adressen. Eine Freigabe setzt ein Ausgabenlimit, kann spätere Fehler überdauern und auch künftige Stücke einer Sammlung erfassen. Der Transfer kann separat erfolgen. Gebühren und Limits können sich vor der Wallet-Bestätigung ändern.",
    ],
    "markets/orders": [
      "Offene Aufträge",
      "Jede Ausführung eröffnet einen Kredit zu vereinbarten Bedingungen. Bei einer Frist zählen verbleibende volle Tage. Die Fälligkeit kann früher liegen.",
      "Wählen Sie einen Kreditwert für den direkt verfügbaren Betrag. Bei einem Betragsfilter entfallen reine Matching-Aufträge. Netzwerk und Paar filtern die Aufträge. Details zeigen Restbetrag und Bedingungen. Das Portfolio erlaubt auch nach Ablauf die Stornierung des Restes. Bestehende Kredite bleiben unverändert.",
    ],
    "markets/risks": [
      "Tokenprüfung und Risiken",
      "Prüfungen zeigen bekannte Probleme und Lücken. Fehlende Warnungen bestätigen keine Funktion.",
      "Tokenrisiken zeigt Prüfungen je Vertrag. Fehlende oder geänderte Preise und Transfersperren können Rückzahlung und Liquidation beeinflussen. Marktzugang gilt separat.",
    ],
    "markets/insights": [
      "Netzwerkstatistik",
      "Die indexierte Gesamtzahl kann die sichtbare Stichprobe übersteigen.",
      "Aufklappen zeigt Prüfzeit, Umfang, Beträge je Token und fehlende Daten.",
    ],
    "lending/exit": [
      "Optionen für Kreditgeber",
      "Der Verkauf überträgt die ganze Position. Ein Inserat wartet auf Käufer. Ein Vorschuss schafft eine neue Schuld.",
      "Vor Fälligkeit zeigt die Verwaltung Verkauf, Vorschuss und Verlängerung. Die Suche prüft Angebote und Regeln seitenweise. Eine Quelle oder bis zu acht Alternativen teilen eine Mindestgutschrift. Die erste Ausführung überträgt ggf. auch Einbehalte. Eine gültige Anweisung lässt andere zu Ihren Bedingungen verkaufen. Inserate sperren Übertragungen und Freigaben und können vor Stornierung ausgeführt werden. Ein vereinbarter Vorschuss beschränkt den Verkauf bis zur Tilgung.",
    ],
    "lending/instant": [
      "Sofortmarkt",
      "Passende automatische Kreditregeln finanzieren Kredite mit je einem Kreditgeber.",
      "Die Vorschau nennt Einzelbeträge und Bedingungen. Mittel und Eignung können sich vor Bestätigung ändern. Regeln bestimmen die künftige Verwendung des Guthabens.",
    ],
    "borrowing/refinance": [
      "Umschuldungsanfragen",
      "Die Anfrage beschreibt einen Ersatzkredit. Der laufende Kredit bleibt offen.",
      "Die Anfragenummer zeigt Kreditgebern Zins, Laufzeit und Sicherheit. Zahlungspflichten bleiben bis zur Ablösung bestehen.",
    ],
    "portfolio/deadlines": [
      "Fälligkeit und Nachfrist",
      "Das Netzwerk meldet gültige Fristen. Ab Fälligkeit können Verzugskosten anfallen.",
      "Die reguläre Rückzahlung muss bis Ende der Nachfrist bestätigt sein. Ausfälle können Fristen verschieben. Danach ist eine Ausfallabrechnung möglich. Weitere Sicherheiten bei aktivem Verzug eröffnen keine neue Zahlungsfrist und verhindern den Ausfall nicht. Das Ersatzverfahren hat eigene Regeln. Rückzahlungsbetrag und Gläubigeransprüche sind getrennt. Eine Prüfung auf Verkauf oder Vorschuss bestätigt weder Käufer noch Mittel.",
    ],
    "portfolio/overview": [
      "Portfoliobereiche",
      "Das gewählte Netzwerk bestimmt Positionen, Aufträge, Tresor und Automatik.",
      "Netzwerke zeigt indexierte Positionen übergreifend. Aktionen betreffen ein Netzwerk. Index und Transaktion können zeitversetzt erscheinen.",
    ],
    "portfolio/history": [
      "Kreditverlauf",
      "Bei zurückgezahlten Krediten können Erträge noch abrufbar sein.",
      "Einzelheiten zeigen Bedingungen und Ansprüche. Abruf und Auszahlung sind getrennte Vorgänge.",
    ],
    "portfolio/balances": [
      "Tresorbestand und Verfügbarkeit",
      "Die beiden Auszahlungszeilen teilen den Tresorbestand auf. Die Wallet zählt separat.",
      "Gesperrte Mittel können Sicherheiten, Aufträge, offene Zahlungen und bereite Mittel umfassen. Geschätzte Ansprüche folgen dem Inhaber und können sich überschneiden. Gleiche Beträge beweisen keine Identität. Die exakte Ansicht zeigt ungerundete Werte.",
    ],
    "settings/networks": [
      "Netzwerkauswahl",
      "Filtern ändert die Ansicht ohne Wallet-Wechsel.",
      "Einzelne oder mehrere Netzwerke lassen sich auswählen. Zurücksetzen zeigt alle. Wiederholen lädt nur das fehlende Netzwerk, Aktualisieren die ganze Auswahl. Vor einer Unterschrift kann die Wallet einen Wechsel anfordern.",
    ],
    "settings/preferences": [
      "App-Einstellungen",
      "Sprache und Darstellung betreffen die Ansicht. Kontoregeln und Marktzugang betreffen die verbundene Wallet.",
      "System folgt dem Gerätedesign. Manche Details und Signaturanfragen bleiben englisch. Kontoänderungen haben eine eigene Prüfung.",
    ],
    "settings/activity": [
      "Aktivitätsdaten",
      "Marktaktivität zeigt neue Kredite. Eigene Aktivität trennt Transaktionen je Netzwerk, offene Aktionen und frühere Änderungen.",
      "Die Suche umfasst geladene Einträge. Der Tab speichert bis zu 12 Kennungen je Wallet und Bereitstellung. Die Belegprüfung sendet nichts und kann dem Index voraus sein. Leeren storniert weder Vorgang noch Freigabe. Eine Transaktion kann mehrere Ereignisse enthalten. Der Abruf gibt reserviertes Guthaben im Tresor frei. Eine geänderte Erlaubnis oder der Eintrag zur ausführenden Person erhöht das Guthaben nicht. Nach einer Wallet-Wiederherstellung kann der Verlauf unvollständig sein.",
    ],
    "settings/changes": [
      "Kontoänderungen",
      "Die Einträge zeigen vergangene Änderungen an Rollen, Zugang und Rechten. Der Index kann nachlaufen.",
      "Der Punkt zeigt Änderungen der letzten 24 Stunden im Ausschnitt, die Zahl nur offene Aktionen. Rollen stehen zuerst. Beginn und Wiederherstellungsadresse können ersetzt oder widerrufen sein. Marktzugang und Kontoregeln zeigen gültige Einstellungen im Netzwerk.",
    ],
    "settings/alert-saves": [
      "Alarmregeln speichern",
      "Nur Änderungen für die angezeigte Wallet und das Netzwerk werden übermittelt. Speichern bestätigt keinen Versand.",
      "Bei aktiviertem Kontoschutz können Änderungen, die zu weniger Meldungen führen, später wirksam werden. Frühere Anfragen können noch ausstehen. Bei den Gesundheitsschwellen warten nur Senkungen. Die Frist beginnt mit der Benachrichtigung des Inhabers. Eine Ablehnung betrifft diesen Versuch. Ohne Bestätigung kann die Änderung schon gelten. Ein neuer Versuch klärt den früheren nicht. Der Entwurf bleibt ohne automatischen Neuversand erhalten.",
    ],
    "settings/channels": [
      "Telegram-Hinweise",
      "Die Verknüpfung gilt für Chat, Wallet und Netzwerk. Aktivierte Anfragen erfordern einzelne Signaturen. Browserhinweise sind getrennt und freiwillig.",
      "Nur @VaipakamBot sendet Nutzerhinweise, auch bei geschlossener Seite. Der private Link gilt zehn Minuten zum Start im privaten Chat. Die Verfügbarkeit des Dienstes wird ohne Signatur geprüft. Die Abfrage der Chatverknüpfung erfordert eine Wallet-Signatur.\nSatz mit 3 bis 32 Zeichen und optionales Emoji werden zusammen gesetzt. Sie dienen dem Wiedererkennen, belegen aber keine Echtheit. Bei Schlüsseln gilt der Satz netzübergreifend, bei Vertragskonten pro Netzwerk.\nTelegram und Push teilen Einstellungen je Netzwerk. Beibehalten liest keine Werte. Gesundheitsgrenzen müssen absteigen und über 1 liegen. Erinnerungen umfassen das Nachfristende. Standard meldet Abflüsse nur bei geschützten Konten. Aus stoppt auch Delegations- und Tresorcodehinweise. Die Vorschau zeigt Signaturwerte. Dienstannahme bestätigt keinen Empfang.",
    ],
    "start/overview": [
      "So funktioniert Vaipakam",
      "Jeder Kredit hat einen Kreditgeber, einen Kreditnehmer, einen festen Jahreszins und eine vereinbarte Laufzeit.",
      "Start zeigt bis zu zehn direkte Treffer nach Jahreszins. Das Datum filtert Fälligkeiten und schließt frühere Zahlungen nicht aus. Märkte bietet kombinierte Kredite und automatische Vergabe. Auf der Startseite sind Kredite und Miete ohne Verbindung sichtbar. Jeder Markt gehört zu einem Netzwerk. Aktionen erfordern eine Wallet. Das Portfolio startet mit Positionen. Aufträge umfasst private Angebote und Umschuldung. Der Tresor zeigt Guthaben, Freigaben und Reserven. Automatische Vergabe zeigt Erträge. Verlauf und Netzwerke zeigen frühere Kredite und indexierte Positionen.",
    ],
    "start/wallet": [
      "Wallet und Netzwerk",
      "Die Verbindung erkennt Positionen ohne Ausgabenfreigabe.",
      "Das Wallet-Menü wird beim Öffnen geladen. Dafür ist keine Signatur nötig. Märkte und Aufträge teilen den lokalen Filter. Ein Markt wählt sein Netzwerk. Portfolioaktionen verwenden ein Netzwerk. Netzwerke und Aktivität filtern unabhängig. Filter wechseln keine Wallet. Über die Adresse lässt sich wechseln oder trennen. Aktionen erfordern geprüftes Konto und Netzwerk. Einstellungen umfassen Zugang, Sprache und Design. Guthaben sind je Netzwerk getrennt. Während des Ladens lässt sich das Öffnen mit dem × in der Kopfzeile oder mit Esc abbrechen. Eingaben bleiben erhalten. Bereits übermittelte Anfragen werden in der Wallet bearbeitet.",
    ],
    "markets/explore": [
      "Märkte entdecken",
      "Der Kredit-Token steht vor der Sicherheit. Die Startseite zeigt bis zu vier Paare nach offenen Aufträgen.",
      "Filter betreffen Netzwerk und Token. Merkliste und Sortierung bleiben im Browser, zuletzt geöffnete Märkte im Tab. Der angebotene Jahreszins kann je Betrag, Datum und Wallet abweichen. Neue Kredite sind nach Eröffnung sortiert und verlinken Netzwerk und Markt.",
    ],
    "markets/order-book": [
      "Orderbuch",
      "Angebote fallen zum niedrigsten Zins. Gesuche starten beim höchsten. Direkte Summen wachsen von der Mitte nach außen.",
      "Zinsauswahl kopiert den Wert. Seitenwechsel löscht Beträge. Aufklappen zeigt Bedingungen und genaue Zinssätze. Das Datum filtert beide Seiten. Jede direkte Ausführung ergibt einen Kredit. Die separate automatische Schätzung kann eigene Regeln enthalten.",
    ],
    "markets/rate-gap": [
      "Zinsabstand",
      "Niedrigster Angebotszins abzüglich höchstem Gesuchszins in Prozentpunkten. Beide Seiten benötigen direkte Aufträge.",
      "Gruppierung und automatische Schätzung ändern den Abstand nicht. Trotz passender Zinsen können Laufzeit, Beträge, Sicherheiten, Rechte oder Verfügbarkeit abweichen. Einzelbedingungen gelten weiterhin.",
    ],
    "markets/interest": [
      "Fester Jahreszins",
      "Zinsen hängen von Kapital, Laufzeit und Berechnung ab. Der Jahreszins gilt für ein Jahr.",
      "Zeitanteilig zählt nur die Nutzung. Volle Laufzeitzinsen können auch bei früher Tilgung gelten. Der Mittelwert gewichtet nach Kapital. Historische Zinsen betreffen frühere Kredite.",
    ],
    "lending/offers": [
      "Einmalige Angebote",
      "Kreditgeber können Gesuche annehmen oder Bedingungen veröffentlichen.",
      "Verleihen zeigt Markt, Kapital, Sicherheit, Zins und Laufzeit. Ein Auftrag kann offen bleiben. Stornierung des Rests lässt Kredite und Freigaben bestehen. Startseite und Märkte vergleichen bis zu drei Anfragen für den Gesamtbetrag. Jede muss den Mindestzins erfüllen. Einzeln prüfen. Es wird nichts reserviert.",
    ],
    "lending/auto-lend": [
      "Automatische Kreditvergabe",
      "Jede Regel belegt einen Platz. Regeln desselben Tokens greifen auf Ihr Verleihguthaben im Netzwerk zu.",
      "Verleihen zeigt Mindestzins, Kredit- oder Gesamtlimit, Laufzeit und Sicherheit. Guthaben erhöhen erfordert eine Tresorsignatur und ändert keine Regel. Wiederanlage steuert je Regel die erneute Vergabe. Stoppen beendet laufende Kredite nicht.",
    ],
    "lending/reinvestment": [
      "Wiederanlage",
      "Zahlungen können während oder nach dem Kredit ins Verleihguthaben zurückfließen.",
      "Die Regel enthält die Erlaubnis. Eine Netzwerkprüfung kann Zahlungen überspringen. Rückfluss und neuer Kredit sind getrennte Aktivitätseinträge.",
    ],
    "borrowing/routes": [
      "Kreditwege vergleichen",
      "Einzelne Angebote werden getrennt geprüft. Ein direkter Kreditweg deckt den gesamten Betrag mit einem bis drei Krediten. Auch ein Angebot, das allein nicht ausreicht, kann dazugehören.",
      routingGuide('de', "Die Suche vergleicht geprüfte Wege. Jeder Teil hat Kreditgeber, Zins, Sicherheit, Fälligkeit, geschätzte Zinsen und Gebühren. Bei gemeinsamer Ausführung scheitert alles zusammen. Bei Einzelbestätigungen können frühere Kredite bestehen bleiben.\n" + marketLabels.on.de + ' ' + marketLabels.fixed.de),
    ],
    "borrowing/loan-to-value": [
      "Sicherheit und Liquidation",
      "Der Beleihungsgrad vergleicht Kredit und Sicherheitenwert. Kurse können ihn ändern.",
      "Kreditnehmer setzen Mindestschwelle und Höchstabschlag. Außerhalb der Grenzen erfolgt keine Eröffnung. Null schließt Abschläge aus. Unter Gesundheitswert 1 kann ein Verkauf die Schuld decken. Der Rest geht zum Tresor. Scheitert der Verkauf, kann die ganze Sicherheit an den Kreditgeber gehen.",
    ],
    "borrowing/repay-all": [
      "Alle Teile zurückzahlen",
      "Eine Transaktion zahlt die aufgeführten Kredite. Ein Fehler macht die gesamte Zahlung rückgängig.",
      "Das Portfolio zeigt Einzelbeträge und Summe. Wallet-Freigaben sind separat. Spätere Kredite brauchen eine neue Zahlung. Einzeltilgung bleibt möglich.",
    ],
    "borrowing/conversion": [
      "Zahlung per Tausch",
      "Der Tausch beschafft den geschuldeten Token. Ein Sicherheitenverkauf nutzt gebundene Mittel.",
      "Die Optionen zeigen maximalen Einsatz, Mindesterlös und Rückzahlung. Kurse können sich ändern. Scheitert der Verkauf, bleibt die Schuld offen.",
    ],
    "borrowing/repayment": [
      "Tilgung und Umschuldung",
      "Nach vollständiger Tilgung kann der Inhaber der Kreditnehmerposition die übrige Sicherheit abrufen. Teilzahlung lässt die Frist bestehen.",
      "Übernahme per Anfragenummer prüfen. Kredit und Sicherheit müssen übereinstimmen, bei ERC-1155 auch die ID und mindestens die Stückzahl. Nur Lesezugriff. Die Verwaltung zeigt Quelle, Betrag und Freigabelimit. Nach Fälligkeit stehen Zinsen und Verzugskosten zusammen. Bedingungen und Automatik haben eigene Optionen. Sammelzahlung gilt für gelistete Kredite. Umschuldung löst die Schuld mit einem separat geprüften Kredit ab.",
    ],
    "nfts/renting": [
      "NFT-Miete",
      "Die Miete überträgt zeitweise Nutzungsrechte, kein Eigentum.",
      "Die Prüfung kontrolliert Tagespreis und Zulässigkeit der Annahme. Angebote stellen ein NFT bereit, Gesuche fragen es an. Jeder Auftrag nennt Sammlung, Token-ID und Menge. Der Tagespreis gilt für alle Einheiten. Der Eigentümer reserviert das NFT. Der Mieter zahlt die Miete samt Rücklage für Verzug voraus. Freigabe und Beginn sind getrennt.\nDer Tresor des Eigentümers erfasst die Nutzung. Eine kompatible ERC-721-Sammlung kann den Mieter ebenfalls eintragen. Andere Apps erkennen das Recht eventuell nicht. Das Portfolio zeigt das Nutzungsende. Eine Pause kann die Abrechnung verschieben, ohne die Nutzung zu verlängern.\nDie Tagesmiete wird vom Guthaben abgezogen. Bei früher Rückgabe zählt jeder angefangene Tag, außer bei voller Laufzeitberechnung. Restmiete und übrige Rücklage werden separat abgerufen. Bei Ausfall entfällt die Erstattung. Jeder Inhaber erhält seine Ansprüche in seinem Tresor.",
    ],
    "nfts/collateral": [
      "NFT als Sicherheit",
      "Sammlung und Nummer kennzeichnen das NFT für den Kredit.",
      "Suche nach Sammlung, Adresse oder Token-ID. Der Kreditnehmer fragt mUSDC an, der Kreditgeber bietet sie für genau dieses NFT an. Ein Auftrag umfasst alle Einheiten bei festem Jahreszins und fester Laufzeit. Der Betrag bei Fälligkeit umfasst Kapital und Zinsen. Gebühren stehen separat. Ein ERC-721-Auftrag umfasst immer genau ein NFT. Bei abweichender Mengenangabe zeigt die Übersicht den Wert, der unverändert signiert wird. Für ERC-1155 zeigt das Portfolio die bestätigte Stückzahl der Position. Eine fehlende Angabe bedeutet nicht null.\nBeim Einstellen wird das NFT oder der mUSDC-Betrag im eigenen Tresor reserviert. Eine ERC-721-Freigabe gilt für einen Token. Eine ERC-1155-Betreiberfreigabe kann alle jetzigen und künftigen Einheiten der Sammlung umfassen. Die Freigabe allein eröffnet keinen Kredit.\nDas Portfolio zeigt die Rückzahlung aus der Wallet des Kreditnehmers, Fälligkeit und Nachfrist. Bei Ausfall nach der Nachfrist können alle Einheiten an den Kreditgeber gehen. Jeder Inhaber fordert seinen Anteil für den eigenen Tresor an. Auszahlungen sind separat."
    ],
    "portfolio/vault": [
      "Ihr Tresor",
      "Wallet und Tresor haben getrennte Guthaben. Gebundene Mittel sind eingeschränkt.",
      "Nur bekannte Nullsalden werden ausgeblendet. Abrufen schreibt dem Tresor gut. Auszahlung überträgt zur Wallet und kann Wartezeit oder Freigabe erfordern. Beträge können sich überschneiden.",
    ],
    "portfolio/interest": [
      "Zinserträge",
      "Erworbene Zinsen können Einbehalte enthalten und sich mit dem 30-Tage-Auszug überschneiden.",
      "Automatische Vergabe zeigt den Zeitraum. Bruttobeträge gelten vor Abzügen. Kapital und Zinsen können zurückfließen. Fehlende Zuordnungen können die Summe verhindern.",
    ],
    "portfolio/claims": [
      "Positionen und Ansprüche",
      "Das NFT kennzeichnet den jeweiligen Inhaber. Der Abruf schreibt seinem Tresor zugewiesene Mittel gut.",
      "Das Portfolio zeigt Kredite, Token und Ziele. Auszahlungen werden danach einzeln geprüft. Wartende oder abgelehnte Auszahlungen ändern die Gutschrift nicht. Offene Zahlungen zeigen Freigabezeiten. Beide Seiten erlauben den automatischen Abruf getrennt. Die Erlaubnis allein bestätigt weder einen Versuch noch eine Zahlung.",
    ],
    "automation/reserves": [
      "Reserven und Zahlungen",
      "Eine Reserve bindet Mittel für einen oder mehrere Kredite derselben Finanzierung.",
      "Automatisieren zeigt Zahlung, Sicherheit, Beträge und Fehlbedarf. Auffüllen tilgt nichts und erhöht keine Sicherheit. Restmittel sind nach den Regeln freigebbar.",
    ],
    "automation/top-ups": [
      "Automatisch aufstocken",
      "Eine Daueranweisung kann verfügbare Mittel bei erfüllten Bedingungen als Sicherheit binden.",
      "Automatisieren zeigt Auslöser, Reserve und Limits. Aufstockungen können ausfallen oder zu spät kommen. Liquidation kann die Sicherheit kosten.",
    ],
    "automation/renewal": [
      "Verlängerung",
      "Eine Verlängerung erfordert kompatible Bedingungen und Berechtigungen.",
      "Automatisieren zeigt Limits. Bis zur Bestätigung gilt die bisherige Fälligkeit.",
    ],
    "automation/status": [
      "Netzwerkprüfung und Preise",
      "Eine Prüfung des Netzwerks bestätigt keine Aktion für einen einzelnen Kredit.",
      "Manche Zuordnungen benötigen Preise der letzten zwei vollen UTC-Stunden. Erneute Prüfung aktualisiert den Stand. Mittel, Rechte und Gebühren zählen ebenfalls. Der Beleg weist die Aktion aus.",
    ],
    "settings/risk-tiers": [
      "Risikostufen und strenger Modus",
      "Zugangsregeln bestimmen zulässige Bedingungen und Paare.",
      "Marktzugang zeigt betroffene Werte, Umfang und Wartezeit. Zustimmung pro Paar ist separat. Die Erlaubnis sagt nichts über den Wert aus. Wenn die Einstellungen fehlen, prüfe Wallet und Netzwerk und aktualisiere den Zugriff.",
    ],
    "settings/withdrawals": [
      "Auszahlungsregeln",
      "Kontoregeln können Auszahlungen begrenzen oder verzögern.",
      "Die Kontoeinstellungen zeigen die aktive Wiederherstellungsadresse und ausstehende Änderungen. Die Ersatzwallet signiert einen Nachweis für die ursprüngliche Wallet. Der Inhaber prüft die Adresse. Solange die Adresse aussteht, kann die Auszahlungsfrist aktiviert werden, die Adresse kann aber noch kein Geld erhalten. Anträge bei Verlust brauchen eine eigene Erlaubnis. Entsperren, Verkürzen oder Abschalten der Frist erfordert nach der Wartezeit eine weitere Transaktion. Eine endgültige Wiederherstellung sperrt das Konto und kann verfügbare Beträge an die aktive Adresse übertragen.",
    ],
    "settings/alerts": [
      "Hinweise und Aktivität",
      "Die Glocke zeigt offene Aufgaben. Eigene Vorgänge können später erscheinen.",
      "Indexierte Fristen können andere Netzwerke einschließen. Marktaktivität sortiert nach Eröffnung. Die Suche umfasst geladene Einträge je Netzwerk. Neuladen oder Netzwerkwechsel löscht vorläufige Belege vor Indexierung. Browserhinweise brauchen Erlaubnis und aktiven Tab. Annahme bestätigt keinen Empfang.",
    ],
    "private/offers": [
      "Angebote an ausgewählte Wallets",
      "Ein signiertes Angebot kann die Annahme beschränken. Jeder mit Link sieht die Bedingungen.",
      "Empfänger, Laufzeit und Betrag gelten je Angebot. Jedes kann einzeln ausgeführt werden. Link löschen storniert kein Angebot im Netzwerk.",
    ],
    "private/lists": [
      "Kontakte und Wallet-Listen",
      "Lokale Namen und Adressen sind durchsuchbar. Löschen ändert signierte Listen und Angebote nicht.",
      "Import zeigt Unterzeichner, Adressen und Änderungen. Namen sind Vorschläge für Empfänger. Kontaktänderungen lassen bestehende Angebote unverändert.",
    ],
  },
} satisfies GuideCopy
