# Wie die Plattform jeden Token behandelt

Diese Seite richtet sich an Teams hinter einem Token oder einer Sammlung. Sie sagt, was die Plattform über einen Vermögenswert liest, was jede Messung entscheidet und was die Plattform für ein Projekt nie tut. Sie gibt keinen Rat zu Preisgestaltung, Token-Verkäufen oder Belohnungen.

## Es gibt keine Listung

<!-- claim:open-to-any-token -->
Es gibt nichts zu beantragen. Eine Kreditgeberin oder ein Kreditnehmer kann jeden ERC-20-Token, jedes ERC-721-Objekt und jedes ERC-1155-Objekt in einem Angebot nennen, und die Plattform liest über jeden Vermögenswert dieselben Fakten, von der Chain, in dem Moment, in dem ein Schritt sie braucht. Kein Formular, keine Gebühr, keine Abstimmung und keine Prüfung bringt einen Token auf die Plattform, und nichts davon nimmt ihn herunter.

<!-- claim:asset-pause -->
Die Pausenschlüssel der Plattform können neue Angebote und neue Darlehen in einem Vermögenswert stoppen. Solange die Pause gilt, bleiben Rückzahlung, das Nachschießen von Sicherheiten, Liquidation, Ausfall und das Abholen von Ansprüchen offen. Schritte, die Sicherheiten aus einem Darlehen abziehen oder eine neue Partei oder eine neue Laufzeit hinzubringen, warten, bis die Pause aufgehoben ist: der Verkauf einer Kreditgeberposition, ein Vorschuss darauf, die Übergabe eines Darlehens an eine neue Kreditnehmerin oder einen neuen Kreditnehmer, die Verlängerung eines Darlehens an Ort und Stelle und das Abheben überschüssiger Sicherheiten. Jede Pause und jede Aufhebung wird auf der Chain festgehalten, wo jede Person sie lesen kann.

## Die drei Messungen

<!-- claim:price-guard -->
**Preis.** Die Plattform liest den Preis eines Vermögenswerts über ihren Preiswächter, aus den Preis-Feeds dieses Netzwerks. Wenn der Wächter keinen Preis geben kann, dem er vertraut, etwa weil ein Feed veraltet ist oder seine Quellen voneinander abweichen, wird der Schritt, der den Preis brauchte, abgelehnt, und nichts bewegt sich.

<!-- claim:depth-tiers -->
**Tiefe.** Die Plattform fragt, wie weit unter diesem Preis ein Verkauf einer festgelegten Größe an den Börsen desselben Netzwerks ausgeführt würde. Sie fragt bei einer kleinen Mindestgröße und bei drei größeren Größen. Ein Vermögenswert mit einem Preis, der bei der Mindestgröße besteht, ist liquide. Besteht er auch bei der nächsten Größe, erhält er die erste Stufe, dann die zweite, dann die dritte. Das Bestehen bei einer größeren Größe gleicht ein Scheitern bei einer kleineren nie aus, und kein anderes Netzwerk wird gefragt.

<!-- claim:keeper-confirmation -->
**Bestätigung.** Die Stufe, die ein neues Darlehen verwendet, ist die niedrigere aus der Stufe, die die Chain misst, und der Stufe, die der Keeper der Plattform aus seinen eigenen Prüfungen bestätigt hat. Bis der Keeper mehr bestätigt, steht ein Vermögenswert höchstens auf der ersten Stufe. Die Bestätigung kann einen Vermögenswert nur unter dem halten, was die Chain misst. Niemand kann ihn darüber heben: nicht das Team der Plattform, nicht der Keeper und nicht das Projekt.

## Drei getrennte Antworten

Die Plattform beantwortet drei Fragen zu einem Vermögenswert und hält sie auseinander.

<!-- claim:unpriced-worth -->
**Was er wert ist.** Ein liquider Vermögenswert wird zum Preis des Wächters bewertet. Ein Vermögenswert, der nicht liquide ist, ist für jede Risikokennzahl nichts wert, wofür er anderswo auch gehandelt wird.

<!-- claim:tier-caps -->
**Mit welcher Grenze ein Darlehen darauf beginnt.** Ein neues Darlehen gegen einen liquiden Vermögenswert beginnt bei oder unter einer Obergrenze für sein Beleihungsverhältnis, und die Obergrenze richtet sich nach der Stufe der Sicherheit. Die Stufen-Obergrenzen sind eine Einstellung des Netzwerks. Solange sie eingeschaltet sind, hat ein liquider Vermögenswert, dessen Tiefe keine Stufe erreicht hat, eine Obergrenze von null und kann daher kein neues Darlehen besichern.

<!-- claim:vault-access -->
**Welche Vaults ihn verwenden dürfen.** Jede Vault-Inhaberin und jeder Vault-Inhaber wählt, mit welcher Art von Vermögenswert der eigene Vault umgehen darf. Jeder Vault kann zu Beginn nur die tiefsten Vermögenswerte verwenden: die dritte Stufe, die Vermögenswerte, in die der Tiefentest verkauft, und die Münze des Netzwerks in ihrer verpackten Form. Die Inhaberin oder der Inhaber kann die Einstellung auf jeden liquiden Vermögenswert mit einer Stufe erweitern oder auf eine eigene Einstellung, die jedes Paar mit einem nicht liquiden Vermögenswert einzeln nennt. Eine Erweiterung wirkt erst nach einer Wartezeit, die das Netzwerk festlegt, und eine Einschränkung wirkt sofort. Diese Vault-Einstellungen sind ein Netzwerkschalter, das Zugangstor. Solange das Tor eines Netzwerks aus ist, darf jeder Vault jeden Vermögenswert nutzen, und die Einstellung hat keine Wirkung.

## Ein Vermögenswert, der nicht liquide ist

<!-- claim:unpriced-loans -->
Ein Vermögenswert, der nicht liquide ist, kann trotzdem verliehen oder als Sicherheit gestellt werden, aber nur dort, wo beide Parteien ihn in ihrer Vereinbarung als nicht liquide genannt haben und der Vault jeder Partei die eigene Einstellung für dieses Paar hat. Die eigene Einstellung wird nur verlangt, solange das Zugangstor des Netzwerks an ist. Ein solches Darlehen hat kein Beleihungsverhältnis und keinen Gesundheitsfaktor, und kein Preis kann es liquidieren. Wenn die Kreditnehmerin oder der Kreditnehmer ausfällt, geht die gesamte Sicherheit an die Kreditgeberseite, was immer sie auf einem Markt wert ist. Die Kreditgeberseite kann viel weniger zurückerhalten, als verliehen wurde, und beide Parteien stimmen genau dem zu.

<!-- claim:rentals -->
Ein ERC-721- oder ERC-1155-Objekt ist nie liquide, welchen Markt es auch hat. Es kann auch vermietet werden: Die Eigentümerin oder der Eigentümer bietet es an, eine Mieterin oder ein Mieter mietet es für eine Laufzeit, und das Objekt bleibt im Vault der Eigentümerseite, wobei die Mieterseite bis zum Ende der Laufzeit als Nutzerin oder Nutzer eingetragen ist.

## Was die Plattform für ein Projekt nie tut

- Sie listet, prüft, bewertet, bewirbt oder empfiehlt nie einen Token oder ein Projekt.
- Sie verlangt nie Geld von einem Projekt, damit es nutzbar ist, und verkauft keinen schnelleren Weg zu einer Stufe.
- Sie hebt nie auf Anfrage eine Stufe an. Eine Stufe ergibt sich aus den obigen Messungen, auf der Chain.
- Sie gibt keinen Rat zu Preisgestaltung, Token-Verkäufen oder Belohnungen und macht keine Aussage über die Nachfrage nach irgendeinem Vermögenswert.
