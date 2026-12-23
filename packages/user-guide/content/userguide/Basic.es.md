# Vaipakam — Guía del usuario (Modo básico)

Explicaciones cercanas y en lenguaje sencillo de cada tarjeta de la
aplicación. Cada sección corresponde a un icono de información `(i)`
junto al título de una tarjeta.

> **Estás leyendo la versión Básica.** Corresponde al modo **Básico**
> de la app (la vista más sencilla, con menos controles y valores
> predeterminados más seguros). Para un recorrido más técnico y
> detallado, cambia la app al modo **Avanzado** — abre Configuración
> (icono del engranaje en la esquina superior derecha) → **Modo** →
> **Avanzado**. Los enlaces "Aprender más" (i) dentro de la app
> abrirán entonces la guía Avanzada.

---

<a id="chapter.dashboard"></a>

## Dashboard

<a id="dashboard.your-vault"></a>

### Tu Vault

Piensa en tu **vault** como tu bóveda privada dentro de Vaipakam. Es
un pequeño contrato que sólo tú controlas. Siempre que participes en
un préstamo —ya sea aportando colateral o prestando un activo— los
activos pasan de tu billetera a esta bóveda. Nunca se mezclan con el
dinero de nadie más. Cuando el préstamo termina, los reclamas de
vuelta directamente.

No tienes que "crear" un vault tú mismo; la app lo crea la primera
vez que lo necesites. Una vez que existe, queda como tu hogar
dedicado en esta cadena.

<a id="dashboard.your-loans"></a>

### Tus préstamos

Cada préstamo en el que participas en esta cadena aparece aquí —ya
seas el prestamista (quien aporta el activo a prestar) o el
prestatario (quien lo recibió). Cada fila es una posición. Si haces
clic obtienes la imagen completa: qué tan saludable está el préstamo,
qué hay bloqueado como colateral, cuánto interés se ha acumulado, y
los botones para repagar, reclamar o liquidar cuando llegue el
momento.

Si un préstamo abarca dos roles (prestaste en uno, pediste prestado
en otro), ambos aparecen —mismo lugar, filas distintas.

<a id="dashboard.vpfi-panel"></a>

### VPFI en esta cadena

**VPFI** es el token propio del protocolo. Tener algo en tu vault te
da un descuento sobre las comisiones del protocolo. Esta tarjeta te
dice, en la cadena a la que estás conectado:

- Cuánto VPFI tienes en tu billetera ahora mismo.
- Cuánto está en tu vault (lo que cuenta para tu tier de descuento).
- Qué proporción del suministro total de VPFI tienes.
- Cuánto VPFI queda por mintear en total (el protocolo tiene un
  tope rígido).

Vaipakam corre en varias cadenas. Una de ellas (Base) es la cadena
**canónica** donde se mintea el nuevo VPFI; las demás son
**espejos** que mantienen copias sincronizadas vía un puente
cross-chain. Desde tu punto de vista no tienes que pensar en eso —el
saldo que ves es real en cualquier cadena en la que estés.

<a id="dashboard.fee-discount-consent"></a>

### Consentimiento de descuento en comisiones

Vaipakam puede darte un descuento sobre las comisiones del
protocolo según el VPFI que mantienes en vault. Para un prestatario
el descuento es simplemente una Loan Initiation Fee más baja,
cobrada en el propio activo del préstamo cuando este empieza — no se
gasta VPFI en ello. Este interruptor es el "sí, hazlo". Sólo lo
activas una vez.

Cuán grande es el descuento depende de cuánto VPFI mantienes en
vault:

- **Tier 1** — `{liveValue:tier1Min}` VPFI o más → `{liveValue:tier1DiscountBps}`% de descuento
- **Tier 2** — `{liveValue:tier2Min}` VPFI o más → `{liveValue:tier2DiscountBps}`% de descuento
- **Tier 3** — `{liveValue:tier3Min}` VPFI o más → `{liveValue:tier3DiscountBps}`% de descuento
- **Tier 4** — más de `{liveValue:tier4Min}` VPFI → `{liveValue:tier4DiscountBps}`% de descuento

Puedes apagar el interruptor en cualquier momento. Si retiras VPFI
del vault, tu tier baja en tiempo real.

> **Nota sobre el gas de la red blockchain.** El descuento anterior
> se aplica a las **comisiones del protocolo** de Vaipakam (Comisión
> sobre Rendimiento, Comisión de Iniciación del Préstamo). La pequeña
> **comisión de gas** que requiere cada acción on-chain — pagada a
> los validadores de la blockchain al crear una oferta, aceptar,
> repagar, reclamar, etc. — es un cargo separado que va a la red, no
> a Vaipakam. El protocolo no puede descontarla porque nunca la
> recibe.

<a id="dashboard.rewards-summary"></a>

### Tus recompensas VPFI

Esta tarjeta reúne en un solo lugar cada recompensa VPFI que
has ganado del protocolo. El número grande en la parte superior
es el total combinado — lo que ya has reclamado más lo que
está esperando ser reclamado.

Las recompensas provienen de la **interacción con la
plataforma** — ganas un poco cada día por cada préstamo en el
que participes, en cualquier lado. Pagado en VPFI en la cadena
en la que estás, sin puente.

La fila tiene una pequeña flecha de chevron a la derecha. Haz
clic en ella para saltar directamente a la tarjeta de
reclamación completa en el Claim Center.

Si aún no has ganado nada, la tarjeta se renderiza igualmente
con *Total ganado: 0 VPFI* más una pista sobre cómo empezar.
No has hecho nada mal — simplemente no hay historial que
mostrar.


---

<a id="chapter.offer-book"></a>

## Libro de ofertas

<a id="offer-book.filters"></a>

### Filtros

Las listas de mercado pueden ser largas. Los filtros las acotan por
qué activo está en el préstamo, si es una oferta de prestamista o de
prestatario, y algunos otros parámetros. Tus propias ofertas activas
siempre permanecen visibles en la parte superior de la página —los
filtros sólo afectan lo que otras personas te muestran.

<a id="offer-book.your-active-offers"></a>

### Tus ofertas activas

Ofertas que **tú** publicaste y que nadie ha aceptado todavía.
Mientras una oferta está aquí puedes cancelarla sin coste. Una vez
que alguien acepta, la posición se convierte en un préstamo real y
pasa a "Tus préstamos" en el Dashboard.

<a id="offer-book.lender-offers"></a>

### Ofertas de prestamistas

Publicaciones de personas que ofrecen prestar. Cada una dice:
"Prestaré X unidades del activo Y al Z% de interés durante D días, a
cambio de esta cantidad de colateral".

Un prestatario que acepta una de estas se convierte en el
prestatario-de-registro del préstamo: el colateral del prestatario
queda bloqueado en vault, el activo principal llega a la billetera
del prestatario, y los intereses se acumulan hasta que el prestatario
repaga.

El protocolo impone una regla de seguridad por el lado del
prestatario en el momento de aceptar: el colateral debe valer al
menos 1.5× el préstamo. (Ese número se llama **Health Factor 1.5**.)
Si el colateral del prestatario no alcanza, el préstamo no se inicia.

<a id="offer-book.borrower-offers"></a>

### Ofertas de prestatarios

Publicaciones de prestatarios que ya bloquearon su colateral y están
esperando a alguien que financie el préstamo.

Un prestamista que acepta una de estas financia el préstamo: el
activo del prestamista va al prestatario, el prestamista se convierte
en el prestamista-de-registro, y gana intereses a la tasa de la
oferta durante toda la duración. Una pequeña porción (`{liveValue:treasuryFeeBps}`%) de los
intereses va a la tesorería del protocolo en el momento de la
liquidación.
Esa tasa queda fijada al crear el préstamo, así que un cambio posterior
de la comisión del protocolo deja un préstamo ya abierto con la tasa con
la que empezó.

---

<a id="chapter.create-offer"></a>

## Crear oferta

<a id="create-offer.offer-type"></a>

### Tipo de oferta

Elige un lado:

- **Prestamista** — el prestamista aporta un activo y gana intereses
  mientras el préstamo está vigente.
- **Prestatario** — el prestatario bloquea colateral y solicita otro
  activo a cambio.

Existe una sub-opción de **Alquiler** para NFTs "alquilables" (una
clase especial de NFT que puede ser delegada temporalmente). Los
alquileres no prestan dinero —el NFT mismo se alquila por una tarifa
diaria.

<a id="create-offer.lending-asset"></a>

### Activo prestado

El activo y la cantidad en juego, además de la tasa de interés (APR
en %) y la duración en días. La tasa se fija cuando se publica la
oferta; nadie puede cambiarla después. Tras finalizar la duración se
aplica una breve ventana de gracia —si el prestatario no ha repagado
para entonces, el préstamo puede entrar en default y se activa la
reclamación de colateral del prestamista.

<a id="create-offer.lending-asset:lender"></a>

#### Si eres el prestamista

El activo principal y el monto que estás dispuesto a ofrecer, además
de la tasa de interés (APR en %) y la duración en días. La tasa se
fija al momento de la oferta; la duración determina la ventana de
gracia antes de que el préstamo pueda entrar en default.

<a id="create-offer.lending-asset:borrower"></a>

#### Si eres el prestatario

El activo principal y el monto que quieres recibir del prestamista,
además de la tasa de interés (APR en %) y la duración en días. La
tasa se fija al momento de la oferta; la duración determina la
ventana de gracia antes de que el préstamo pueda entrar en default.

<a id="create-offer.nft-details"></a>

### Detalles del NFT

Para una oferta de alquiler, esta tarjeta fija la tarifa diaria de
alquiler. El arrendatario paga el coste total del alquiler por
adelantado al aceptar, más un pequeño buffer del 5% por si la
operación se alarga un poco. El NFT mismo permanece en vault durante
todo el tiempo —el arrendatario tiene derecho a usarlo pero no puede
moverlo.

<a id="create-offer.collateral"></a>

### Colateral

Lo que se bloquea para asegurar el préstamo. Dos variantes:

- **Líquido** — un token reconocido con un feed de precio en vivo
  (Chainlink + un pool on-chain con suficiente profundidad). El
  protocolo puede valorarlo en tiempo real y liquidar la posición
  automáticamente si el precio se mueve en contra del préstamo.
- **Ilíquido** — NFTs, o tokens sin feed de precio. El protocolo no
  puede valorarlos, así que en default el prestamista simplemente se
  queda con todo el colateral. Tanto el prestamista como el
  prestatario deben marcar una casilla aceptando esto antes de que
  pueda hacerse la oferta.

<a id="create-offer.collateral:lender"></a>

#### Si eres el prestamista

Cuánto quieres que el prestatario bloquee para asegurar el préstamo.
Los ERC-20 líquidos (feed de Chainlink + ≥$1M de profundidad en pool
v3) entran en la matemática de LTV/HF; los ERC-20 ilíquidos y los
NFTs no tienen valoración on-chain y requieren que ambas partes
consientan a un escenario de colateral-completo-en-default.

<a id="create-offer.collateral:borrower"></a>

#### Si eres el prestatario

Cuánto estás dispuesto a bloquear para asegurar el préstamo. Los
ERC-20 líquidos (feed de Chainlink + ≥$1M de profundidad en pool v3)
entran en la matemática de LTV/HF; los ERC-20 ilíquidos y los NFTs no
tienen valoración on-chain y requieren que ambas partes consientan a
un escenario de colateral-completo-en-default.

<a id="create-offer.risk-disclosures"></a>

### Divulgaciones de riesgo

Prestar y pedir prestado en Vaipakam conlleva riesgo real. Antes de
firmar una oferta, esta tarjeta pide un reconocimiento explícito de
la parte que firma. Los riesgos a continuación aplican a ambos lados;
las pestañas específicas por rol resaltan en qué dirección suele
golpear cada uno.

Vaipakam es no-custodial. No hay servicio de soporte que pueda
revertir una transacción ya enviada. Léelos con atención antes de
firmar.

<a id="create-offer.risk-disclosures:lender"></a>

#### Si eres el prestamista

- **Riesgo de smart contract** — los contratos son código inmutable;
  un bug desconocido podría afectar fondos.
- **Riesgo de oráculo** — un feed de precio obsoleto o manipulado
  puede demorar la liquidación más allá del punto donde el colateral
  cubre tu principal. Podrías no recuperar todo.
- **Slippage de liquidación** — incluso cuando la liquidación se
  dispara a tiempo, el swap en DEX puede ejecutarse a un precio peor
  que la cotización, mermando lo que efectivamente recuperas.
- **Colateral ilíquido** — en default el colateral se transfiere
  íntegro a ti, pero si vale menos que el préstamo no tienes
  reclamación adicional. Aceptaste este trade-off al crear la oferta.

<a id="create-offer.risk-disclosures:borrower"></a>

#### Si eres el prestatario

- **Riesgo de smart contract** — los contratos son código inmutable;
  un bug desconocido podría afectar tu colateral bloqueado.
- **Riesgo de oráculo** — un feed de precio obsoleto o manipulado
  puede disparar una liquidación contra ti en el momento equivocado,
  incluso cuando el precio real de mercado se hubiera mantenido
  seguro.
- **Slippage de liquidación** — cuando la liquidación se dispara, el
  swap en DEX puede vender tu colateral a un precio peor del
  esperado.
- **Colateral ilíquido** — en default todo tu colateral se transfiere
  al prestamista, sin reclamación residual a tu favor. Aceptaste este
  trade-off al crear la oferta.

<a id="create-offer.advanced-options"></a>

### Opciones avanzadas

Ajustes adicionales para quienes los quieran —la mayoría los deja en
los valores por defecto. Cosas como cuánto tiempo permanece abierta
una oferta antes de expirar, si usar VPFI para el descuento de
comisiones en esta oferta específica, y un par de toggles
específicos por rol. Es seguro saltarse esto en una primera oferta.

---

<a id="chapter.claim-center"></a>

## Centro de reclamaciones

<a id="claim-center.claims"></a>

### Fondos reclamables

Después de que un préstamo termina —repagado, en default o
liquidado— tu parte del resultado no se mueve a tu billetera
automáticamente. Tienes que hacer clic en **Reclamar** para
recuperarla. Esta página es la lista de cada reclamación pendiente
que tienes en esta cadena.

Un usuario puede tener tanto reclamaciones de prestamista (de
préstamos que financió) como de prestatario (de préstamos que tomó)
al mismo tiempo —ambas aparecen en la misma lista. Las dos pestañas
específicas por rol describen lo que cada tipo de reclamación
devuelve.

<a id="claim-center.claims:lender"></a>

#### Si eres el prestamista

Tu reclamación de prestamista devuelve el principal del préstamo más
los intereses acumulados, menos el recorte de tesorería sobre la
porción de intereses. Ese recorte es el porcentaje fijado al crear tu
préstamo — un cambio posterior de la comisión del protocolo no lo
modifica. Los préstamos creados a la tasa actual llevan un recorte de
`{liveValue:treasuryFeeBps}`%. Pasa a ser reclamable apenas el préstamo se liquida —
repagado, en default o liquidado. La reclamación consume tu NFT de
posición de prestamista de forma atómica —una vez que se ejecuta,
ese lado del préstamo queda completamente cerrado.

<a id="claim-center.claims:borrower"></a>

#### Si eres el prestatario

Si repagaste el préstamo en su totalidad, tu reclamación de
prestatario devuelve el colateral que bloqueaste al inicio. En
default o liquidación, compruébalo igualmente. Sólo se toma el
valor que exigen la deuda y los costes de cerrarla, y todo lo que
exceda queda registrado como tuyo. Su forma depende de cómo
terminó el préstamo: si el colateral se vendió por un exchange,
lo que sobra te llega en el activo del propio préstamo. Si en
cambio se entregó, lo que te espera es el colateral mismo. Varias cosas lo entregan, termine como termine el préstamo: un
liquidador que lo toma directamente con descuento, un cierre casado
dentro del protocolo contra una posición opuesta en lugar de vendido, o una venta que no pudo hacerse — ahí te llega el colateral salvo que el prestamista aporte una
cotización que funcione al reclamar — entonces cobras en el activo del
propio préstamo; la mayoría no aporta ninguna. Una liquidación ordinaria y
un default buscan ese casamiento interno antes de ir a un exchange,
así que ninguno de esos dos acaba siempre igual: lee la reclamación en
vez de deducirlo de cómo cerró. La toma con descuento es la excepción,
y es previsible al revés: nunca vende, así que siempre te deja el
colateral. A menudo —en un
default sobre colateral que no podemos valorar— se va la canasta
entera y no queda nada, y en esa vía es la regla, no un resultado desafortunado.
Reclamar consume tu NFT de posición de prestatario.
Lo contrario no se sigue: un NFT que sigue ahí tras una
liquidación no es prueba de que algo te espere. Si no quedó nada,
no hay nada que recoger, el intento se rechaza y el NFT puede
quedarse igualmente. Lee lo que dice la
reclamación en vez de tomar el NFT como una promesa.

---

<a id="chapter.activity"></a>

## Actividad

<a id="activity.feed"></a>

### Feed de actividad

Cada evento on-chain que involucra a tu billetera en la cadena a la
que estás conectado —cada oferta que publicaste o aceptaste, cada
préstamo, cada repago, cada reclamación, cada liquidación. Todo se
lee en vivo desde la cadena misma; no hay servidor central que pueda
caerse. Los más nuevos primero, agrupados por transacción para que
las cosas que hiciste en un mismo clic se mantengan juntas.

---

<a id="chapter.vpfi"></a>

## VPFI

<a id="buy-vpfi.overview"></a>

### Conseguir VPFI

VPFI es libremente transferible. Adquiérelo en el mercado abierto
allá donde se negocie, o muévelo por puente —VPFI es un token
Chainlink CCIP, así que se mueve entre cadenas compatibles usando el
puente oficial y llega a tu billetera en la cadena a la que estés
conectado.

<a id="buy-vpfi.discount-status"></a>

### Tu estado de descuento VPFI

Lectura rápida del tier de descuento en el que estás actualmente. El
tier viene de cuánto VPFI hay en tu **vault** (no en tu billetera).
La tarjeta también te dice (a) cuánto VPFI más necesitarías en
vault para subir al siguiente tier, y (b) si el interruptor de
consentimiento del Dashboard está activado —el descuento sólo aplica
mientras lo esté.

<a id="buy-vpfi.deposit"></a>

### Deposita VPFI en tu vault

El VPFI en tu billetera no cuenta para el tier de descuento. Para
desbloquear el descuento de comisiones, mueve VPFI a tu vault tú
mismo. Esto siempre es un clic explícito —la app nunca mueve tu VPFI
sin que se lo pidas. Una transacción (o una sola firma, en cadenas
que lo soporten) y listo.

<a id="buy-vpfi.unstake"></a>

### Saca VPFI de tu vault

¿Quieres recuperar algo de VPFI en tu billetera? Esta tarjeta lo
envía desde el vault de vuelta a ti. Ten en cuenta: sacar VPFI baja
tu tier de descuento **inmediatamente**. Si tienes préstamos
abiertos, la matemática del descuento pasa al tier inferior desde
ese momento en adelante.

---

<a id="chapter.rewards"></a>

## Recompensas

<a id="rewards.overview"></a>

### Sobre las recompensas

Vaipakam te paga una **recompensa por interacción con la
plataforma**: cada dólar de intereses que un préstamo del que formas
parte llegue efectivamente a liquidar te otorga una porción diaria de
un pool de recompensas comunitario.

Las recompensas se pagan en VPFI, minteado directamente en la cadena
en la que estés. Sin puentes, sin cambios de cadena.

<a id="rewards.claim"></a>

### Reclamar recompensas

Un sólo botón reclama tus recompensas acumuladas en una única
transacción. La porción del pool de interacción se liquida una vez al
día, así que si has ganado algo desde la última liquidación, sólo
entra en vigor poco después de que cierre la próxima ventana diaria.

---

<a id="chapter.loan-details"></a>

## Detalles del préstamo

<a id="loan-details.overview"></a>

### Detalles del préstamo (esta página)

Todo sobre un préstamo individual, en una página. Los términos bajo
los que se abrió, qué tan saludable está ahora, quién está en cada
lado, y cada botón que puedes presionar según el rol que estés
desempeñando —repagar, reclamar, liquidar, cerrar anticipadamente,
refinanciar.

<a id="loan-details.terms"></a>

### Términos del préstamo

Las partes fijas del préstamo: qué activo se prestó, cuánto, la tasa
de interés, la duración y cuánto interés se ha acumulado hasta
ahora. Nada de esto cambia una vez que el préstamo está abierto. (Si
hacen falta términos distintos, refinancia —la app crea un préstamo
nuevo y paga éste en la misma transacción.)

<a id="loan-details.collateral-risk"></a>

### Colateral y riesgo

El colateral en este préstamo, además de los números de riesgo en
vivo —Health Factor y LTV. **Health Factor** es una única puntuación
de seguridad: por encima de 1 significa que el colateral cubre
cómodamente el préstamo; cerca de 1 significa que es arriesgado y el
préstamo podría liquidarse. **LTV** es "cuánto se pidió prestado vs.
el valor de lo que se aportó". Los umbrales en los que la posición
se vuelve insegura están en la misma tarjeta.

Si el colateral es ilíquido (un NFT o un token sin feed de precio en
vivo), estos números no pueden calcularse. Ambas partes aceptaron
ese resultado al crear la oferta.

<a id="loan-details.collateral-risk:lender"></a>

#### Si eres el prestamista

Este es el colateral del prestatario —tu protección. Mientras HF se
mantenga por encima de 1, estás bien cubierto. Cuando HF baja, tu
protección se adelgaza; si cruza 1, cualquiera (tú incluido) puede
disparar la liquidación, y el swap en DEX convierte el colateral a
tu activo principal para repagarte. Sobre colateral ilíquido, el
default transfiere el colateral entero a ti —te quedas con lo que
valga.

<a id="loan-details.collateral-risk:borrower"></a>

#### Si eres el prestatario

Este es tu colateral bloqueado. Mantén HF cómodamente por encima de
1 —cuando se acerca, estás en riesgo de liquidación. Normalmente
puedes subir HF de nuevo añadiendo más colateral o repagando parte
del préstamo. Si HF cruza 1, cualquiera puede disparar la
liquidación, y el swap en DEX venderá tu colateral a precios
mermados por slippage para repagar al prestamista. Sobre colateral
ilíquido, el default transfiere todo tu colateral al prestamista sin
reclamación residual a tu favor.

<a id="loan-details.parties"></a>

### Partes

Las dos direcciones de billetera en este préstamo —prestamista y
prestatario— y los vaults de vault que guardan sus activos. Cada
lado también obtuvo un "NFT de posición" cuando se abrió el
préstamo. Ese NFT _es_ el derecho a la parte del resultado de ese
lado —cuídalo. Si quien lo tiene lo transfiere a otra persona, el
nuevo poseedor es quien podrá reclamar.

<a id="loan-details.actions"></a>

### Acciones

Cada botón disponible en este préstamo. El conjunto que ves depende
de tu rol en este préstamo específico —las pestañas por rol
listadas abajo enumeran las opciones de cada lado. Los botones que
no estén disponibles ahora estarán en gris, con un pequeño tooltip
explicando por qué.

<a id="loan-details.actions:lender"></a>

#### Si eres el prestamista

- **Reclamar** — una vez que el préstamo se liquida (repagado, en
  default o liquidado), desbloquea el principal de vuelta más los
  intereses, menos el recorte de tesorería fijado al crear tu
  préstamo (`{liveValue:treasuryFeeBps}`% para préstamos creados a
  la tasa actual). Consume tu NFT de prestamista.
- **Iniciar retiro anticipado** — pon a la venta tu NFT de
  prestamista a otro comprador a mitad del préstamo. El comprador se
  hace cargo de tu lado; tú te vas con lo que pagó.
- **Liquidar** — cualquiera (tú incluido) puede disparar esto cuando
  HF cae por debajo de 1 o el periodo de gracia expira.

<a id="loan-details.actions:borrower"></a>

#### Si eres el prestatario

- **Repagar** — total o parcial. El repago parcial reduce tu saldo
  pendiente y mejora HF; el repago total cierra el préstamo y
  desbloquea tu colateral vía Reclamar.
- **Cerrar anticipadamente** — cierra el préstamo antes de tiempo.
  Camino directo: paga todo el saldo pendiente desde tu billetera
  ahora. Camino con offset: vende parte del colateral en un DEX,
  usa lo recibido para repagar, y recupera lo que quede.
- **Refinanciar** — pasa a un préstamo nuevo con términos nuevos; el
  protocolo paga el préstamo viejo desde el principal nuevo en una
  sola transacción. El colateral nunca sale del vault.
- **Reclamar** — una vez que el préstamo se liquida, devuelve tu
  colateral en caso de repago total. En caso de default puede quedar un
  excedente: sólo se toma el colateral que exigen la deuda y el coste
  de cerrarla, y lo que aportaste de más queda registrado como tu
  reclamación. Qué es exactamente depende de la vía —
  véase la sección del Claim Center.

---

<a id="chapter.allowances"></a>

## Allowances

<a id="allowances.list"></a>

### Allowances

Cuando aceptas una oferta, tu billetera a veces "aprueba" a Vaipakam
para mover un token específico en tu nombre. Algunas billeteras
tienen la costumbre de mantener estas aprobaciones abiertas más
tiempo del necesario. Esta página lista cada aprobación que le has
dado a Vaipakam en esta cadena y te deja desactivar cualquiera con
un clic. Las aprobaciones no-cero (las que están realmente vigentes)
aparecen primero.

Una lista de aprobaciones limpia es un hábito de higiene —igual que
en Uniswap o 1inch.

---

<a id="chapter.alerts"></a>

## Alertas

<a id="alerts.overview"></a>

### Sobre las alertas

Cuando el precio de tu colateral cae, la puntuación de seguridad de
tu préstamo (su Health Factor) cae con él. Las alertas te permiten
optar a un aviso **antes** de que cualquiera pueda liquidarte. Un
pequeño servicio off-chain vigila tus préstamos cada cinco minutos y
te envía un ping en el momento en que la puntuación cruza una banda
de peligro. No hay coste de gas; nada ocurre on-chain.

<a id="alerts-inbox"></a>

### La bandeja de Alertas

La página Alertas muestra los avisos que el índice del protocolo guarda para tu wallet en la red en la que estás, los más recientes primero. Es gratis y no hay que darse de alta en nada. Se escribe un aviso cuando un préstamo empieza, se devuelve en parte o del todo, entra en impago o se liquida, se acerca a su vencimiento, entra en su periodo de gracia o sale de él, o su salud baja de 1,5, 1,2 o 1,05, y cuando una entrada de recompensa se acerca a su plazo de reclamación o lo pasa. Cada aviso abre el préstamo, cuya página lo lee de la cadena, o Claims para una recompensa. La campana junto a tu wallet, arriba, cuenta los avisos llegados desde la última vez que abriste la página en este navegador. Si el índice no se puede leer, la página lo dice en lugar de mostrar una bandeja vacía. Telegram, push, los avisos de salud y los recordatorios de pago se configuran justo debajo de la bandeja. Cada alerta describe cómo estaban las cosas cuando se escribió; abra el préstamo para ver cómo está ahora.

<a id="activity-history"></a>

### Tu actividad

La página Actividad, a la que se llega desde Posiciones y desde Alertas, muestra todo lo que en la red actual involucró a tu billetera, lo más reciente primero: los eventos de cualquier préstamo en el que hayas tenido una posición y los eventos que nombran a tu billetera, como tus ofertas, tu bóveda, tus ajustes y tus recompensas. Cada transacción es una línea, encabezada por lo que ocurrió, con el resto de esa transacción plegado debajo. Una línea indica su préstamo u oferta, la billetera a la que se atribuye, que puede no ser la que la envió, y cuándo, y enlaza a la transacción.

Un importe se muestra solo cuando el índice registró uno; si no, la línea dice que no se registró ningún importe. Los eventos de los bloques más recientes van primero, marcados como no definitivos, porque un bloque todavía puede cambiar. Un préstamo cuyo final encontró una comprobación, y no un evento, lo dice. Mientras el índice sigue leyendo el historial antiguo, la página dice que puede faltar actividad anterior, y una página que el índice no pudo responder nunca se muestra como un historial vacío.

<a id="alerts-channels"></a>

### Telegram, push y avisos

> Las alertas Push todavía no están disponibles: no se envía nada por Push ni se cobra nada por ello. Lo que esta sección dice sobre Push se aplica cuando se ofrezcan. Telegram envía las mismas alertas, gratis.

Debajo de la bandeja, la página Alertas configura los avisos que te llegan fuera de la app. Cada cambio es una firma gratuita en tu billetera, no una transacción. Para vincular Telegram, pulsa Vincular Telegram, envía el código de un solo uso al bot de Vaipakam en diez minutos y luego envía una alerta de prueba: el vínculo funciona cuando ese mensaje llega a tu chat. Push solo se ofrece cuando el servicio de alertas dice que puede enviar ahora; además te suscribes al canal de Vaipakam en tu app de push y cancelas la suscripción allí para detenerlo. Los avisos de salud están siempre activos una vez configurado Telegram o push, con salud 1,5, 1,2 y 1,05. Los recordatorios de pago se pueden desactivar y activar. La página muestra lo que ha hecho este navegador; puede existir un vínculo o ajuste hecho en otro dispositivo.

<a id="alerts-paid-push"></a>

### Avisos push de pago

> Las alertas Push todavía no están disponibles: no se envía nada por Push ni se cobra nada por ello. Lo que esta sección dice sobre Push se aplica cuando se ofrezcan. Telegram envía las mismas alertas, gratis.

En algunas redes, el servicio de alertas cobra una pequeña comisión en VPFI por los avisos push sobre un préstamo. Solo puede cobrarte si antes aceptas en la cadena, y como mucho lo máximo que aceptaste pagar. La sección Avisos push de pago muestra la comisión en esta red y si el servicio cobra aquí. La comisión se toma del VPFI libre de tu bóveda, como mucho una vez por lado del préstamo, cuando se envía el primer aviso push de pago sobre ese préstamo; una comisión ya cobrada no se devuelve, y los avisos de Telegram son gratis. Una subida de la comisión dentro de tu tope se cobra sin volver a preguntarte. Puedes retirar la aceptación en cualquier momento.

<a id="alerts.threshold-ladder"></a>

### Escalera de umbrales

Las bandas de peligro que usa el watcher. Cruzar a una banda más
peligrosa dispara una sola alerta. El siguiente ping sólo ocurre si
cruzas otra banda más profunda. Si vuelves a subir a una banda más
segura, la escalera se resetea. Los valores por defecto están
calibrados para préstamos típicos; si tienes colateral muy volátil
quizá quieras configurar umbrales más altos.

<a id="alerts.delivery-channels"></a>

### Canales de envío

> Las alertas Push todavía no están disponibles: no se envía nada por Push ni se cobra nada por ello. Lo que esta sección dice sobre Push se aplica cuando se ofrezcan. Telegram envía las mismas alertas, gratis.

A dónde van realmente los pings. Puedes elegir Telegram (un bot te
manda DM), o Push Protocol (notificaciones directas a tu billetera),
o ambos. Los dos canales comparten la misma escalera de umbrales —
no se ajustan por separado.

---

<a id="chapter.position-lookup"></a>

## Buscar una posición

<a id="position-lookup.check"></a>

### Comprobar una posición

*Disponible con la próxima versión de la app.*

Las posiciones de Vaipakam son tokens y pueden aparecer en mercados.
Antes de comprar una, o para ver qué tiene una wallet, abre **Buscar
una posición** en la app (`app.vaipakam.com/lookup`). No necesitas
wallet y nada ahí te pide firmar.

Pega una de estas dos cosas:

- **Un enlace de mercado o de explorador al token.** La app lee ese
  token en la blockchain y te dice si es una posición de Vaipakam, en
  qué red está, el estado de su préstamo u oferta y quién lo tiene
  ahora. Un enlace a cualquier otro contrato se indica como no nuestro.
- **Una dirección de wallet.** La app muestra las posiciones de
  Vaipakam que esa wallet tiene en todas nuestras redes y vuelve a
  leer cada una en la blockchain antes de mostrarla. La lista sale de
  nuestro registro, que puede ir unos minutos por detrás de la
  blockchain; para confirmar un token concreto, pega su enlace.

El token de posición es el derecho a cobrar de su préstamo. Vaipakam
nunca te pide conectar una wallet ni firmar nada para buscar una
posición. Una página de búsqueda que lo haga es falsa.

---

<a id="chapter.keeper-settings"></a>

## Configuración de keepers

<a id="keeper-settings.overview"></a>

### Sobre los keepers

Un "keeper" es una billetera en la que confías para realizar
acciones específicas de mantenimiento sobre tus préstamos —completar
un retiro anticipado, finalizar un refinance, cosas así. Los keepers
nunca pueden gastar tu dinero —repagar, añadir colateral, reclamar y
liquidar siguen siendo sólo del usuario. Puedes aprobar hasta 5
keepers, y puedes apagar el interruptor maestro en cualquier momento
para deshabilitarlos a todos a la vez.

<a id="keeper-settings.approved-list"></a>

### Keepers aprobados

Cada keeper de la lista puede hacer **sólo las acciones que hayas
marcado** para él. Así que un keeper con sólo "completar retiro
anticipado" permitido no puede iniciar uno en tu nombre —sólo puede
terminar uno que tú empezaste. Si cambias de opinión, edita las
marcas; si quieres que un keeper desaparezca por completo,
elimínalo de la lista.

---

<a id="chapter.public-analytics-dashboard"></a>

## Dashboard de analítica pública

<a id="public-dashboard.overview"></a>

### Acerca de Public Analytics

Una vista sin wallet del protocolo en una red: la que la app está
leyendo. No necesitas conectar nada. La página se apoya en dos
fuentes públicas y dice de cuál viene cada cifra — el indexador
público, que cualquiera puede consultar sin clave, y el propio
contrato de la plataforma —, así que nunca tienes que fiarte de un
número sin más.

<a id="public-dashboard.loans-offers"></a>

### Préstamos y ofertas

Recuentos de préstamos por estado (activos, reembolsados, en
impago, liquidados, etc.) y de ofertas por estado, del indexador
público. Un recuento que el indexador no informó aparece como «no
informado», nunca como cero. Solo se cuentan ofertas on-chain: las
órdenes firmadas sin gas no se cuentan aquí, aunque sí aparecen en
el Offer Book. El total de ofertas son las que hay registradas
ahora, no un recuento histórico.

<a id="public-dashboard.recycling"></a>

### Cuenta de reciclaje y cierre del ciclo

De dónde salió el fondo de recompensas de cada día y cuánto se
retiró, y cuánto del VPFI de recompensa pagado por los reclamos se
queda dentro de la plataforma. Son registros contables del
indexador público; una cifra que aún no se conoce lo dice en lugar
de mostrar cero.

<a id="public-dashboard.transparency"></a>

### Transparencia y fuente

La dirección del contrato de la plataforma, con un enlace para
abrirla en un explorador de bloques, la red, el último bloque que
leyó el indexador y hace cuánto fue. Las cifras del indexador solo
están tan al día como ese bloque, por eso se muestra su
antigüedad.

<a id="public-dashboard.vpfi-transparency"></a>

### Token VPFI

Leído directamente del contrato de la plataforma, no del
indexador: la dirección del token VPFI y su suministro en esta red.
En la red donde se emite VPFI muestra además el tope de
suministro, cuánto se puede acuñar aún bajo él y la única
dirección autorizada para acuñar. En una red a la que VPFI llega
por puente muestra solo el suministro de esa red.

<a id="public-dashboard.fees"></a>

### Comisiones y tesorería

También leído del contrato: las comisiones que el protocolo ha
registrado desde que empezó el registro, en el último día y en la
última semana, y la dirección de tesorería a la que van. La página
indica el bloque leído, la antigüedad de esa lectura y las
funciones llamadas, y expone cada motivo por el que las cifras de
comisiones pueden ser menores que lo realmente cobrado. Tras un
cambio de moneda de referencia, las comisiones anteriores quedan
en la unidad antigua, lo que puede mover un total en cualquier
sentido; la página también lo dice. Una cifra que no se pudo leer
lo dice en lugar de mostrar cero.

---

<a id="chapter.refinance"></a>

## Refinanciar

Esta página es sólo para prestatarios —el refinance lo inicia el
prestatario sobre el préstamo del prestatario.

<a id="refinance.overview"></a>

### Sobre refinanciar

Refinanciar pasa tu préstamo existente a uno nuevo sin tocar tu
colateral. Publicas una nueva oferta del lado prestatario con los
nuevos términos; una vez que un prestamista acepta, el protocolo
paga el préstamo viejo y abre el nuevo en una única transacción.
No hay momento alguno en el que tu colateral quede desprotegido.

<a id="refinance.position-summary"></a>

### Tu posición actual

Una instantánea del préstamo que estás refinanciando —qué hay
pendiente, cuánto interés se ha acumulado, qué tan saludable está,
qué hay bloqueado. Usa estos números para dimensionar la nueva
oferta de manera sensata.

<a id="refinance.step-1-post-offer"></a>

### Paso 1 — Publica la nueva oferta

Publicas una oferta de prestatario con el activo, monto, tasa y
duración que quieres para el refinance. Mientras está listada, el
préstamo viejo sigue corriendo normalmente —los intereses siguen
acumulándose, tu colateral sigue en su lugar. Otros usuarios ven
esta oferta en el Libro de ofertas.

<a id="refinance.step-2-complete"></a>

### Paso 2 — Completar

Una vez que un prestamista acepta tu oferta de refinance, haz clic
en Completar. El protocolo entonces, atómicamente: paga el préstamo
viejo desde el principal nuevo, abre el nuevo préstamo, y mantiene
tu colateral bloqueado todo el tiempo. Una transacción, cambio de
dos estados, sin ventana de exposición.

---

<a id="chapter.preclose"></a>

## Cierre anticipado

Esta página es sólo para prestatarios —el preclose lo inicia el
prestatario sobre el préstamo del prestatario.

<a id="preclose.overview"></a>

### Sobre el preclose

Preclose es "cerrar mi préstamo antes de tiempo". Tienes dos
caminos:

- **Directo** — paga todo el saldo pendiente desde tu billetera
  ahora.
- **Offset** — vende parte de tu colateral en un DEX y usa lo
  recibido para pagar el préstamo. Recuperas lo que quede.

Directo es más barato si tienes el efectivo. Offset es la respuesta
cuando no lo tienes, pero tampoco quieres que el préstamo siga
corriendo.

<a id="preclose.position-summary"></a>

### Tu posición actual

Una instantánea del préstamo que estás cerrando antes de tiempo —
saldo pendiente, intereses acumulados, salud actual. Cerrar antes
es justo en términos de comisiones —no hay penalización fija; la
matemática de VPFI ponderada por tiempo del protocolo se encarga de
la contabilidad.

<a id="preclose.in-progress"></a>

### Offset en progreso

Iniciaste un offset preclose hace un momento y el paso del swap está
en vuelo. Puedes o bien completarlo (lo recibido liquida el préstamo
y cualquier remanente vuelve a ti), o —si el precio se movió
mientras pensabas— cancelarlo y reintentar con una cotización
fresca.

<a id="preclose.choose-path"></a>

### Elige un camino

Elige **Directo** si tienes el efectivo para pagar el préstamo
ahora. Elige **Offset** si prefieres vender parte del colateral al
salir. Cualquiera de los dos caminos cierra el préstamo en su
totalidad; no puedes cerrar a medias con preclose.

---

<a id="chapter.early-withdrawal-lender"></a>

## Retiro anticipado (prestamista)

Esta página es sólo para prestamistas —el retiro anticipado lo
inicia el prestamista sobre su préstamo.

<a id="early-withdrawal.overview"></a>

### Sobre la salida anticipada del prestamista

Si quieres salir de un préstamo antes de que termine la duración,
puedes poner tu NFT de prestamista a la venta a través del
protocolo. El comprador te paga por él; a cambio, se hace cargo de
tu lado del préstamo —cobra el repago + intereses eventualmente. Tú
te vas con tu dinero más cualquier prima que el comprador haya
pagado.

<a id="early-withdrawal.position-summary"></a>

### Tu posición actual

Una instantánea del préstamo del que estás saliendo —principal,
interés acumulado hasta ahora, tiempo restante, y la puntuación de
salud actual del prestatario. Estos son los números que un comprador
mirará al decidir cuánto vale tu NFT.

<a id="early-withdrawal.initiate-sale"></a>

### Iniciar la venta

Fijas el precio de venta, el protocolo lista tu NFT de prestamista,
y esperas a un comprador. Apenas un comprador acepta, lo pagado
llega a tu billetera y el préstamo continúa —pero ya no estás en el
gancho por él. Mientras la publicación esté abierta y sin llenarse
puedes cancelarla.

<a id="chapter.next-app"></a>

## La próxima app

La próxima versión de la app de Vaipakam se construye página a
página, junto a la actual. Una página que aún no está construida lo
dice y te lleva a la app actual, que la sigue sirviendo. Este
capítulo explica las páginas que ya están construidas.

<a id="advanced-mode"></a>

### Basic y Advanced

Basic muestra lo que la mayoría necesita. Advanced añade las
herramientas de salida y liquidación, la automatización, las órdenes
firmadas, el estado de los keepers y el detalle contable. Cambiar de
modo nunca oculta un consentimiento que debas dar, algo que te
bloquee ni la forma de resolverlo. Cada botón de información (i), tras la frase que explica,
abre la explicación completa, y su enlace "Leer más" abre esta guía en el
modo que usas.

<a id="wallet"></a>

### Tu wallet y de dónde salen tus cifras

La app lee tus loans, tu vault y tus claims primero a través de la
propia conexión de tu wallet a la red. Solo cuando el wallet no
ofrece ninguna usa un proxy de solo lectura. Tus cifras nunca salen
del índice compartido. La dirección y la red que se muestran arriba
son a las que pertenece cada cifra de la página. Si tu wallet está
en una red que la app no atiende, no se muestra nada tuyo hasta que
cambies. Toca tu dirección arriba para verla completa, copiarla, cambiar a otra red que la app atiende o desconectarte. La app muestra la dirección en sí, no un nombre de un servicio de nombres, porque no lee nada en la red principal de Ethereum.

<a id="deployments"></a>

### Qué admite el despliegue

Antes de ofrecer cualquier acción, la app lee qué funciones admite
ahora mismo el contrato del protocolo en tu red. Una actualización
puede cambiar esa lista, y leerla permite a la app decirte qué
cambió en lugar de fallar. Si la lista no se puede leer, no se
ofrece ningún paso de firma.

<a id="home-start"></a>

### Home: elegir una tarea

Home empieza con "Quiero…": pedir prestado, prestar, alquilar un
NFT, alquilar tu NFT o gestionar lo que tienes. Cada opción abre
una página guiada. Pedir prestado y prestar muestran primero las
ofertas que encajan y te dejan publicar la tuya si ninguna sirve.
Alquilar cubre los dos lados: usar el NFT de otra persona o dejar
que alguien use el tuyo mientras sigue en un vault. Con un wallet
conectado, Home también muestra tres tarjetas breves de inicio, que
puedes ocultar.

<a id="home-status"></a>

### Home: estado del protocolo

Home siempre dice si el protocolo en tu red está en marcha. Mientras
está en pausa por un incidente, se detienen las nuevas posiciones,
los claims, los retiros, las liquidaciones, los defaults y los pasos
de los keepers. El reembolso total, el reembolso parcial y añadir
colateral siguen abiertos, y el tiempo en pausa se suma a la fecha
de vencimiento de cada loan abierto. Una pausa automática dura un
tiempo fijo, y otra solo puede empezar tras un periodo de espera. El
servicio de keepers puede pausarse por separado; eso nunca bloquea
lo que haces tú. Si el estado no se puede leer, Home lo dice arriba
en lugar de suponer que todo funciona.

<a id="home-payouts"></a>

### Home: listo para cobrar

Un pago está listo cuando un loan ha terminado y un claim te pagaría
ahora: el reembolso para quien prestó, el colateral de vuelta (o lo
que quede) para quien pidió prestado, o un NFT devuelto al final de
un alquiler. Home los lista primero y te envía a Claims, que muestra
cada importe antes de cobrar.

<a id="home-loans"></a>

### Home: tus loans

Cada loan activo muestra tu lado, sus condiciones, su colateral y su
próximo plazo, el más urgente primero. Un loan vence en su fecha de
vencimiento. Después corre un periodo de gracia en el que quien pidió
prestado aún puede pagar con un recargo por demora. Cuando termina,
cualquiera puede iniciar el default, que liquida el loan con el
colateral. El health factor compara el valor del colateral con la
deuda: por debajo de 1, el loan puede liquidarse. Un loan en un
activo sin precio no tiene health factor. Los loans abiertos desde
una de tus ofertas se muestran juntos.

Un loan que paga intereses periódicamente también tiene hitos, hasta su vencimiento incluido. Los intereses aún debidos cuando termina la gracia de un hito pueden pagarse vendiendo colateral, y el loan sigue abierto; Home muestra el próximo hito y pone primero uno pendiente, aunque caiga en el vencimiento, porque su gracia puede terminar antes que la del loan. El protocolo puede desactivar esta liquidación; Home dice entonces que no se vende colateral en un hito.

<a id="home-exposure"></a>

### Home: prestado y pedido

Cuando prestas y pides prestado a la vez, Home compara los dos lados
por su valor de hoy. Los loans que no se pueden valorar, como NFTs o
activos sin precio, se cuentan y se dejan fuera, y Home nombra el
lado mayor solo cuando no podrían cambiar la respuesta.

<a id="home-faucet"></a>

### Home: activos de prueba

En una red de prueba, Home ofrece tokens y NFT de prueba para que puedas probar a pedir prestado, prestar y alquilar sin dinero real. No tienen valor y los acuñan contratos de tokens de prueba, no el protocolo. Algunos tokens de prueba tienen un precio de prueba, así que los préstamos en ellos tienen factor de salud; otros no lo tienen, así que un impago entrega la propia garantía. Los NFT de prueba se pueden alquilar. Cada acuñación muestra primero un recibo y el resultado se comprueba después en la cadena.

<a id="home-fee-discount"></a>

### Home: descuento en comisiones

El descuento en comisiones es un único ajuste por red para toda tu wallet. Mientras está desactivado, tus comisiones no tienen descuento, tengas el VPFI que tengas. Mientras está activado, se reduce la comisión que pagas al pedir prestado y también la comisión sobre los intereses que ganas como prestamista, según tu nivel de descuento VPFI en el momento de cobrarse cada comisión; en el nivel 0 no hay descuento. En algunas redes el descuento del prestamista se paga en VPFI desde tu vault, y el recibo te dice cuál aplica antes de confirmar. Activarlo requiere haber aceptado los Términos vigentes; desactivarlo, nunca. Mientras el protocolo está en pausa no se puede cambiar en ningún sentido. Un préstamo en un activo prestado ilíquido sigue pagando la comisión completa, y ningún descuento supera nunca la mitad de la comisión. En un préstamo que prestas, nunca supera tu descuento del momento en que tomaste esa posición de prestamista, así que el VPFI que añadas después no lo aumenta en ese préstamo.

<a id="home-rewards"></a>

### Home: Recompensas

Las recompensas son reembolsos por uso de tus préstamos dados y recibidos en esta red, se cuentan por día de recompensa y se pagan en VPFI. Home muestra exactamente lo que pagaría un reclamo hecho ahora, porque la app ejecuta primero el reclamo como vista previa. Si esa vista previa no puede ejecutarse, Home muestra en su lugar un límite inferior, señalado como tal, y no ofrece el reclamo hasta poder calcular la cifra exacta. Un reclamo paga hasta 30 días de recompensa; si queda más, Home ofrece reclamar de nuevo, y detenerse a mitad es seguro. Un reclamo se entrega en tu bóveda, listo para usar, o en tu billetera cuando la bóveda no puede recibirlo; un reclamo nunca abre una bóveda. Un reclamo desde una billetera que es un contrato, como una billetera multifirma, va en cambio a esa billetera. En el modo Avanzado puedes elegir tu bóveda o tu billetera antes de revisar un reclamo; el VPFI de tu bóveda no queda bloqueado. En la red principal de VPFI, el VPFI de tu bóveda cuenta para tu nivel de descuento de comisiones y el de tu billetera no; en las demás redes tu nivel viene de la red principal, así que la elección no lo cambia. Con el modo protegido activado, un reclamo siempre va a tu bóveda, y sacarlo espera el retraso de tu cuenta. Cuando un día de recompensa aún espera su finalización entre redes, o que su financiación llegue a esta red, Home nombra ese día en vez de ofrecer un reclamo que fallaría. Las recompensas no son interés ni rendimiento, y reclamar nunca hace staking ni reinvierte nada. De vez en cuando un claim no paga nada pero avanza más allá de días de recompensa que no le pagaron nada, para que los días siguientes puedan pagarse; Home lo indica y lo ofrece igualmente.

Cuando un reclamo espera por un día de recompensas, Inicio también dice qué espera ese día: los informes de otras redes antes de poder cerrarse, que las cifras de la red principal lleguen a esta red, o la financiación del día, con cuánto ha llegado ya. Los días posteriores esperan detrás, y ningún paso tuyo termina la espera; cualquiera puede ejecutar el paso que la termina. En una red sin rol de recompensas asignado, o que ha dejado la red de recompensas, ningún paso que alguien pueda ejecutar termina la espera, e Inicio lo dice. Un día cuya financiación llegó en partes con totales distintos puede cerrarse sin pagar tras un periodo de espera. Cuando el VPFI que paga un reclamo no se tiene aquí ahora, o está reservado para liquidaciones pendientes, Inicio lo dice con las cifras; una vez que el fondo de VPFI nuevo del programa se ha pagado por completo, las recompensas se pagan solo con VPFI reciclado. Mientras el protocolo está en pausa, Inicio nombra la pausa y dice que el reembolso total y parcial y añadir garantía siguen abiertos.

Inicio también muestra lo que has reclamado hasta ahora en esta red y cuánto de ello se entregó a tu bóveda. Cada reclamación cuenta en el día UTC en que se pagó, sea cual sea el destino al que fue. Estos totales vienen del índice, así que Inicio indica hasta cuándo ha registrado todas las reclamaciones; si el índice no responde, el total se muestra como desconocido, nunca como cero.

<a id="home-rewards-expiry"></a>

### Home: Fechas de retirada de recompensas

En una red donde las recompensas no reclamadas pueden retirarse, Home muestra la fecha estimada de retirada más próxima entre tus recompensas, y un aviso final en los últimos 90 días antes de ella. Reclamar antes conserva siempre la recompensa. La estimación nunca es posterior a la fecha real tal como están las cosas: el tiempo en que la recompensa no puede reclamarse retrasa la fecha real, pero un cambio en la ventana de reclamo de la red puede adelantarla, así que vuelve a comprobarla antes de confiar en ella. Si no pudo comprobarse cada recompensa, Home lo dice en lugar de afirmar que nada vence. Donde la red no retira nada, no se muestra ninguna fecha.

<a id="home-rewards-held"></a>

### Home: Recompensas retenidas

Si el control de sanciones marca tu billetera, no se le paga nada mientras siga marcada. Las recompensas que ganó antes de la marca se retienen para ella, bloqueadas pero no perdidas, y se liberan cuando la billetera deja de estar marcada; entonces Home ofrece reclamar exactamente ese saldo por separado. Mientras una marca esté confirmada, las recompensas ganadas se pierden para siempre y el VPFI de tu bóveda no puede moverse. Si no puede leerse si la billetera sigue marcada, no se libera nada.

<a id="borrow-start"></a>

### Borrow: Cómo funciona

Para pedir prestado, aceptas la oferta abierta de un prestamista: una cantidad de un token, una tasa, un plazo y la garantía que pide el prestamista. Aceptarla abre el préstamo en una sola transacción. Tu garantía pasa de tu wallet a tu propio vault, donde queda bloqueada mientras el préstamo siga abierto, y la cantidad, menos una pequeña comisión de apertura, llega a tu wallet. Devuelves la cantidad más los intereses antes de la fecha de vencimiento. Si ninguna oferta encaja, también puedes publicar tu propia solicitud de préstamo y esperar a un prestamista.

<a id="borrow-pair"></a>

### Borrow: Elegir los tokens

Primero elige qué pedir prestado y qué bloquear. La app sugiere tokens de la red, o puedes pegar una dirección de token; no se hace ninguna revisión de seguridad de tokens, así que revisa tú mismo una dirección pegada. Para cada token, la app lee lo que el protocolo dice de él ahora. Un token líquido tiene precio, así que el préstamo tiene un factor de salud y puede liquidarse si la garantía pierde valor. Un token ilíquido se valora en cero y, en caso de impago, el prestamista recibe la propia garantía. Cuando el protocolo no confía en el precio de un token, los préstamos nuevos sobre él se cierran hasta que vuelva a confiar; los préstamos ya abiertos no se ven afectados.

Cada token que elige muestra también su puesto por valor de mercado, según dos listas públicas de tokens. La coincidencia se hace por la dirección de contrato del token en la red, nunca por su nombre. Un blue chip está en el top 20 y el protocolo le pone precio; luego vienen el top 100, 200, 300 y 500. Un token fuera del top 500 se marca como usado bajo su propio riesgo. Un token que comparte el nombre o el símbolo de un token clasificado en otra dirección se marca como posible copia, con la dirección del token real, y cuando las dos listas no coinciden en dónde está un token, se marca como no verificado. Se muestra la fecha de las listas, y se indica una actualización fallida. En una red de prueba, los tokens no tienen valor de mercado ni clasificación. Para encontrar un token, escriba su nombre o símbolo en el campo Otro token: los tokens clasificados aparecen primero, cada uno con su nivel y su dirección completa, y al elegir uno se rellena la dirección. Compruebe la dirección, no el nombre. El nivel es solo una guía y no cambia nada de lo que hace el protocolo.

<a id="borrow-offers"></a>

### Borrow: Elegir una oferta

La página muestra las ofertas abiertas de prestamistas para tus dos tokens, leídas del propio protocolo. Cada una indica la cantidad, la tasa y el plazo, la garantía pedida, la relación préstamo-valor a los precios de hoy, cómo se cobran los intereses, el calendario de intereses si lo hay, cuándo termina la oferta y lo que recibirías tras la comisión. Una oferta se acepta entera, por la cantidad completa del prestamista y su tasa más baja. Si el protocolo rechazaría una oferta, la página dice por qué y no muestra botón. El orden es una ayuda, no un consejo.

Primero la página nombra las dos formas de pedir prestado: tomar una oferta ahora, o fijar tu propia tasa con una solicitud y esperar a un prestamista. Las ofertas se agrupan por tasa, la más baja primero, y cada escalón muestra cuántas ofertas contiene y el importe de cada una; los importes nunca se suman, porque tomas una oferta entera. Puedes escribir la tasa más alta que aceptas, que solo oculta ofertas e indica cuántas. Junto a la solicitud, la página muestra los prestamistas listos para tu par: un servicio de emparejamiento llena una solicitud con sus fondos cuando sus condiciones caben en sus límites, así que es probable que se llene, pero no es inmediato ni está garantizado. Si esta red tiene desactivado el emparejamiento con estos prestamistas, la página lo dice en su lugar, y si eso no se puede leer, dice que no se sabe si una solicitud se llenaría. Tus propias ofertas permanentes nunca se cuentan. Los prestamistas permanentes solo llenan solicitudes que cobran el interés del plazo completo y no admiten reembolso parcial; en el formulario de solicitud, una elección que los excluye se indica. Si el protocolo ha pausado todos los keepers de esta red, la página dice que el servicio de emparejamiento no llena ninguna hasta que se reanuden, aunque un prestamista aún puede llenar una solicitud desde su propia oferta permanente. Los prestamistas permanentes tampoco llenan una solicitud que paga intereses según un calendario. Un prestamista que solo deja llenar contra él a quienes ha elegido se muestra aparte, sin el llenado probable, porque no se sabe si el servicio de emparejamiento es uno de ellos. Mientras el protocolo está en pausa, la página dice que no se publica ni se llena ninguna solicitud contra ellos hasta que se reanude.

<a id="borrow-review"></a>

### Borrow: Revisar y firmar

Antes de que se abra tu wallet, la revisión muestra cada cifra: lo que recibes, la comisión, lo que bloqueas, la tasa, lo que debes en la fecha de vencimiento, el periodo de gracia y lo que puedes perder. Marcas una casilla para aceptar las Divulgaciones de riesgos y los Términos; si las cifras cambian antes de confirmar, la casilla se desmarca. Luego tu wallet te pide firmar los términos, lo que no cuesta nada, aprobar exactamente la garantía si hace falta, y enviar la aceptación, que la app prueba antes como simulación. Si se detiene tras una aprobación, la app pide restablecerla y dice si lo logró. Después, la app comprueba en la cadena el préstamo abierto, lo que llegó y lo que se bloqueó. También indica las condiciones del préstamo durante su vida, cada una aunque sea la predeterminada: el reembolso parcial, la venta de la garantía y cualquier refinanciación o préstamo vinculado. El importe adeudado supone que no hay pausa: una pausa retrasa la fecha de vencimiento y los intereses siguen corriendo durante ella. La revisión también muestra en cuánto valora ahora el protocolo el importe y la garantía; estas cifras son informativas y cambian con el precio. Cuando la garantía tiene precio, tu firma también registra la línea de liquidación y el descuento que mostró la revisión, y el préstamo no se abre si alguno se ha movido en tu contra desde entonces: una línea más baja o un descuento mayor. Una solicitud de préstamo que publiques registra el mismo límite.

<a id="borrow-fee"></a>

### Borrow: La comisión de apertura

Abrir un préstamo cuesta una pequeña parte de la cantidad, cobrada una vez, en el token que pides prestado, y descontada de lo que recibes; la revisión muestra la tasa vigente. Debes intereses sobre la cantidad completa. Tu nivel de descuento reduce la comisión cuando el descuento de comisiones está activado y el token prestado es líquido. No se toma ni se retiene VPFI por esta comisión, y no se reembolsa nada después. Nada de la comisión vuelve a ti: una parte de ella va solo a alguien ajeno al préstamo que envía un emparejamiento.

<a id="borrow-risks"></a>

### Borrow: Riesgos

Un préstamo puede costarte tu garantía. Si no has devuelto al final del periodo de gracia, el préstamo entra en impago y el prestamista cobra de tu garantía: vendida para él donde el protocolo puede, entregada tal cual donde no. Con garantía líquida, si su valor cae hasta que el factor de salud baja de 1, cualquiera puede liquidar el préstamo y pierdes garantía. Con intereses de plazo completo debes los intereses de todo el plazo aunque devuelvas antes. Con un calendario de intereses, un periodo impagado se cubre vendiendo parte de tu garantía. Tu garantía queda bloqueada hasta que el préstamo se devuelva o se liquide.

<a id="borrow-request"></a>

### Borrow: Publicar tu propia solicitud

Si ninguna oferta encaja, puedes publicar tu propia solicitud de préstamo para tus dos tokens: el importe exacto, la tasa que pagarás, el plazo y la garantía que bloqueas. Al publicarla, la garantía pasa de tu wallet a tu propio vault, donde queda mientras la solicitud esté abierta. Un prestamista que la acepte abre el préstamo al instante, con tus condiciones, sin volver a preguntarte; el importe, menos la comisión de apertura, llega a tu wallet. Puedes cancelarla a partir de cinco minutos después de publicarla, y la garantía vuelve a tu wallet. Una solicitud vencida ya no puede aceptarse; su garantía queda en tu vault hasta que tú, o cualquiera, la cierre, y entonces vuelve solo a tu wallet. Mientras la página de Ofertas de la próxima app no esté construida, sigues, cancelas y cierras una solicitud en la página de Ofertas de la app actual; la revisión lo dice antes de bloquear nada. Bajo cada importe que escribes, el formulario muestra en cuánto lo valora ahora el protocolo, en su propia unidad; para un activo sin precio lo dice en lugar de dar una cifra.

<a id="borrow-request-terms"></a>

### Borrow: Las condiciones de la solicitud

Un prestamista toma el importe completo, o nadie lo toma. Cada cifra se lee exactamente como la escribes: más decimales de los que tiene el token se rechazan, nunca se redondean, y la tasa llega hasta el 100 % anual con dos decimales. Los plazos ofrecidos terminan en el más largo que permite la red; también puedes escribir un plazo en días. La solicitud sigue abierta hasta que se acepte o se cancele, o durante los días que elijas, hasta un año. El interés de plazo completo, la opción habitual, se debe entero aunque devuelvas antes; el prorrateado cobra solo por el tiempo que el préstamo está abierto. Con interés prorrateado, un emparejamiento también puede unir tu solicitud con la oferta prorrateada de un prestamista a un plazo más largo; tu préstamo siempre dura exactamente el plazo que pides. El formulario muestra lo que recibirías con la comisión de hoy y deberías en la fecha de vencimiento si un prestamista la aceptara ahora.

<a id="borrow-request-review"></a>

### Borrow: Revisar y publicar una solicitud

Si una oferta abierta de un prestamista ya encaja con tu solicitud, la app te la muestra primero: acéptala ahora, en sus propias condiciones y dentro de cada límite que fijaste, o publica tu solicitud de todos modos. Antes de que se abra tu wallet, la app pide al protocolo que pruebe tu solicitud como simulación, así que la revisión muestra la respuesta del propio protocolo. Indica lo que bloqueas ahora, el importe, la tasa y el plazo, lo que recibirías y cómo se fija la comisión (la tasa de comisión vigente cuando un prestamista la acepte, menos tu nivel de descuento de comisiones en ese momento; la cifra mostrada usa la tasa de hoy), lo que deberías, cada condición del préstamo, cuándo vence la solicitud, la relación préstamo-valor y si hace falta una aprobación. Marcas una casilla para aceptar las Divulgaciones de riesgos y los Términos. Tu wallet aprueba exactamente la garantía si hace falta, la app vuelve a probar la solicitud y solo entonces la publica. Si se detiene tras una aprobación, la app pide restablecerla y dice si lo logró. Después, la app comprueba en la cadena la solicitud registrada y la garantía bloqueada.

<a id="borrow-nft-collateral"></a>

### Borrow: un NFT como garantía

Una solicitud puede bloquear un NFT en lugar de un token. Elige la colección como lo que bloqueas (las colecciones de prueba están marcadas como NFT, o pega una dirección); si una dirección es un token o una colección de NFT se lee de su contrato. Luego escribe el número del NFT, su id de token, que muestra tu billetera o la página de la colección; el formulario dice al momento si tu billetera lo tiene. El protocolo valora un NFT en cero, sea cual sea su precio en otro lugar: un préstamo con él no tiene relación préstamo-valor ni liquidación por precio, y si no pagas antes del fin del periodo de gracia, el prestamista recibe el propio NFT. Al publicar, tu billetera aprueba al protocolo solo para ese NFT, nunca para el resto de tu colección, y moverlo a tu bóveda borra esa aprobación por sí solo; si la solicitud se detiene tras la aprobación, la app pide restablecerla y dice si ocurrió. Los NFT que vienen en cantidades (colecciones multitoken) funcionan igual, con una cantidad: escribe el número del token y cuántos bloquear, y el formulario dice cuántos tiene tu billetera. Una colección así no puede aprobar un solo token, solo todos los tuyos en ella, así que publicar concede esa aprobación solo para esta solicitud y la retira con un paso más de la billetera después, se haya completado la solicitud o no; una aprobación que ya habías dado se deja como la dejaste. Aceptar la oferta de un prestamista que pide un NFT todavía se hace en la app actual por ahora.

<a id="borrow-request-range"></a>

### Borrow: Un rango de importes (Avanzado)

En el modo Avanzado una solicitud puede aceptar un rango: el importe más pequeño y el más grande que un prestamista puede prestar, a su única tasa, y, si lo desea, una garantía menor para el préstamo más pequeño. Un prestamista que acepta la solicitud directamente presta el importe más pequeño y bloquea solo la garantía fijada para él; el resto vuelve a su billetera. Los emparejamientos pueden prestar más, hasta el importe más grande, mientras el emparejamiento esté activado en la red; la revisión dice si lo está, y que mientras esté desactivado el rango se llena una sola vez. El protocolo rechaza un importe más grande que su garantía no respalda a los precios de hoy, y la revisión indica el máximo que respalda. La revisión muestra la relación préstamo-valor en ambos extremos y avisa cuando un prestamista no podría aceptar la solicitud directamente a los precios de hoy. Las opciones fijadas en Avanzado siguen aplicándose si cambia a Básico: el formulario lo dice y le permite borrarlas. Un emparejamiento bloquea solo la garantía que pide su prestamista, como mínimo el piso, así que la revisión indica el mayor emparejamiento desde toda tu garantía hasta solo el piso, y advierte que un préstamo emparejado puede empezar con más riesgo que uno directo. Mientras el emparejamiento esté activado, la garantía que un emparejamiento no bloquea queda con la solicitud para emparejamientos posteriores y vuelve a su billetera solo cuando la solicitud se cierra o usted la cancela.

<a id="borrow-request-fill"></a>

### Borrow: Cómo se llena una solicitud (Avanzado)

Una solicitud de un solo tamaño solo se llena entera, así que sin rango se publica como todo o nada; parcial e inmediato o cancelar necesitan un rango. Parcial, el valor predeterminado, permite que los emparejamientos llenen la solicitud en uno o más préstamos hasta que se llene, se cancele o caduque. Todo o nada admite un único llenado del importe completo, por lo que no puede usarse con un rango. Inmediato o cancelar llena como parcial, pero solo hasta que la solicitud caduca, por lo que necesita una caducidad. El modo de llenado no puede cambiarse después de publicar; para cambiarlo, cancele la solicitud y publique una nueva. El protocolo permite cambiar los importes, la tasa y la garantía mientras la solicitud está abierta, nunca por debajo de lo que ya usaron los emparejamientos, pero esta aplicación aún no lo ofrece, así que por ahora un cambio implica cancelar y publicar de nuevo.

<a id="borrow-request-cadence"></a>

### Borrow: Un calendario de intereses (Avanzado)

En el modo Avanzado una solicitud puede pagar los intereses según un calendario en lugar de todo al reembolsar: cada mes, trimestre, seis meses o año. El formulario ofrece solo los calendarios que el protocolo permite para tus condiciones y, bajo cada uno cerrado, dice por qué: los intereses periódicos están desactivados en la red, un activo no tiene precio, el préstamo vale menos que el umbral del protocolo (se muestran ambas cifras) o el periodo no es más corto que el préstamo. La revisión muestra los intereses de cada periodo y la gracia que recibe un periodo impagado. Si un periodo no se paga antes de que termine su gracia, cualquiera puede vender parte de tu garantía para pagarlo, y el préstamo sigue abierto. El calendario no se puede cambiar después de publicar. Como las demás opciones avanzadas, sigue aplicándose si cambias a Básico, y el formulario lo dice.

<a id="borrow-request-tariff"></a>

### Borrow: La tarifa de comisión Full (Avanzado)

En el modo Avanzado una solicitud puede tomar la tarifa de comisión Full: una comisión en VPFI, tomada de su bóveda al abrirse cada préstamo, que añade diez puntos al descuento de la comisión del préstamo, hasta el tope del 50 % del protocolo. La comisión del préstamo se sigue cobrando en el activo prestado, y la tarifa no se reembolsa. El formulario la ofrece solo mientras el protocolo la tiene activada y muestra la tarifa de hoy para su importe y plazo. Usted fija lo máximo en VPFI que puede tomar un préstamo (en blanco, la tarifa de hoy para el préstamo más grande) y qué ocurre con un préstamo que no puede tomar la tarifa al abrirse: se rechaza, o se abre sin ella. Un préstamo solo puede tomarla si, en ese momento, la tarifa está activada, el activo prestado tiene precio y es líquido, su tarifa está dentro de su máximo y su bóveda tiene suficiente VPFI libre. La tarifa se fija con una segunda transacción después de publicar, así que un prestamista que tome la solicitud antes de que esa transacción se confirme abre un préstamo sin ella.

<a id="lend-start"></a>

### Lend: Cómo funciona

Para prestar, usted financia la solicitud abierta de un prestatario: un importe de un token, la tasa que pagará, un plazo y una garantía que el prestatario ya ha bloqueado en su propia bóveda. Financiarla abre el préstamo en una sola transacción. El importe sale de su billetera, el prestatario lo recibe menos su comisión de apertura y la garantía queda bloqueada para usted hasta que el préstamo termine. Su lado del préstamo es un token de posición en su billetera, y quien lo tenga es quien cobra. El prestatario devuelve el importe más los intereses antes de la fecha de vencimiento, y el protocolo se queda con su parte de los intereses. Si ninguna solicitud le conviene, puede publicar su propia oferta de préstamo desde la misma página.

<a id="lend-offers"></a>

### Lend: Elegir una solicitud

Primero elija qué prestar y qué garantía acepta; deben ser tokens distintos, y esta página solo ofrece tokens. La página lista las solicitudes de préstamo abiertas para ese par, leídas del propio protocolo. Cada una muestra el importe, la tasa y el plazo, la garantía bloqueada, la relación préstamo-valor a los precios de hoy, cómo se cobran los intereses, cualquier calendario de intereses y cuánto de la comisión del prestatario vuelve a usted. Una solicitud se financia completa: si indica un rango, usted presta el importe mínimo del prestatario a su tasa más alta. Cuando el protocolo rechazaría una solicitud, la página dice por qué y no ofrece botón. Sus propias solicitudes, las solicitudes con un NFT y las ventas de préstamos en curso se cuentan, no se listan. El orden (primero las solicitudes que puede financiar, luego la tasa más alta) es una ayuda, no un consejo.

<a id="lend-review"></a>

### Lend: Revisar y firmar

Antes de que se abra su billetera, la revisión muestra cada cifra: lo que sale de su billetera, lo que recibe el prestatario, la comisión y su parte de ella, la garantía retenida para usted, la tasa, los intereses debidos en la fecha de vencimiento, la parte del protocolo en ellos, lo que vuelve a usted, el período de gracia y lo que puede perder. También indica cada condición del ciclo de vida, incluso cuando es la predeterminada. Si su billetera tiene menos que el importe, la revisión dice cuánto falta y no ofrece firma. Marca una casilla para aceptar las Divulgaciones de Riesgo y los Términos; si las cifras cambian antes de confirmar, la casilla se desmarca. Luego su billetera le pide firmar los términos, lo que no cuesta nada, aprobar exactamente el importe si hace falta y enviar la aceptación, que la app primero prueba como simulación. Si se detiene después de una aprobación, la app ofrece revertir la aprobación y dice si ocurrió. Después, la app comprueba en la cadena el préstamo que abrió, lo que salió de su billetera y lo que volvió.

<a id="lend-fee"></a>

### Lend: La comisión y la parte del protocolo

La comisión de apertura es del prestatario: una pequeña parte del importe, cobrada una vez en el activo prestado y descontada de lo que recibe el prestatario. Usted presta el importe completo, y el prestatario lo debe íntegro con intereses. Nada de esa comisión vuelve a usted, aunque envíe usted mismo la aceptación: una parte de ella va solo a alguien ajeno al préstamo que envía un emparejamiento. Si el prestatario eligió la tarifa de comisión Full y se aplica al abrirse el préstamo, la comisión es menor. Cuando se pagan intereses, el protocolo se queda con su parte, a la tasa vigente al abrirse el préstamo; su nivel de descuento de comisiones puede reducir esa parte mientras su ajuste de descuento esté activado. La revisión muestra la tasa de hoy y lo máximo que puede tomar esa parte.

<a id="lend-risks"></a>

### Lend: Riesgos

Prestar puede hacerle perder dinero. Si el prestatario no ha pagado al final del período de gracia, el préstamo entra en impago y se le paga con la garantía: vendida para usted donde el protocolo puede, entregada tal cual donde no, y una venta puede obtener menos de lo que se le debe. Con garantía líquida, cualquiera puede liquidar el préstamo cuando su factor de salud baja de 1; la venta le paga a usted primero, pero una caída brusca puede dejar menos de lo que se le debe. Un token ilíquido se valora en cero, así que no hay liquidación por precio, y en caso de impago usted recibe toda la garantía, valga lo que valga. No puede recuperar el importe antes de que termine el préstamo; salir antes significa vender su posición a otro prestamista. Con intereses prorrateados, un pago anticipado le rinde menos. Una pausa aplaza la fecha de vencimiento, y los intereses siguen acumulándose durante ella.

<a id="lend-offer"></a>

### Lend: Publicar su propia oferta

Si ninguna solicitud le conviene, puede publicar su propia oferta de préstamo para sus dos tokens: el importe exacto que presta, la tasa que pide, el plazo y la garantía que un prestatario debe bloquear. Al publicarla, el importe pasa de su billetera a su propia bóveda, donde queda bloqueado mientras la oferta esté abierta. Un prestatario que la acepta abre el préstamo de inmediato, en sus condiciones, sin volver a preguntarle: recibe el importe menos su comisión de apertura, y su garantía queda bloqueada en su bóveda para usted. Mientras el emparejamiento esté activado en la red, cualquiera puede además emparejar su oferta con la solicitud de un prestatario; sin partes, ese préstamo presta todo su importe a su tasa, contra al menos la garantía que usted pide. La revisión indica si el emparejamiento está activado ahora. Puede cancelar a partir de cinco minutos después de publicar, y el importe vuelve a su billetera. Una oferta vencida ya no se puede aceptar; su importe queda en su bóveda hasta que usted, o cualquiera, la cierre, y luego vuelve solo a su billetera. Hasta que exista la página de Ofertas de la próxima app, usted sigue, cancela y cierra una oferta en la página de Ofertas de la app actual; la revisión lo dice antes de que se bloquee nada. Si una solicitud de préstamo abierta ya encaja con su oferta, la app se la muestra primero: fináncela ahora, en sus propias condiciones y dentro de cada límite que fijó, o publique su oferta de todos modos.

<a id="lend-offer-terms"></a>

### Lend: Las condiciones de la oferta

Salvo que fije partes en el modo avanzado, un solo prestatario toma todo el importe, o nadie, y debe bloquear exactamente la garantía que usted fija. El formulario muestra cuánto del token prestado tiene su billetera. Cada cifra se lee exactamente como la escribe: más decimales de los que tiene el token se rechazan, nunca se redondean, y la tasa llega hasta el 100 % anual con dos decimales. Los plazos ofrecidos terminan en el más largo que permite la red. La oferta sigue abierta hasta que se acepte o se cancele, o durante los días que elija, hasta un año. Los intereses de plazo completo, la opción habitual, significan que un reembolso anticipado no reduce lo que usted gana; a prorrata se le paga solo por el tiempo que el préstamo está abierto. A prorrata, el plazo que fija es el más largo por el que presta: un emparejamiento puede unir su oferta con una solicitud a prorrata de plazo más corto, y ese préstamo dura, y le genera intereses, solo el plazo del prestatario; quien acepta su oferta directamente obtiene su plazo completo. También puede permitir que el prestatario reembolse una parte antes. El formulario muestra lo que el prestatario le debería en la fecha de vencimiento si aceptara la oferta ahora. En el modo avanzado una oferta también puede prestarse en partes, llevar un modo de ejecución, pagar intereses según un calendario y tomar la tarifa de comisión Full.

<a id="rate-check"></a>

### Comparar tu tasa con préstamos recientes

Bajo la tasa, en los dos formularios de publicación, la oferta de un prestamista y la solicitud de un prestatario, la app muestra la tasa media de los préstamos que empezaron con el mismo par y el mismo plazo en los últimos 30 días, y cuántos fueron. Si tu tasa se aleja más de cinco puntos, te avisa y dice en qué sentido: un prestamista muy por debajo del mercado, o un prestatario muy por encima, publica la oferta que se toma primero cuando las tasas se mueven; en el otro sentido, la oferta puede quedarse sin tomar. Solo avisa; puedes publicar igualmente. Si no hay préstamos recientes con los que comparar, si la garantía es un NFT o si no se puede leer el índice del protocolo, el formulario lo dice en lugar de callar.

<a id="public-queue"></a>

### Redes con cola pública

En Ethereum, BNB Chain y Polygon (y BNB Testnet y Polygon Amoy), una transacción que envías espera en una cola pública antes de incluirse, y cualquiera que observe esa cola, bots incluidos, puede verla y actuar primero: tomar una oferta antes de que llegue tu cancelación o actuar sobre un préstamo antes de que llegue tu pago. Por eso, en esas redes, la revisión de publicar, tomar o cancelar una oferta, pagar y añadir garantía lo indica antes de que se abra tu billetera. Algunas billeteras pueden enviar la transacción de forma privada; busca en los ajustes de red o de seguridad de tu billetera. La app no puede elegir esa ruta por ti, y enviar de la forma habitual solo cambia quién puede ver la transacción antes de que llegue. Base, Arbitrum y Optimism no tienen cola pública, así que allí no se muestra nada.

<a id="lend-offer-parts"></a>

### Lend: Una oferta en partes (Avanzado)

En el modo avanzado una oferta de préstamo puede prestarse en partes. El importe que escribe sigue siendo el importe entero: publicar bloquea todo, y un prestatario que toma su oferta directamente toma prestado todo. Usted añade la parte más pequeña que un emparejamiento puede prestar. Mientras el emparejamiento esté activado en la red, los emparejadores pueden prestar su oferta a varios prestatarios, cada préstamo entre la parte más pequeña y lo que queda, a su tasa. Cada uno pide al menos la parte de su garantía que corresponde a su parte, redondeada hacia abajo, y la revisión muestra lo que pide la parte más pequeña. Cuando un emparejamiento ha prestado una parte, ningún prestatario puede tomar el resto directamente; solo más emparejamientos pueden, y usted puede cancelar la oferta para recuperar el resto. Cuando queda menos que la parte más pequeña, el protocolo lo devuelve a su billetera y cierra la oferta. La revisión indica si el emparejamiento está activado ahora; mientras esté desactivado, solo un prestatario que toma todo abre un préstamo. El modo de ejecución funciona como en una solicitud: parcial por defecto, todo o nada para un solo préstamo del importe entero (así que sin partes), o inmediato o cancelado, que necesita un vencimiento; no puede cambiarse después de publicar. El protocolo rechaza una oferta que pide menos garantía de la que el importe entero necesita a los precios de hoy, y la revisión indica el mínimo que pide. Las opciones fijadas en Avanzado siguen aplicándose si cambia a Basic: el formulario lo dice y le deja borrarlas. Sin partes, una oferta solo se llena entera, así que se publica como todo o nada; parcial e inmediato o cancelar necesitan partes.

<a id="lend-offer-schedule"></a>

### Lend: Un calendario de intereses en una oferta (Avanzado)

En el modo Avanzado una oferta de préstamo puede llevar un calendario de intereses, como una solicitud: cada mes, trimestre, seis meses o año. El formulario ofrece solo los calendarios que el protocolo permite para sus condiciones, y dice bajo cada uno cerrado por qué. Con partes, el protocolo comprueba la parte más pequeña al publicar, así que una parte más pequeña por debajo de su umbral cierra los calendarios más finos; cada préstamo se comprueba de nuevo al abrirse. La revisión muestra los intereses de cada periodo si un prestatario toma todo y, con partes, en un préstamo de la parte más pequeña, y la gracia de un periodo impagado. Si un periodo no se paga al final de su gracia, cualquiera puede vender parte de la garantía del prestatario para pagárselo a usted, y el préstamo sigue abierto. El calendario no puede cambiarse después de publicar.

<a id="lend-offer-tariff"></a>

### Lend: La tarifa de comisión Full en una oferta (Avanzado)

En el modo Avanzado una oferta de préstamo puede tomar la tarifa de comisión Full: una comisión en VPFI, tomada de su bóveda al abrirse cada préstamo de la oferta, calculada según el importe y el plazo de ese préstamo. A cambio, la parte del protocolo sobre los intereses de ese préstamo recibe diez puntos más de descuento, hasta su tope del 50 %; la parte se sigue tomando en el activo prestado. Los puntos extra duran el plazo del préstamo: si el préstamo se prorroga por un nuevo plazo, terminan para ese plazo. Pertenecen a la posición de prestamista, así que los recibe quien la tenga cuando se pagan intereses. La tarifa no se reembolsa. El formulario muestra la tarifa de hoy para el importe entero, el mayor préstamo que abre la oferta. Usted fija lo máximo en VPFI que puede tomar un préstamo, y si un préstamo que no puede tomar la tarifa se rechaza o se abre sin ella. Un préstamo solo puede tomarla si, en ese momento, la tarifa está activada, el activo prestado tiene precio y es líquido, su tarifa está dentro de su máximo y su bóveda tiene suficiente VPFI libre. La tarifa se fija con una segunda transacción después de publicar, así que un préstamo abierto desde la oferta antes de que se confirme, por un prestatario o por un emparejamiento, se abre sin ella.

<a id="lend-offer-review"></a>

### Lend: Revisar y publicar una oferta

Antes de que se abra su billetera, la app pide al protocolo que pruebe su oferta en simulación, así que la revisión muestra la respuesta del propio protocolo. Indica lo que bloquea ahora, el importe que toma un prestatario, la garantía que debe bloquear, la tasa y el plazo, lo que el prestatario recibiría con la comisión de hoy, los intereses a la fecha de vencimiento, la parte del protocolo y lo que vuelve a usted, cada condición del ciclo de vida, cuándo vence la oferta, la relación préstamo-valor a los precios de hoy y si hace falta una aprobación. Si su billetera tiene menos que el importe, la revisión dice cuánto falta y no ofrece firma. Marca una casilla para aceptar las Advertencias de riesgo y los Términos. Su billetera aprueba exactamente el importe si hace falta, la app prueba la oferta de nuevo, y solo entonces la publica. Si se detiene tras una aprobación, la app pide devolver la aprobación a su estado anterior e indica si ocurrió. Después, la app comprueba en la cadena la oferta registrada y el importe bloqueado en su bóveda.

<a id="lend-offer-fee"></a>

### Lend: Las comisiones de su oferta

Publicar una oferta no le cobra ninguna comisión. La comisión de apertura es del prestatario: una pequeña parte del importe, cobrada una vez en el activo prestado cuando un prestatario acepta su oferta, a la tasa vigente entonces, y descontada de lo que recibe. Usted presta todo el importe, y el prestatario se lo devuelve completo con intereses. Cuando se pagan los intereses, el protocolo se queda con su parte, a la tasa vigente al abrirse el préstamo; su nivel de descuento de comisiones puede reducir esa parte mientras su ajuste de descuento esté activado. La revisión muestra la tasa de hoy y lo máximo que puede tomar esa parte; si esa tasa no se puede leer, la revisión lo dice en lugar de mostrar una cifra.

<a id="positions"></a>

### Positions: Tus posiciones de préstamo

Positions muestra cada préstamo que prestaste o tomaste en esta red, a partir de los tokens de posición que guarda tu wallet, así que una posición que transferiste a otra persona sale de tu lista. Primero aparecen los pagos listos para cobrar, que abren Claims. Después, los préstamos activos, con el plazo más urgente primero, como en Home. Al final, los préstamos terminados, cada uno con cómo terminó: reembolsado, en impago, liquidado o cerrado por un emparejamiento. Un préstamo terminado cuyo pago sigue esperando te remite a Claims.

Todos, Prestados y Tomados filtran las tres listas a la vez. Positions dice que no tienes nada solo después de leerlo todo; si una lista no se pudo leer entera, lo indica. Cada préstamo abre su propia página, que muestra las acciones disponibles para ti. La lista nunca firma nada.

Con dos o más préstamos activos, primero aparece un resumen. Para cada lado indica el principal que aún se debe o que sigue prestado, por token (los importes en tokens distintos nunca se suman, y los alquileres de NFT se cuentan), la próxima fecha de vencimiento de un pago con un enlace a su préstamo, y los préstamos vencidos o en fallback, cada uno enlazado. Los intereses no están en estos totales; la página de cada préstamo muestra lo que cuesta pagarlo ahora. En un alquiler, esa fecha es su cierre con la renta pagada por adelantado, así que nunca se llama reembolso.

<a id="position"></a>

### Position: un préstamo

Cada préstamo tiene su propia página. Empieza con el estado del préstamo y luego tu papel: el lado que tu wallet guarda ahora, ya que los tokens de posición pueden venderse o transferirse. Si no guardas ningún lado, solo lo estás viendo. Un plazo que te afecta se redacta para tu lado. Cuando termina el período de gracia, la página dice que cualquiera puede iniciar el impago, y solo cuando el protocolo lo confirma.

Debajo aparecen las fechas del préstamo (la fecha de vencimiento del plazo actual antes de cualquier crédito por pausa, el tiempo añadido mientras el protocolo estuvo en pausa, la fecha de vencimiento y el fin del período de gracia), sus condiciones tal como están ahora (un reembolso parcial reduce el principal aún adeudado), su factor de salud y dónde está su garantía. Una cifra que no se pudo leer aparece como desconocida. Si la garantía no tiene precio, un impago entrega al prestamista la garantía misma, y la página lo dice. Si la red reserva una banda justo por encima del umbral de liquidación para un emparejamiento interno con otro préstamo, la página lo indica: dentro de esa banda ninguna venta externa puede cerrar el préstamo. Un alquiler de NFT no tiene garantía: si entra en impago, termina el uso del arrendatario, el alquiler prepagado va al prestamista menos la parte del protocolo y el colchón va a la tesorería. Pagar el préstamo completo, pagar una parte, añadir garantía y retirarla son sus primeras acciones; las demás llegan en próximas actualizaciones.

Si tienes el lado prestamista de un préstamo en curso, la página también muestra tu descuento en comisiones en él: el descuento sobre la parte del protocolo en tus intereses. Es el menor entre tu descuento cuando tomaste la posición y tu descuento en cada liquidación, y la página indica cuándo el primero lo limita. Solo cuenta mientras tu ajuste de descuento en comisiones está activado, y la página indica cuándo está desactivado. El modo Avanzado muestra además ambas cifras, cómo concede esta red el descuento y si se suma una tarifa de comisión Full. Donde los contratos de esta red aún no lo informan, la página lo dice en lugar de mostrar que no hay descuento.

<a id="repay"></a>

### Pagar el préstamo completo

En un préstamo activo, la página ofrece pagarlo completo. Cualquiera puede pagar excepto el prestamista. Si no tienes la posición de prestatario, pagar no te da ningún derecho sobre la garantía: solo su titular puede cobrarla. El pago queda retenido una vez terminado el período de gracia (el préstamo pasa entonces a impago) y mientras haya una orden de swap-to-repay pendiente.

Lo que debes crece cada segundo, y el protocolo toma el importe del momento en que se confirma tu pago. La revisión muestra dos cifras: lo que cuesta ahora y lo que costaría unos treinta minutos después. Tu billetera aprueba exactamente la segunda cifra. Si ya habías aprobado más, incluso una cantidad ilimitada, se reduce a esa cifra para el pago, porque el pago no fija por sí mismo ningún máximo. La aprobación limita el importe, no el tiempo: un pago que se confirma más tarde solo se ejecuta mientras lo que debes siga cabiendo en ella; si no, se rechaza y nada se mueve. En un préstamo que cobra el plazo completo, el importe no crece antes del vencimiento, así que un pago posterior aún puede ejecutarse. Lo que el pago no use de la aprobación se restablece después. Luego el prestatario cobra la garantía y el prestamista cobra el principal y los intereses en Claims.

Si el préstamo ya pasó su fecha de vencimiento y está en su periodo de gracia, la revisión cuenta hacia atrás hasta el fin de la gracia según el reloj de la cadena. Después, el protocolo rechaza un reembolso y cualquiera puede declarar un impago; gana la transacción que se mine primero, así que envíe su reembolso con tiempo. Con una hora o menos, la revisión le dice que lo envíe ahora. Un pago parcial muestra la misma cuenta atrás.

<a id="interest-schedule"></a>

### Calendario de intereses

Un préstamo con calendario de intereses debe intereses en cada período (un mes, un trimestre, seis meses o un año), no solo al final. Su página muestra el período actual: cuándo termina, cuándo termina su período de gracia, los intereses que debe, lo pagado a cuenta y lo que aún se debe. Los intereses de un período se calculan sobre el principal y la tasa tal como están ahora, así que un reembolso parcial los reduce.

Cuando terminan un período y su gracia, cualquiera puede liquidarlo. Un período pagado solo adelanta el punto de control; en uno aún incompleto se vende justo la garantía del prestatario necesaria para cubrir lo adeudado y los costes de la venta. La página dice si la liquidación está abierta ahora. Nombra el interruptor de liquidación periódica de la red cuando está apagado (entonces no se puede liquidar nada ni se vende garantía) y la pausa del protocolo mientras dura (la liquidación se detiene y el tiempo en pausa se añade a las fechas del período). Una pausa retrasa las fechas del período por el tiempo en pausa, pero los intereses que debe un período siguen siendo los de un período; los intereses siguen acumulándose durante la pausa, y todo interés que pague un reembolso cuenta para el período.

<a id="partial-repay"></a>

### Pagar parte de un préstamo

El titular de la posición prestataria puede pagar parte del principal de un préstamo en curso desde su página, cuando los términos del préstamo lo permiten. Escriba la parte del principal: el protocolo acepta al menos su parte mínima para el token prestado y menos que todo el principal (pagarlo todo es «Pagar todo»). Se suma el interés acumulado desde el último pago de intereses del préstamo. El préstamo sigue en curso con el principal más bajo y su fecha de vencimiento no se mueve.

La revisión muestra la parte, el interés, el principal restante y lo que cubre la aprobación. En un préstamo prorrateado antes de su vencimiento, el interés es exacto. En un préstamo de plazo completo, o después del vencimiento, aparece «como máximo»: la cifra del protocolo que lee la aplicación también cuenta el resto del plazo o un recargo por mora, que un pago parcial no cobra. El pago parcial queda en espera mientras haya activa una solicitud de refinanciación del préstamo o una oferta de compensación sobre la posición prestataria, y una vez terminado el período de gracia.

<a id="add-collateral"></a>

### Añadir garantía

Quien tiene la posición prestataria puede añadir garantía a un préstamo en curso desde su página. Añadir garantía sube el factor de salud del préstamo y baja su relación préstamo-valor, lo que lo aleja de la liquidación. Añades más del mismo token que el préstamo ya tiene: el protocolo no acepta otro. Puedes añadirlo se pueda leer o no su precio; mientras no se pueda, el factor de salud y la relación préstamo-valor no se conocen, y un préstamo en fallback no vuelve a estar en curso. Un préstamo con un NFT como garantía no admite aportes. Escribe la cantidad; el formulario muestra lo que tiene tu billetera.

La revisión muestra la garantía ahora y después, dónde se guarda (en tu bóveda, ligada al préstamo hasta que termine) y el factor de salud y la relación préstamo-valor del préstamo ahora. Tu billetera aprueba exactamente la cantidad si tu aprobación no la cubre ya, y la aplicación prueba antes el aporte como simulación. Después, la aplicación muestra el factor de salud y la relación préstamo-valor que el protocolo calcula tras el aporte. Añadir garantía sigue abierto aunque el protocolo esté en pausa. Un préstamo en fallback vuelve a estar en curso si el aporte restablece los límites de apertura del protocolo; si no, la garantía se añade y el préstamo sigue en fallback. La garantía que añades puede perderse con el resto si el préstamo se liquida o entra en impago. Si asumiste la posición prestataria y el préstamo está en fallback, el aporte va a la bóveda del prestatario que registra el préstamo y pasa a la tuya solo si devuelve el préstamo a curso.

<a id="take-back-collateral"></a>

### Retirar garantía

Mientras un préstamo está activo, quien tiene la posición de prestatario puede retirar, desde la página del préstamo, la garantía que supere lo que el préstamo necesita. El protocolo calcula el máximo de modo que el factor de salud se mantenga en el mínimo del préstamo o por encima y el préstamo sobre valor dentro de su límite de apertura. Ese límite cambia con los precios y a medida que se acumulan intereses, y el formulario lo muestra mientras escribe. Retirar garantía acerca el préstamo a la liquidación.

La revisión muestra la garantía ahora y después, que va de su bóveda a su billetera, el límite actual y el factor de salud y el préstamo sobre valor actuales. No hace falta aprobación, así que su billetera pide confirmar una vez, después de que la app pruebe el retiro en simulación. El protocolo vuelve a comprobar sus límites cuando el retiro se confirma: si los precios se movieron y el importe ya no cabe, se rechaza y no se mueve nada. Una pausa del protocolo, una orden de swap-to-repay pendiente, una solicitud de refinanciación vigente o una venta listada por el prestamista lo detiene, y el protocolo solo permite retirar garantía de un token al que pone precio. Si tu cuenta tiene activado el modo protegido, la garantía espera en su cola de pagos durante el retraso de la cuenta antes de llegar a tu cartera, y la revisión lo indica.

<a id="collect-a-payout"></a>

### Cobrar un pago

Cuando un préstamo termina, el protocolo registra lo que se debe a cada parte, y quien tiene cada posición lo cobra desde la página del préstamo o desde Reclamaciones. Paga a quien tiene la posición ahora, así que una posición que compraste te paga a ti. El pago del prestamista es el principal y los intereses, o lo que recuperó un impago o una liquidación, más los fondos retenidos para el prestamista y, en un alquiler, el NFT alquilado. El pago del prestatario es la garantía devuelta o lo que sobró, más el excedente retenido para el prestatario. Cobrar quema tu token de posición, y cuando ambas partes han cobrado, el préstamo queda liquidado.

La revisión enumera cada pago que hace el reclamo y lo que cobran primero los vendedores anteriores de una posición de prestamista (intereses que ganaron y no se les pagaron). Un reclamo paga a tu propia bóveda, contado como tus fondos, así que eliges de antemano: «Claim and withdraw», o «Claim to my vault» para volver a prestar el dinero o usarlo como garantía. Con «Claim and withdraw», cuando el reclamo se confirma la app abre el retiro de exactamente lo que llegó a tu bóveda, y tu billetera te pide confirmar una segunda vez; con el modo protegido activado, ese retiro espera el plazo de tu cuenta. Si un retiro es rechazado o lo cierras, el reclamo sigue en pie y el dinero queda en tu bóveda, desde donde puedes retirarlo de nuevo. No hace falta ninguna aprobación, y cada paso se prueba primero como simulación. Una pausa del protocolo detiene todo reclamo. Mientras un préstamo está en fallback, el pago del prestatario espera hasta que el prestamista cobre, y el cobro del prestamista pone fin al fallback: el prestatario ya no puede subsanarlo. La tarjeta final muestra lo que la transacción pagó realmente. Claims y la página de inicio empiezan con «Ready to claim»: el total, por token, de cada pago que puedes cobrar ahora; los pagos que aún esperan o no se pudieron leer se nombran, no se suman.

<a id="claim-everything"></a>

### Cobrarlo todo

Claims empieza con «Cobrarlo todo»: cada pago que puede cobrar ahora, reunido en una sola transacción. Lista los pagos de préstamos terminados cuya posición usted tiene, las recompensas por interacción, el capital no prestado de sus ofertas permanentes, el VPFI libre de su bóveda y, si es beneficiario, la nómina retirable. Cada pago tiene un interruptor, así que puede dejar fuera cualquiera. El VPFI libre de la bóveda está apagado salvo que lo active, porque fija su nivel de descuento en comisiones, y lo mismo el capital de una oferta permanente que sigue prestando. Los intereses que le deben de una posición que vendió, y un préstamo en fallback, se cobran por separado. Cada pago se ejecuta por su cuenta dentro de la transacción: uno que el protocolo rechaza se omite y sigue en la lista, y los demás se pagan igualmente. Una transacción lleva como máximo 30 pagos; el resto espera a una segunda. Nada sale de su billetera, así que su billetera pide una vez, tras una prueba, y la tarjeta final muestra cada pago cobrado u omitido y adónde llegó el dinero. Una pausa detiene todo cobro. Ofrece la misma elección que un pago individual: reclamar los pagos de préstamos y retirarlos a tu billetera, o dejarlos en tu bóveda. Cada uno de los demás pagos va adonde indica su propia fila, y cada token retirado pide a tu billetera una confirmación más. El VPFI libre sale como un retiro: cuando se aplica el límite de retiro de la plataforma, el importe completo espera en tu cola de pagos.

<a id="payout-queue"></a>

### Pagos en espera en tu cola

Con el modo protegido activado, todo lo que sale de tu bóveda hacia tu billetera espera el retraso de tu cuenta en una cola de pagos. Sin él, allí solo espera un retiro que supere el límite de retiro de la plataforma, y entonces espera el importe completo. Reclamaciones muestra lo que espera allí, primero lo más próximo, cada uno con un código de solicitud corto: cada alerta sobre un pago muestra el mismo código, así puedes relacionar un mensaje con una solicitud. Cada fila indica qué paga, adónde va y cuándo puede liberarse. Cuando un pago vence, cualquiera puede liberarlo, y solo paga al destino que registró; si ese destino ya no está permitido, liberarlo lo cancela. Tú, o uno de tus firmantes secundarios, puedes cancelar un pago en cualquier momento, incluso durante una pausa, y el activo se queda en tu bóveda. Si tu cuenta exige aprobación, un firmante secundario aprueba antes cada pago; un firmante encuentra tu cuenta en el modo avanzado pegando su dirección. Una pausa retiene las liberaciones hasta que termina o, tras una pausa larga, se abre su vía de escape. Cada acción pide a tu billetera una sola vez, y la tarjeta final muestra lo que hizo la transacción.

<a id="seller-interest"></a>

### Intereses de una posición que vendiste

Cuando vendes una posición de prestamista, los intereses que ganaste mientras la tenías y aún no cobraste siguen siendo tuyos como un derecho sobre el préstamo. Claims muestra cada préstamo en el que tienes ese derecho, con lo que se te debe tras la parte del protocolo en los intereses y lo que ya espera en tu bóveda. Mientras el préstamo sigue en curso, cada pago de intereses paga primero los derechos abiertos, el más antiguo primero, en la bóveda propia de cada vendedor; hasta que algo llega a la tuya no hay nada que retirar. Cuando el préstamo ha terminado, retirar primero reparte lo que recuperó el lado prestamista: primero el principal del titular, luego cada derecho de vendedor, el más antiguo primero. Entonces se cierran todos los derechos abiertos, y lo que un derecho no cobra queda sin pagar. Los préstamos se encuentran en el índice de la app; si no puede listarlos, busca un préstamo por su número, que se lee solo de la cadena. No hace falta ninguna aprobación, así que tu billetera pide una vez, tras una simulación, y la tarjeta final muestra lo que pagó la transacción.

<a id="frozen-proceeds"></a>

### Cuando un pago está congelado

Si el control de sanciones marca su billetera, el protocolo no toma nada de lo que se le debe y nunca impide que un préstamo se cierre: la otra parte igualmente recibe lo que recupera su lado. Su parte queda aparcada en una bóveda, bloqueada, y se libera cuando su billetera sale de la lista. Claims y la página del préstamo indican entonces «Congelado, a la espera de salir de la lista» y no ofrecen botón para cobrar. Si el control no puede leerse y su billetera fue confirmada como marcada antes, un pago congelado sigue bloqueado hasta que el control responda de nuevo, y un pago debido a su billetera en ese tiempo queda aparcado del mismo modo, porque el protocolo la sigue tratando como marcada; una caída por sí sola nunca congela una billetera que nunca fue confirmada como marcada. En un préstamo en curso, su página muestra además lo que el préstamo ya pagó y está reservado para la posición del prestamista hasta que este lo cobre, y un préstamo reembolsado indica cuándo espera un excedente que el prestatario aún no ha cobrado.

<a id="extension-reserves"></a>

### Reservas de extensión

Si tiene la posición del prestatario de un préstamo, puede apartar el token del préstamo en su propia bóveda para sus extensiones. Una extensión, la del keeper o la suya, toma primero de esa reserva. La reserva sigue siendo suya. Claims lista cada préstamo en el que le queda algo, e indica si una extensión aún puede tomar de ella: solo mientras el préstamo está en curso y usted tiene su posición del prestatario. Puede recuperar toda la reserva en cualquier momento mientras el protocolo no esté en pausa, sea cual sea el estado del préstamo; si el préstamo sigue en curso, su siguiente extensión toma entonces de su otro saldo del token. Los préstamos se encuentran en el índice de la app; si no puede listarlos, busque un préstamo por su número. No hace falta ninguna aprobación, así que su billetera pide una vez, tras una prueba, y la tarjeta final muestra adónde llegó el dinero.

<a id="vault-holdings"></a>

### Tu bóveda

Bóveda muestra tu propia bóveda en la red a la que estás conectado: su dirección completa, con un enlace al explorador. Es un contrato que el protocolo mantiene solo para tu billetera; nada de lo que contiene se mezcla con lo de nadie más, y los activos solo salen de ella según las reglas del protocolo. Si aún no tienes bóveda, la página lo dice y ofrece crearla; tu primer depósito u oferta la crearía de todos modos. Crearla no mueve nada ni pide ninguna aprobación, así que tu billetera pregunta una vez. Cada activo muestra tres cifras del protocolo: En tu bóveda (lo que el protocolo cuenta como tuyo allí), Libre para retirar ahora y Retenido por tus posiciones (lo que guardan tus préstamos, ofertas, reclamos, reservas o pagos en cola). Un token enviado a tu bóveda con una transferencia simple no se cuenta y no puede retirarse hasta que lo adoptes; la fila lo dice y enlaza a donde lo adoptas o lo repudias. La página lista los activos que depositaste y los que nombran tus préstamos, las ofertas que creaste y tus ofertas permanentes, así que un token enviado con una transferencia simple solo aparece si uno de ellos lo nombra. Las filas pequeñas y vacías quedan ocultas tras un interruptor que las cuenta. El VPFI de tu bóveda fija tu nivel de descuento en comisiones; tenerlo para eso no lo pignora, y el VPFI que pignoras en un préstamo u oferta aparece como retenido. Cada activo con algo libre tiene un botón Retirar.

<a id="vault-deposit"></a>

### Depositar en tu bóveda

Depositar, en la página Bóveda, mueve un token o un NFT de tu billetera a tu propia bóveda, fuera de cualquier préstamo. Elige qué depositar: un token sugerido o una colección de prueba, o pega una dirección; si es un token, un NFT o una colección multitoken se lee de su contrato. Luego escribe la cantidad, el id del NFT, o el id del token y cuántos. Si hay Términos de Servicio en vigor que no has aceptado, la app te los pide primero, y otra vez antes de firmar si cambias a una billetera que no los ha aceptado. La revisión dice qué sale de tu billetera y a qué bóveda; si aún no tienes bóveda, el depósito la crea. Un token pide una aprobación por exactamente la cantidad, un NFT solo por ese token, y una colección multitoken una aprobación que se retira justo después del depósito, con un paso más en la billetera. El protocolo comprueba el depósito antes de que tu billetera lo envíe, y rechaza un token que no llega entero, como uno que cobra una comisión al transferirse. Si el depósito no se completa, la app te pide devolver la aprobación. Lo que llega cuenta como tuyo. Sin el modo protegido puedes retirarlo al instante; con él, un retiro espera el plazo de tu cuenta, y nada sale mientras la cuenta está bloqueada. La revisión dice cuál se aplica. El límite de retiro de la plataforma también puede hacer esperar un retiro, con el modo protegido activado o no. Mientras el protocolo está en pausa, los depósitos están cerrados.

<a id="vault-withdraw"></a>

### Retirar de tu bóveda

Retirar, en un activo de la página Bóveda, devuelve lo libre a tu billetera. Libre significa que no lo retiene ningún préstamo, oferta, reclamo, oferta permanente ni pago en cola; decide la cifra del propio protocolo, y el formulario la muestra y rechaza más. Un NFT que tu registro de depósitos solo nombra por su colección se retira escribiendo su id bajo esa colección. La app solo retira a la billetera que firma. La revisión dice qué sale de qué bóveda y adónde va. Sin el modo protegido llega a tu billetera al instante. Con él, el protocolo lo pone en cola durante el plazo de tu cuenta, con la aprobación de un firmante secundario si tu cuenta la exige; puedes cancelar un retiro en cola desde la cola de pagos de la página Reclamos, y entonces se queda en tu bóveda. Cuando se aplica el límite de retiro de la plataforma, el importe completo espera en tu cola de pagos. Mientras la cuenta está bloqueada no se puede retirar nada. Nada sale de tu billetera y no se pide ninguna aprobación. Mientras el protocolo está en pausa, los retiros están cerrados hasta que se abre su vía de escape; consulta Cuando el protocolo está en pausa.

<a id="vault-safety"></a>

### Seguridad de la cuenta

La tarjeta Seguridad de la cuenta en la página Bóveda muestra si tu cuenta usa el modo protegido, su plazo, si un firmante secundario debe aprobar cada liberación, si tus NFT de posición están protegidos, cuántos pagos esperan en su cola y cada cambio aún pendiente. Activar el modo protegido hace que cada pago de tu bóveda a tu billetera espere un plazo, para que un ladrón que se haga con tu billetera no pueda vaciar tu bóveda antes de que lo notes; un pago que te llega desde la bóveda de otra persona va a tu bóveda, y nada de lo que debes a otros se retrasa. En el modo básico el plazo es el más corto que permite el protocolo, dos días, y la protección de los NFT de posición queda desactivada; el modo avanzado te deja elegir hasta cinco días y proteger tus NFT de posición. Bloquear ahora cancela cada pago en cola (los activos se quedan en tu bóveda), detiene las posiciones nuevas y descarta cada cambio pendiente; pagar y añadir garantía siguen funcionando, y un bloqueo funciona incluso durante una pausa. Desbloquear es una solicitud que solo surte efecto tras el plazo de tu cuenta; cuando vence, Aplicar los cambios vencidos la aplica, junto con cualquier otro cambio vencido. Tu cola de pagos aparece bajo la tarjeta. Si el protocolo de esta red no tiene modo protegido, la tarjeta dice que no está disponible; si no se puede leer, la tarjeta no ofrece ningún control y dice que no supongas que está desactivado. Cada acción pide tu billetera una vez, y la tarjeta final muestra lo que registró el protocolo.

<a id="vault-escape"></a>

### Cuando el protocolo está en pausa

Mientras el protocolo está en pausa, la página Bóveda lo dice arriba: los retiros están cerrados, mientras que el pago total y parcial y añadir garantía siguen abiertos. Si es una pausa administrativa, también dice cuándo se abre su vía de escape, según lo informa el protocolo, con una cuenta atrás. Una vez abierta la vía, Retirar en cualquier activo con algo libre devuelve lo tuyo directamente a tu billetera; la revisión dice que pasa por la vía de escape, y la vía nunca devuelve lo que retiene un préstamo, una oferta o un reclamo. Si tu cuenta tiene una dirección de recuperación en vigor, el retiro paga de inmediato a esa dirección y no a tu billetera. Con el modo protegido activado y sin una dirección de recuperación en vigor, no se puede poner en cola nada nuevo, y podrás retirar de nuevo cuando termine la pausa. Una pausa automática, o un protocolo aún no lanzado, no abre ninguna vía de escape, y la página dice que no hay ninguna prevista.

<a id="protection-addresses"></a>

### Direcciones guardadas

La página Protection, enlazada desde la tarjeta Seguridad de la cuenta, guarda las direcciones a las que confía sus pagos, para cada red y billetera. La lista se guarda solo en este navegador; otro navegador o dispositivo tiene la suya. Para guardar una billetera que usted controla, póngale un nombre y pegue su dirección: la página la muestra completa y le pide marcar que la comprobó. Luego crea un enlace. Ábralo en la aplicación de billetera que tiene esa dirección, conecte esa billetera y firme; firmar no mueve nada ni cuesta nada. Pegue en la página el código que muestra, y la billetera queda guardada como verificada. Una dirección de depósito de un exchange no puede firmar, así que se guarda sin verificar con el nombre del exchange una vez que acepta tres riesgos: con una dirección equivocada se pierde lo enviado, el exchange puede no acreditar un depósito enviado desde su bóveda, y el exchange puede asignar la dirección a otra persona más adelante. Allí donde la aplicación recibe una dirección para fondos o control, rechaza la que coincide en sus tres primeros y tres últimos caracteres con una dirección que ya usa mientras el resto difiere, porque así el envenenamiento de direcciones atrapa a quien copia de su historial.

<a id="protection-destinations"></a>

### Destinos de pago

Con el modo protegido activado, la página Protection también muestra sus destinos de pago: además de su propia billetera, como máximo cinco direcciones a las que puede ir un pago protegido. Un destino se elige solo entre sus direcciones guardadas. Pedir añadir uno no cambia nada al principio: se puede usar tras el retraso de su cuenta, después debe activarse dentro de otro retraso y, si no, caduca y puede pedirse de nuevo. Usted, o un firmante secundario, puede cancelar una solicitud mientras espera, y un bloqueo cancela todas las solicitudes. Quitar un destino surte efecto al instante y cancela cada pago en cola hacia él; los activos se quedan en su bóveda. Cada cambio pide su billetera una vez, su revisión muestra la dirección completa y la tarjeta final muestra lo que registró el protocolo. Con el modo protegido desactivado, los pagos van solo a su billetera y la página indica que los destinos no se aplican.

<a id="protection-signers"></a>

### Firmantes secundarios

Con el modo protegido activado, la página Protection también muestra tus firmantes secundarios: otras carteras que tienes, como una cartera de hardware, que protegen la cuenta. Un firmante puede cancelar cualquier cambio en espera, bloquear la cuenta, cancelar un pago en cola o cofirmarlo cuando se exigen cofirmas, quitar un destino y, junto con los demás firmantes, aprobar la sustitución de tu cartera principal. Nunca puede sacar nada de tu bóveda, abrir una posición ni añadir un destino o un firmante. Un firmante solo se elige entre tus carteras guardadas que probaron su control firmando. Pedirlo no cambia nada al principio: la página da un enlace que la cartera pedida abre para aceptar, con su propia clave. Cuando ha pasado tu plazo y ha aceptado, la solicitud debe activarse dentro de un plazo más; si no, caduca y hay que cancelarla antes de volver a pedirlo. Quitar un firmante también espera tu plazo, y otro firmante puede cancelar la retirada. También puedes exigir la cofirma de un firmante en cada pago: activarla es inmediato, desactivarla espera tu plazo, y quitar tu último firmante también la desactiva. Puedes tener como máximo cinco firmantes.

<a id="my-offers"></a>

### Tus ofertas

Ofertas lista cada oferta que creaste en la red a la que estás conectado y cada oferta cuyo token de posición tienes ahora, la más reciente primero. Cada una muestra el estado que informa el protocolo: abierta, completada, vendida, vencida o cancelada, y los filtros sobre la lista cuentan cada estado. Una solicitud de préstamo figura como vendida cuando su garantía se vendió mediante su anuncio en el mercado antes de que alguien la aceptara: no se abrió ningún préstamo y lo obtenido en la venta fue a la bóveda de quien la creó. Una oferta abierta mantiene en tu bóveda lo que presta o compromete hasta que se completa o se cancela; una vencida lo mantiene ahí hasta que alguien la limpia. Cuando el protocolo cancela una oferta que nada completó, borra sus condiciones, así que la página muestra solo su número y su estado. Si otra billetera tiene el token de posición de una oferta que creaste, aún puedes cancelarla y la devolución llega a ti; si tienes una que creó otra billetera, solo esa billetera puede cancelarla antes de que venza. Debajo de tus ofertas está el libro de ofertas, que se describe a continuación.

<a id="offer-book"></a>

### El libro de ofertas

Debajo de tus ofertas, el libro de ofertas muestra todas las ofertas abiertas de la red, de la más nueva a la más antigua; solo se lee una vez que conectas una billetera. Las pestañas separan los préstamos de un token de los alquileres de NFT, un filtro muestra las ofertas de prestamistas, las solicitudes de prestatarios o ambas, y una vez conectado puedes ocultar tus propias ofertas. Las ofertas más antiguas se cargan con «Mostrar ofertas anteriores»; los filtros se aplican a lo leído, y la línea de recuento dice cuánto es. El libro viene del índice del protocolo, que puede ir unos minutos por detrás de la cadena, así que solo te señala ofertas: abre una para verla tal como la guarda la cadena. Una oferta pasada su vencimiento se marca como vencida; cualquiera puede limpiarla, y lo que bloqueaba vuelve a su creador. Si el índice no se puede leer, el libro lo dice en lugar de mostrar que no hay ofertas.

<a id="offer-detail"></a>

### La página de una oferta

Cada oferta tiene su propia página, leída de la cadena una vez que hay una billetera conectada. Muestra quién la publicó, el importe, lo ya cubierto, la garantía, el plazo y cuándo caduca. Desde ahí puedes tomar entera una oferta de préstamo abierta, con la misma revisión y el mismo consentimiento que en Pedir prestado y Prestar: pedir prestado de la oferta de un prestamista o financiar la solicitud de un prestatario. Cancelar y Limpiar funcionan ahí igual que en tus ofertas. Los alquileres, las ofertas con garantía NFT, las ventas de un préstamo en curso y las ofertas de cierre anticipado se toman por ahora en la app actual, y la página enlaza a ella. Una oferta no queda reservada mientras la revisas; otra persona puede tomarla o cancelarla antes. En una oferta abierta de token por token que publicó, una sección explica por qué aún no se empareja: las ofertas abiertas más cercanas del otro lado del par y lo primero que el propio protocolo rechaza de la más cercana, como la tasa, el plazo o una opción de reembolso. También puede decir que un par se emparejaría ahora y solo espera a que alguien envíe el emparejamiento, o que no hay nada del otro lado. Nunca promete un emparejamiento. Una diferencia de tasa tiene un botón que abre el cambio de la oferta con la tasa que la cierra ya escrita; una diferencia de plazo o de una opción de reembolso exige cancelar la oferta y publicarla de nuevo, porque esos no pueden cambiar.

<a id="offer-cancel"></a>

### Cancelar una oferta

Cancelar en una oferta abierta que creaste la retira del libro y devuelve lo que aún bloquea en tu bóveda: el importe no prestado o el NFT de una oferta de préstamo, la garantía sin usar de una solicitud, o la tarifa prepagada y el margen de una solicitud de alquiler. Una oferta que nada ha completado no puede cancelarse en sus primeros cinco minutos, para que una cancelación nunca compita con una aceptación; la revisión dice cuándo podrá, y levanta el bloqueo por sí sola. La parte ya completada sigue completada. Una oferta vencida tiene un botón Limpiar que devuelve de la misma forma lo que bloqueaba; cualquiera puede limpiar una oferta vencida, y la devolución siempre va a su creador. La revisión dice qué vuelve y adónde: sin modo protegido llega a tu billetera al instante; con él, espera el retraso de tu cuenta en la cola de pagos, o queda en tu bóveda mientras la cuenta está bloqueada. Cuando la app no puede calcular la devolución, como en una oferta ligada a un préstamo en curso, la revisión lo dice y la tarjeta final muestra lo que se movió. Mientras el protocolo está en pausa, cancelar está cerrado. Nada sale de tu billetera y no se pide ninguna aprobación, así que tu billetera pregunta una vez.

<a id="offer-edit"></a>

### Cambiar una oferta

«Cambiar esta oferta», en la página de una oferta de préstamo o solicitud abierta que usted publicó, cambia su rango de tasa, su rango de importe o su garantía sin cancelarla. El plazo y las opciones de reembolso quedan como se publicaron; para cambiarlos, cancele y publique de nuevo. Una solicitud de refinanciación solo puede cambiar su tasa, y una venta o una oferta de cierre anticipado no puede cambiar. El formulario parte de las cifras de la propia oferta. La revisión muestra cada cifra antes y después y lo que se mueve: subir lo que la oferta bloquea mueve la diferencia de su billetera a su bóveda, tras una aprobación de exactamente esa cantidad; bajarlo devuelve la diferencia a su billetera, o a su cola de pagos con el modo protegido activo. Un cambio de tasa no mueve nada. Tras un cambio, la oferta no puede tomarse durante una breve espera, para que nadie la tome con condiciones que no vio. Si alguien toma la oferta completa antes, el cambio se rechaza y nada se mueve. Mientras el protocolo está en pausa, los cambios están cerrados.

<a id="lend-auto"></a>

### Auto-lend: seguir prestando al recibir el reembolso

En Prestar, tras el par, eliges cómo funciona el préstamo: una vez, como una oferta que un prestatario puede tomar, o seguir prestando al recibir el reembolso, lo que configura Auto-lend. Auto-lend es una instrucción permanente, no una oferta. Fijas el importe, el tipo más bajo que aceptas, cuánto prestas sobre el valor de la garantía, el plazo más largo, una fecha de fin opcional y si también prestas a prestatarios que pagan intereses solo por el tiempo que piden prestado. El dinero pasa de tu billetera a tu propia bóveda, reservado para Auto-lend, y un servicio de emparejamiento lo presta a solicitudes de prestatarios que encajan en tus límites. Nada promete que se ejecute. La garantía de cada préstamo se calcula con tu límite a los precios del momento en que se ejecuta. El dinero reembolsado se vuelve a prestar hasta que lo detengas o pase su fecha de fin, y no se acuerda ningún préstamo nuevo que dure más allá de esa fecha. Los términos nuevos esperan un poco antes del primer préstamo. La revisión muestra cada cifra; tu billetera aprueba exactamente el importe y luego una transacción registra los términos y mueve el dinero a la vez. Un par lleva un Auto-lend, y los tuyos aparecen en Posiciones. Mientras el protocolo está en pausa o el emparejamiento o Auto-lend está desactivado en la red, la opción está cerrada y dice por qué. En el modo Avanzado también puedes fijar lo máximo prestado a la vez y el préstamo más pequeño. En Posiciones, cada tarjeta de Auto-lend te permite añadir dinero, retirar el dinero no prestado y detenerlo; al detenerlo puedes retirar el dinero no prestado en el mismo paso. Retirar está cerrado mientras el protocolo está en pausa, y con el modo protegido activado espera tu demora. Desde la misma tarjeta puedes cambiar los límites o volver a iniciar un Auto-lend detenido, añadiendo dinero si quieres. El formulario se abre con los límites registrados ahora; un cambio reinicia la breve espera antes del siguiente préstamo, desactiva el enrutamiento prioritario si estaba activado y deja los préstamos ya hechos con sus propias condiciones. El dinero reembolsado solo se vuelve a prestar mientras permitas que el keeper del protocolo lo haga por ti, un ajuste de la página Keepers; si no, vuelve a ti como un reclamo. La revisión indica cuál se aplica. El dinero prestado en VPFI nunca se vuelve a prestar: cada reembolso vuelve a ti como un reclamo. El préstamo más pequeño no puede superar la cantidad que apartas, y la revisión rechaza un límite de préstamo sobre valor por encima de lo que la red acepta para el par a los precios de hoy. En Posiciones, cada préstamo cuenta entero contra tu máximo a la vez hasta que su reembolso se reclama o se vuelve a prestar, incluso después de reembolsarse una parte. Aunque lo permitas, el keeper del protocolo vuelve a prestar un reembolso solo cuando vale al menos cien veces la comisión de red de hacerlo, y ninguno mientras no pueda valorar esa comisión; un reembolso que omite espera en tus reclamos. Si la red pausa o desactiva Auto-lend más adelante, Posiciones lo indica sobre tus tarjetas: tu instrucción se mantiene, pero no se hace ningún préstamo nuevo con ella hasta que se vuelva a activar. Encima de tus tarjetas de Auto-lend, Posiciones muestra para cada activo prestado cuánto de tu dinero está en préstamos y cuánto espera en tu bóveda. Los importes en activos distintos no se suman, y el dinero detrás de un Auto-lend detenido o terminado se indica aparte, porque no se prestará hasta que lo retires o vuelvas a iniciar ese Auto-lend. Estas cifras cubren solo los ajustes de Auto-lend listados: un Auto-lend detenido sin dinero en espera sale de la lista, pero sus préstamos siguen en curso y cada uno está en su propia página de préstamo. Un préstamo que has vendido sigue contando aquí hasta que se reclama su devolución, aunque ni él ni su devolución sean ya tuyos.

<a id="offers-price-guard"></a>

### Protección ante movimientos de precio

Una oferta de un token contra garantía en token puede llevar una protección ante movimientos de precio. Mientras su oferta espera en el libro, los precios se mueven, y alguien podría tomarla justo cuando el mercado se ha movido a su favor. En la página de la oferta puede fijar un límite entre el 0,5 % y el 50 %: la oferta rechaza entonces ser tomada mientras la relación garantía/principal se haya movido más que ese límite desde que se fijó la protección, o mientras el mercado del par no esté en calma. Cualquiera que mire la oferta ve la protección y si permite tomarla ahora. Fijada en una oferta ya publicada, protege solo desde el momento en que se registra. Nunca mueve nada, y puede cambiarla o quitarla mientras la oferta esté abierta. En el modo Avanzado también puede añadir la protección al publicar una oferta, de modo que esté protegida desde el momento en que entra en el libro.

<a id="risk-access"></a>

### Risk Access: tu nivel de riesgo

Toda cuenta empieza en el nivel de riesgo más bajo, solo activos blue-chip, y solo tú puedes subirlo. Un par necesita el nivel de su token más arriesgado: los tokens blue-chip no necesitan nada, otros tokens líquidos necesitan «Activos líquidos» y un token ilíquido necesita «Cualquier activo, incluidos los ilíquidos» más tu acuerdo con ese par exacto. Cuando aceptar una oferta o publicar una solicitud necesita un paso así, la revisión lo dice en el mismo lugar y lo ofrece como una sola confirmación en la billetera con su propio recibo: qué cambia, a qué pares alcanza, cuándo entra en vigor y que no se mueven fondos. Subir tu nivel, o aceptar un par, puede esperar un periodo que fija el protocolo; para un nivel subido la app muestra la hora en que entra en vigor, leída de la cadena; para un acuerdo dice que el protocolo aún no publica esa hora; y nunca ofrece el mismo paso dos veces, porque un segundo reiniciaría la espera. Bajar tu nivel siempre surte efecto al instante. Cuando el protocolo publica nuevos términos de riesgo, tu nivel y tus acuerdos dejan de contar hasta que los confirmes de nuevo. Si activaste el modo estricto, cada par líquido también necesita tu reconocimiento. Un bloqueo que viene del nivel de riesgo del prestamista se muestra como suyo: nada en tu cuenta lo cambiaría.

<a id="wallet-keys"></a>

### Tu billetera y sus claves

Vaipakam no crea ni guarda billeteras. Necesitas una billetera de autocustodia: una aplicación o un dispositivo que guarda las claves de tu propia cuenta. Nadie aquí puede ver esas claves, mover tus fondos ni recuperar tu acceso, así que si pierdes las claves, pierdes el acceso a los fondos. La aplicación lo dice en el selector de billetera y en Inicio antes de conectar, y su pie de página enlaza una página breve sobre cómo mantener tus claves a salvo. Esa página no nombra ninguna marca de billetera.

Al configurar una billetera, esta muestra una frase de recuperación, una lista de palabras. Escríbela en papel y mantenla en privado. Nunca la escribas en un sitio web, la guardes en línea ni la compartas: nadie de Vaipakam te la pedirá nunca. Comprueba la dirección del sitio y lee lo que muestra tu billetera antes de aprobar nada. Para cantidades grandes es más seguro usar una billetera cuyas claves se quedan en un dispositivo físico aparte, y conviene probar primero con una cantidad pequeña.

En un ordenador, conecta mediante la extensión de navegador de tu billetera, o escanea el código del selector con la billetera de tu teléfono. En un teléfono, abre la aplicación en el navegador propio de tu billetera, o elige «Other» en el selector. Sin billetera puedes seguir leyendo los riesgos clave y las analíticas.

<a id="terms-gate"></a>

### El aviso de los Términos

Cuando hay una versión de los Términos del servicio vigente, la app te pide aceptarla antes de una acción que inicia algo nuevo, como activar el descuento en comisiones, y nombra la acción que lo pidió. Muestra la versión, una huella de su texto y un enlace a esa versión exacta, cuyo texto nunca cambia. Aceptar es una confirmación en la wallet y no mueve fondos. Si la app no puede leer si aceptaste, lo dice y te deja reintentar en lugar de tomarlo como un no. Repagar, cobrar, retirar tus propios activos, cancelar tus propias ofertas y desactivar un consentimiento nunca se bloquean.

El aviso también muestra una lista breve de riesgos clave encima del paso de aceptar, para que leas qué puede salir mal antes de aceptar. Cada revisión que abre un préstamo o un alquiler añade una línea, «Si algo sale mal», que dice qué le pasa a tu parte de ese préstamo, con un enlace a la página de riesgos clave. Esa página también está en el pie de página y no necesita monedero.

<a id="settings"></a>

### Ajustes

Ajustes está al pie del menú. El modo, el tema y el idioma no necesitan billetera y se quedan en este navegador. El tema sigue a tu dispositivo hasta que eliges uno, y un idioma aún sin traducir muestra inglés hasta que se traduzca. Con una billetera conectada, Ajustes muestra qué versión de los Términos de servicio aceptaste en esta red, o que hay una versión en vigor aún no aceptada; se te pide en la primera acción que la necesite, nunca ahí. El ajuste del descuento de comisiones es el mismo que en Inicio. Ajustes también dice qué guarda este navegador para la app, que no se guarda nada secreto y que la app no envía informes de errores ni diagnósticos. Ajustes también puede descargar en un archivo los registros de la app en este navegador, o borrar todo lo que este sitio guarda aquí. Antes de borrar, dice cuántos elementos se eliminarán; borrar desconecta tu billetera, devuelve el modo, el tema y el idioma a sus valores por defecto y luego muestra lo que se eliminó. Tus posiciones en la cadena, tus ajustes de alertas en el servicio de alertas, el sitio informativo y tu app de billetera no se ven afectados.

Ajustes también muestra en palabras tu nivel de riesgo en esta red, si esta red lo aplica y si el modo estricto está activado. Si nuevos términos de riesgo hicieron que tu nivel dejara de contar, puedes confirmarlo de nuevo ahí con un paso en la billetera. Para subir o bajar tu nivel, o activar o desactivar el modo estricto, cambia al modo Avanzado: cada cambio es una confirmación en la billetera con su propio recibo y no mueve fondos. Bajar surte efecto al instante y cierra los pares por encima del nuevo nivel a nuevas ofertas y solicitudes, incluidas las tuyas abiertas; los préstamos que ya tienes no se ven afectados. Subir puede esperar el periodo del protocolo, y la app muestra cuándo cuenta.

Ajustes también enumera las aprobaciones permanentes que tu billetera da al protocolo en esta red: cuánto de un token puede mover sin volver a preguntarte, o una aprobación sobre una colección de NFT o un solo NFT. Cada una puede retirarse con una confirmación en la billetera, que no mueve fondos. La lista revisa los activos sugeridos y cada activo que nombran tus depósitos, préstamos y ofertas aquí, y puedes añadir otro token para revisarlo; una aprobación para cualquier otro token no aparece ahí, así que tu billetera puede mostrar el resto. Si otra aprobación cubre también el mismo activo, como la de toda la colección para un NFT, la revisión indica que sigue en pie tras la retirada.

Ajustes también muestra si los keepers pueden actuar por tu cartera en esta red y qué keepers has aprobado. Todo empieza desactivado. Un keeper actúa solo mientras el acceso de keepers está activado y tiene la acción; un paso sobre un préstamo además requiere que ese préstamo u oferta nombre al keeper. Un keeper nunca recibe tus fondos y no puede reclamar, retirar ni transferir nada. Puedes desactivar el acceso o quitar un keeper con una confirmación en la cartera en cualquiera de los dos modos; para activar el acceso, aprobar un keeper o cambiar lo que puede hacer, cambia al modo Avanzado.

También puedes instalar la app en tu teléfono u ordenador, para abrirla desde la pantalla de inicio o la lista de apps, con accesos directos a Ofertas, Posiciones, Bóveda y Alertas. Usa la opción Instalar app o Añadir a la pantalla de inicio de tu navegador (en iPhone o iPad: Safari, luego Compartir, luego Añadir a pantalla de inicio) o, en modo Avanzado, Instalar la app en Ajustes cuando tu navegador lo ofrezca. La app guarda copias de sus propios archivos de código para abrirse más rápido; tus posiciones y cada cifra se leen siempre de la red.

<a id="rent-review"></a>

### Alquilar: alquilar un NFT

Alquilar, en el menú, muestra los NFT que sus propietarios ofrecen en alquiler en tu red; si en una red de prueba no hay nada, te indica el faucet para conseguir un NFT y tokens de prueba. Un alquiler te da el derecho a usar un NFT durante un número fijo de días, nunca el NFT en sí: sigue en la bóveda del propietario, que te registra como su usuario hasta que termina el alquiler. Abre una oferta y elige «Alquilar este NFT». La revisión muestra lo que pasa de tu billetera a tu propia bóveda: la tarifa diaria de todo el plazo más un margen, una pequeña parte del alquiler que la oferta fijó al publicarse. También muestra la regla de cobro (proporcional, es decir, los días que usas, contando un día empezado como entero, o plazo completo), lo que vuelve si cierras a tiempo, el periodo de gracia y el recargo por demora que se toma del margen. Un alquiler no tiene garantía ni factor de salud. Si tu billetera tiene menos que el alquiler más el margen, la revisión lo dice antes de cualquier paso de billetera. Después tu billetera te pide firmar las condiciones, lo que no cuesta nada, aprobar exactamente ese importe si hace falta y empezar el alquiler, que la app prueba antes en simulación. Al terminar, la app comprueba en la cadena el alquiler iniciado, el pago a tu bóveda y que ahora eres el usuario del NFT.

<a id="rent-risks"></a>

### Alquilar: riesgos

Nunca eres dueño de un NFT alquilado, y tu derecho a usarlo termina con el alquiler. El alquiler y el margen se quedan en tu bóveda para el alquiler y no se pueden retirar mientras esté abierto. Cuando todos los días acordados están liquidados, algo que cualquiera puede hacer, el alquiler se cierra solo y puedes reclamar tu margen. Hasta entonces lo cierras tú, desde su página de posición. Cerrar durante el periodo de gracia cuesta un recargo por demora, tomado del margen; pasado ese periodo el alquiler entra en impago, el alquiler que queda en tu bóveda va al propietario y el margen al protocolo, y no recibes nada de vuelta. Con cobro por plazo completo se debe todo el plazo aunque cierres antes.

<a id="rent-list"></a>

### Alquilar: ofrecer tu NFT en alquiler

En Alquilar, «Ofrecer un NFT en alquiler» abre un formulario breve: la colección (una colección de prueba en una red de prueba, o una dirección pegada), el número del token y, en una colección multitoken, la cantidad; el token en que pagan los arrendatarios; la tarifa diaria, una sola cifra; el plazo en días; la regla de cobro, proporcional o plazo completo; y cuánto tiempo sigue abierta la oferta. No hay campos de garantía ni de tipo: un alquiler no tiene ninguno. La revisión muestra que el NFT pasa de tu billetera a tu propia bóveda, lo que un arrendatario paga por adelantado, la parte de margen que esta oferta fija con el ajuste de hoy, lo que recibes (el alquiler debido, menos la parte del protocolo, que se fija cuando un arrendatario toma la oferta), el periodo de gracia y lo que hace un impago. Si tu billetera no tiene el NFT, la revisión lo dice antes de cualquier paso de billetera. Después tu billetera te pide permitir que el protocolo mueva ese único token (en una colección multitoken, toda la colección solo para esta oferta, retirado después con un paso más) y publicar la oferta, que la app prueba antes en simulación. Al terminar, la app comprueba en la cadena que la oferta quedó registrada y que el NFT llegó a tu bóveda, y enlaza a la página de la oferta.

<a id="rent-list-risks"></a>

### Alquilar: riesgos de ofrecer

El NFT se queda en tu bóveda mientras la oferta está abierta y mientras está alquilado, y no puedes retirarlo hasta que termine la oferta o el alquiler. Mientras nadie lo haya alquilado, puedes cancelar la oferta desde su página pasados sus primeros cinco minutos. Una vez alquilado, el arrendatario tiene el derecho a usar el NFT hasta que termine el alquiler, y no puedes retirárselo antes. El alquiler llega a tu bóveda, menos la parte del protocolo, a medida que se liquida cada día terminado; cualquiera puede liquidarlo. Cuando todos los días acordados están liquidados, el alquiler se cierra solo y el arrendatario puede reclamar el margen. Antes, lo cierra el arrendatario o, pasado el periodo de gracia, cualquiera puede cerrarlo como impago. Si lo cierra el arrendatario, puedes reclamar el alquiler aún no liquidado y cualquier recargo por demora, menos la parte del protocolo, y el resto del margen vuelve al arrendatario. En un impago puedes reclamar el alquiler restante, menos esa parte, y el margen va al protocolo. Una pausa detiene la liquidación diaria y retrasa las fechas del recargo y del impago, pero nunca alarga el uso del arrendatario. Una oferta que caduca deja el NFT en tu bóveda hasta que se cierra.

<a id="rent-request"></a>

### Alquilar: pedir un NFT en alquiler

En Alquilar, Publicar una solicitud de alquiler abre el mismo formulario breve que una oferta, redactado para ti como arrendatario: la colección y el número del token (y, en una colección multitoken, la cantidad), el token en que pagas, la tarifa diaria como una sola cifra, el plazo en días, la regla de alquiler y cuánto tiempo sigue abierta la solicitud. La revisión muestra que el alquiler de todo el plazo y un margen pasan ahora de tu billetera a tu propia bóveda, la parte de margen que esta solicitud fija con el ajuste de hoy, que el plazo empieza cuando un propietario acepta la solicitud y que un propietario que la acepta inicia el alquiler de inmediato, sin ningún paso más por tu parte. Si tu billetera tiene demasiado poco, o ya tiene ese NFT, la revisión lo dice antes de cualquier paso en la billetera; un token que aún no existe se señala. Después tu billetera aprueba exactamente el alquiler y el margen y publica la solicitud, que la app prueba antes como simulación. Luego la app comprueba en la cadena que la solicitud quedó registrada y que el alquiler y el margen llegaron a tu bóveda, y enlaza la página de la solicitud.

<a id="rent-request-risks"></a>

### Alquilar: riesgos de una solicitud de alquiler

El alquiler y el margen se quedan en tu bóveda mientras la solicitud está abierta, y no puedes retirarlos hasta que la canceles o termine. Mientras ningún propietario la haya aceptado, puedes cancelar la solicitud desde su página pasados sus primeros cinco minutos, y vuelven a tu billetera. Un propietario que la acepta inicia el alquiler de inmediato con exactamente estas condiciones: tienes el derecho a usar el NFT, nunca el NFT en sí. Cuando todos los días acordados están liquidados, algo que cualquiera puede hacer, el alquiler se cierra solo y puedes reclamar tu margen; hasta entonces, ciérralo desde su página de posición. Cerrar tarde cuesta un recargo por retraso tomado del margen, y si entra en impago el alquiler va al propietario y el margen al protocolo. Una solicitud que caduca deja el alquiler y el margen en tu bóveda hasta que se cierre. La parte del margen es el ajuste del protocolo cuando la solicitud se registra: si cambia después de tu revisión, uno más alto se rechaza cuando tu billetera aprobó exactamente este importe y se cobra cuando una aprobación anterior lo cubre, y el resultado indica lo que se movió.

<a id="rent-take"></a>

### Alquilar: aceptar la solicitud de un arrendatario

La solicitud de un arrendatario pide alquilar un NFT con condiciones fijas, y el arrendatario ya ha puesto el alquiler y un margen en su propia bóveda. Su página lo indica y ofrece «Da tu NFT en alquiler». La revisión muestra que el NFT pasa de tu billetera a tu propia bóveda, quién es el arrendatario y que obtiene desde ahora, durante el plazo, el derecho a usarlo, nunca el NFT en sí. También muestra la tarifa diaria, el plazo y la regla de alquiler que fija la solicitud, el alquiler y el margen que ya están en la bóveda del arrendatario, lo que recibes (el alquiler, menos la parte del protocolo, que se fija cuando empieza el alquiler, en tu bóveda a medida que se liquida cada día terminado, y el resto al cierre), el periodo de gracia y lo que hace un impago. Si tu billetera no tiene ese NFT, o tiene muy pocas unidades, la revisión lo dice antes de cualquier paso de billetera, y vuelve a leer por sí sola en cuanto lo tenga. Después tu billetera te pide firmar las condiciones, lo que no cuesta nada, permitir que el protocolo mueva ese único token (en una colección multitoken, toda la colección solo para este alquiler, retirada después en un paso más) y empezar el alquiler, que la app prueba antes en simulación. Al terminar, la app comprueba en la cadena el alquiler iniciado, que el NFT llegó a tu bóveda y que tu bóveda registra al arrendatario como su usuario, y enlaza al alquiler.

<a id="rent-take-risks"></a>

### Alquilar: riesgos de aceptar una solicitud

El NFT se queda en tu bóveda durante todo el alquiler, y no puedes retirarlo mientras esté abierto. El arrendatario tiene el derecho a usarlo hasta que termina el alquiler, y no puedes quitárselo antes. Las condiciones son las de la solicitud: no puedes cambiar la tarifa diaria, el plazo, la regla de alquiler ni el margen. El alquiler llega a tu bóveda, menos la parte del protocolo, a medida que se liquida cada día terminado; cualquiera puede liquidarlo. Cuando todos los días acordados están liquidados, el alquiler se cierra solo y el arrendatario puede reclamar el margen. Antes, lo cierra el arrendatario o, pasado el periodo de gracia, cualquiera puede cerrarlo como impago. Si lo cierra el arrendatario, puedes reclamar el alquiler aún no liquidado y cualquier recargo por demora, menos la parte del protocolo, y el resto del margen vuelve al arrendatario. En un impago puedes reclamar el alquiler restante, menos esa parte, y el margen va al protocolo. Una pausa detiene la liquidación diaria y retrasa las fechas del recargo y del impago, pero nunca alarga el uso del arrendatario. Una solicitud que no registró margen propio toma el ajuste de hoy cuando empieza el alquiler.

<a id="rent-close"></a>

### Alquilar: cerrar un alquiler

La página de un alquiler en curso te ofrece, como arrendatario, Cerrar el alquiler. Cerrar paga el alquiler debido y cualquier recargo por demora con el alquiler y el margen que prepagaste en tu propia bóveda, así que no se toma nada de tu billetera y no hay aprobación. La revisión muestra el alquiler debido si se cierra ahora y en un momento poco después, contado según la regla del alquiler (prorrateado: los días usados desde el inicio, un día empezado cuenta entero, menos los días ya liquidados; plazo completo: cada día acordado aún no liquidado), los días ya liquidados, cualquier recargo, lo que vuelve a ti como reclamo y lo que recibe el propietario: el alquiler y el recargo, menos la parte del protocolo. Si el prepago no alcanza para el cierre, la revisión lo dice antes de que se abra tu billetera. Después tu billetera te pide una sola vez cerrar el alquiler, que la app prueba primero en simulación. Luego la app comprueba en la cadena que el alquiler se cerró, el reclamo registrado para ti y que tu uso terminó. Lo que vuelve se cobra en la página Claims.

<a id="rent-close-risks"></a>

### Alquilar: riesgos de cerrar

Cerrar termina tu derecho a usar el NFT en el acto, aunque queden días acordados, y no se puede deshacer. El alquiler se cuenta cuando el cierre se confirma, así que un día que empieza antes se paga entero; con plazo completo se paga cada día acordado aún no liquidado, por pronto que cierres. Tras el fin del plazo se toma un recargo por demora de tu margen: el 1 % del alquiler total más el 0,5 % por cada día de retraso, como máximo el 5 % y nunca más que el margen. Pasado el periodo de gracia el protocolo rechaza el cierre; el alquiler termina entonces cuando sus días restantes se liquidan uno a uno, algo que cualquiera puede hacer, o en impago, lo que ocurra primero. El momento posterior que muestra la revisión no es un plazo ni un límite: un cierre que se confirma más tarde se cuenta entonces, así que se puede cobrar más alquiler o un recargo mayor y volverte menos. Lo que vuelve se queda en tu propia bóveda como reclamo hasta que lo cobres.

<a id="rewards-programme"></a>

### Recompensas: ¿funciona el programa aquí?

En la parte superior de la página Recompensas, una frase dice si el programa de recompensas funciona en tu red: funciona y tiene VPFI para pagar recompensas; funciona, pero ahora no tiene nada para pagarlas; no tiene fecha de inicio; empieza en un momento indicado; o la red ha salido de la red de recompensas, así que allí no se puede reclamar nada nuevo. Si la red no tiene un rol de recompensas asignado, dice que allí todavía no puede cerrarse ni reclamarse ningún día de recompensas. Un reclamo paga solo con VPFI ya reservado para recompensas en esa red. En una red financiada desde la red principal de VPFI, el VPFI enviado para un día concreto también puede pagar las recompensas de ese día; la frase no lo cuenta, así que allí nunca dice que nada puede pagar. Si un dato detrás de la frase no se puede leer, la página lo dice y nunca muestra el programa como en marcha. Mientras el protocolo está en pausa, la página lo dice: los reclamos de recompensas y los retiros se detienen, mientras que el reembolso total y parcial y añadir garantía siguen abiertos. Las recompensas son un reembolso por tu propio uso del protocolo, nunca un rendimiento por tener VPFI.

<a id="rewards-vpfi"></a>

### Recompensas: el VPFI en tu bóveda

Recompensas, en el menú, muestra tus recompensas en esta red, tu VPFI y tu consentimiento al descuento en comisiones. Tus recompensas son los reembolsos por uso que muestra Home y se reclaman igual. Debajo, la página muestra tu VPFI: en tu wallet, contado en tu propia bóveda, libre para retirar ahora y retenido para préstamos, ofertas, reclamos o pagos. El VPFI contado fija tu nivel de descuento en comisiones, y el nivel reduce tus comisiones solo mientras tu consentimiento está activado. El VPFI enviado directamente a tu bóveda, sin un depósito, no se cuenta y nunca sube tu nivel; la página lo muestra y te remite a la página Vault para adoptarlo. «Depositar VPFI» mueve VPFI de tu wallet a tu propia bóveda, que solo tu wallet controla, después de que aceptes los Términos si aún no lo has hecho; el primer depósito crea la bóveda. «Retirar VPFI» devuelve a tu wallet el VPFI libre. Cada revisión dice qué hace el movimiento con tu nivel y si tu consentimiento está activado, y después la app comprueba el resultado en la cadena. En una red donde el VPFI no está configurado, la página lo dice y no ofrece ninguna de las dos cosas. Solo el VPFI de tu bóveda en la red de origen del VPFI fija tu nivel; las demás redes aplican una copia del nivel calculado allí, así que en ellas la página y cada revisión dicen que mover VPFI no cambia ningún nivel.

<a id="rewards-vpfi-risks"></a>

### Recompensas: riesgos de mover VPFI

Tu nivel no es tu saldo de hoy. Es cero hasta que tu tenencia actual haya durado un número mínimo de días. Después sigue un promedio de tus saldos diarios que da más peso a los días recientes. Aparte, nunca supera el nivel más bajo que tuviste en algún día de tu tenencia actual, mirando atrás como mucho 30 días. Así que un depósito sube tu nivel solo con el tiempo, y un aumento breve no lo eleva. Retirar parte de tu VPFI contado puede bajar tu nivel, y retirarlo todo reinicia tu tiempo de tenencia desde tu próximo depósito. El VPFI retenido para un préstamo, oferta, reclamo o pago no se puede retirar hasta que se libere, y el retiro de una cuenta protegida espera antes su plazo. El retiro de una cuenta protegida cambia tu VPFI contado y tu nivel solo cuando se libera, y uno cancelado no cambia ninguno de los dos. El VPFI en tu bóveda no es garantía y no respalda ningún préstamo. El protocolo no vende VPFI, no le pone precio y no paga nada por tenerlo.

<a id="rewards-tier"></a>

### Recompensas: tu nivel de descuento en comisiones

Debajo de tu VPFI, la página muestra el nivel de descuento que el protocolo aplica ahora a tus comisiones, leído del propio protocolo, y cuánto les quita. Mientras tu consentimiento al descuento en comisiones esté desactivado, no se aplica ningún nivel. Una tenencia nueva cuenta del todo solo con el tiempo, así que la página dice cuándo las reglas de tenencia mantienen tu nivel por debajo del que daría solo tu VPFI contado. En la red de origen del VPFI, una tabla muestra cada nivel: el VPFI contado que requiere, su descuento, y la comisión de inicio del préstamo y la comisión sobre los intereses ganados con ese descuento, calculadas con los ajustes actuales de la red. Cada nivel empieza en su cifra, salvo el más alto, que empieza justo por encima. Ningún descuento supera nunca la mitad de una comisión. En otras redes la página muestra el nivel enviado desde la red de origen, y la tabla no se muestra. La página nombra la regla de tenencia que frena su nivel y, con el consentimiento desactivado, dice qué nivel se aplicaría con él activado.

<a id="rewards-tier-elsewhere"></a>

### Recompensas: tu nivel en otras redes

Tu nivel de descuento en comisiones se calcula en la red de origen de VPFI, y cada otra red que atiende el protocolo guarda una copia enviada desde allí. En la red de origen, la página Recompensas muestra el nivel registrado para enviar y, para cada otra red, lo último que esta red le envió y si aún se le debe algo. El protocolo envía un nivel más bajo a su propio coste, para que un descuento nunca sobreviva a tu VPFI. Un nivel más alto, un primer descuento o un nivel bajo una nueva tabla de niveles solo sale cuando alguien paga su comisión de mensaje; hasta entonces la otra red conserva lo último que recibió, y una copia bajo una tabla de niveles anterior cuenta allí como ningún descuento. Cuando tu nivel ha subido desde el último registro, la página lo dice y ofrece Actualizar tu registro, que solo cuesta gas de red. Enviar a otras redes paga entonces la comisión de cada red a la que aún se le debe tu nivel, mostrada antes de firmar, más un pequeño margen; lo que los mensajes no usan vuelve en la misma transacción. Fuera de la red de origen, la página dice que un nivel más alto se envía desde allí. Advanced también muestra el número de cada registro, su versión de tabla de niveles y cuándo caduca. Si una copia ha llegado y se aplica en otra red se consulta en esa red, no aquí. Cada otra red también deja de contar una copia cuando supera su propia antigüedad máxima (60 días salvo que esa red fije otra), lo que puede terminarla antes del fin que lleva el mensaje.

<a id="rewards-vpfi-sign"></a>

### Recompensas: firmar en lugar de aprobar

Si tu billetera ya aprobó Permit2 para VPFI, un contrato compartido que muchas aplicaciones usan para mover tokens con una firma, la revisión del depósito de VPFI ofrece «Firmar en lugar de aprobar». Entonces firmas una transferencia única de exactamente el importe, válida 30 minutos, y envías el depósito: dos pasos en la billetera y ninguna aprobación al protocolo. La firma se puede usar una vez, solo en una transacción que envíe tu propia billetera y solo hacia tu propia bóveda; si no se usa, caduca. La aplicación nunca te pide aprobar Permit2 en sí, porque esa aprobación es indefinida y se comparte con otras aplicaciones. Sin ella, la revisión mantiene la aprobación habitual de exactamente el importe. En una red sin Permit2 no se ofrece esta opción.

<a id="desk-markets"></a>

### Rate desk: mercados y escaleras de tipos

El Rate desk, en Avanzado del menú, muestra las ofertas abiertas de préstamos de tokens en esta red agrupadas en mercados: un token prestado contra un token como garantía, a un plazo. Cada mercado muestra cuántas ofertas de prestamistas y solicitudes de prestatarios contiene y el mejor tipo de cada lado. Al elegir un mercado ve su escalera de tipos: ofertas de prestamistas desde el tipo más bajo hacia arriba y solicitudes de prestatarios desde el más alto hacia abajo. Cada tipo muestra cuántas ofertas hay en él y sus importes abiertos sumados. Esa suma es profundidad, no un importe que pueda tomar de una vez: cada oferta se sigue aceptando por separado, con su propia garantía y condiciones. El tipo medio queda a mitad entre los dos mejores tipos; lo calcula la app, el protocolo no lo informa. El desk lee el índice del protocolo, que puede ir unos minutos por detrás de la cadena, y la página propia de una oferta la comprueba en la cadena antes de que la acepte. Las órdenes firmadas se cuentan en los mercados y se listan debajo de la escalera, aparte de ella. En el modo Básico una tarjeta arriba dice qué es la página y enlaza Borrow y Lend, que hacen lo mismo paso a paso.

<a id="desk-signed-book"></a>

### Rate desk: órdenes firmadas de un mercado

Debajo de la escalera de un mercado, el Rate desk lista las órdenes firmadas de todos los creadores en ese mercado, tal como las lista el libro de ofertas: las de prestamistas desde la tasa más baja hacia arriba y las de prestatarios desde la más alta hacia abajo. Cada una muestra sus términos, quién la firmó (o que fuiste tú), cuándo caduca y en qué punto está en la cadena: abierta, llenada en parte con lo que queda, llenada del todo o cancelada, detenida porque se canceló su nonce, o caducada. Una orden firmada no aparta nada, así que cada orden que aún puede llenarse muestra también si el vault de su creador tiene libre ahora lo que tomaría un llenado, o cuánto le falta. Las órdenes de un mismo creador comparten ese vault y cada una se mide sola contra él, así que un llenado puede usar fondos que otra orden necesita. Una orden abierta que firmó otra persona tiene un botón «Review a fill». Abre la misma revisión que aceptar una oferta, con cifras que el protocolo calcula para este llenado: quién la firmó y lo que el llenado toma del vault del creador frente a lo que ese vault tiene libre ahora. Un llenado toma la orden entera en una sola transacción: si alguien la llena antes o su creador la cancela, tu llenado falla y no se abre ningún préstamo. Si el vault del creador tiene demasiado poco, la revisión lo dice y no se puede enviar nada. La revisión también muestra la comprobación de acceso por riesgo del protocolo para este llenado. Si el ajuste de riesgo del propio creador ya no cubre el par, lo dice y no se puede enviar nada, porque ningún paso tuyo lo resuelve. Si el tuyo no lo cubre, la revisión ofrece el paso que lo resuelve antes de que firmes nada. Donde esa comprobación no puede leerse, se hace en la prueba previa después de que firmes; si allí la rechaza, no se envía nada y se ofrece el paso que la resuelve cuando el rechazo es tuyo. Una orden ya llenada en parte no puede llenarse aquí, y tampoco una tuya. Cuando la cadena reemplaza algunos bloques recientes, el libro de ofertas vuelve a comprobar las órdenes que guarda y deja algunas fuera de esta lista hasta terminar; la página dice entonces cuántas están retenidas.

<a id="desk-match"></a>

### Rate desk: cruzar un solapamiento

Cuando la mejor oferta de un prestamista en un mercado no pide más de lo que paga la mejor solicitud de un prestatario, los dos lados se solapan. Un cruce también necesita una tasa que ambos lados acepten, porque cada oferta indica un rango de tasas; si ningún rango de un prestamista coincide con el de un prestatario, la banda dice que no se puede cruzar nada. Debajo de la escalera, una banda de cruce muestra entonces un par que el protocolo confirma que puede cruzarse ahora: la oferta del prestamista y la solicitud del prestatario, el importe, el punto medio de las tasas que ambos aceptan, la garantía que bloquea el prestatario y lo máximo que puede ser tu parte. Cualquiera puede enviar el cruce. Abre el préstamo entre quienes publicaron las ofertas; tú no tomas ningún lado ni mueves fondos tuyos a él. Pagas el gas, y una pequeña parte de la comisión de apertura que paga el prestatario te llega, solo si el cruce se confirma. La parte mostrada es lo máximo que puede ser, porque un descuento de comisión o una reducción por invitación del prestatario, que se fijan solo en el cruce, la reducen. Otra persona puede cruzar o tomar cualquiera de las ofertas antes: si eso agota una oferta, tu cruce falla y no mueve nada, y si queda una parte, tu cruce puede abrir un préstamo menor y pagar una parte menor. El cruce es un ajuste del protocolo que cada red puede desactivar; mientras está desactivado, la banda lo dice. Después, la app comprueba en la cadena que el préstamo se abrió y cuánto te llegó. Se dejan fuera los pares que incluyen una oferta que publicaste, porque cruzar tu propia oferta pondría tus propios fondos en el préstamo.

<a id="offer-terms-wait"></a>

### Cuando una oferta se acaba de publicar o cambiar

Una oferta o solicitud solo se puede tomar cuando sus condiciones llevan unos segundos vigentes desde que se publicó o se cambió por última vez. Si la abre antes, la revisión indica cuánto tiempo deben mantenerse las condiciones y aproximadamente cuánto falta, y no muestra ningún paso para firmar. No tiene que hacer nada: la revisión vuelve a comprobar por sí sola y le deja continuar cuando se cumple el tiempo. No se envía nada mientras espera.

<a id="desk-tape"></a>

### Rate desk: sus ofertas, préstamos recientes y tipos acordados

Debajo de la escalera de un mercado, el Rate desk muestra tres cosas más. Primero, sus propias ofertas en esa escalera, con cuánto de cada una se ha tomado y cuánto sigue abierto, según lo registró el índice por última vez; la página propia de una oferta lo comprueba en la cadena. Segundo, los préstamos recientes del mercado, los más nuevos primero: cada línea es un préstamo acordado en este mercado, al tipo y por el importe fijados al abrirse, y los reembolsos o prórrogas posteriores no lo cambian. Tercero, un gráfico de los tipos a los que se acordaron préstamos en los últimos 7, 30 o 90 días, o en todo el período. Cada escalón es el tipo del último préstamo acordado en su periodo, y la barra sombreada abarca el tipo más bajo y el más alto de ese periodo. Un hueco significa que entonces no se acordó ningún préstamo, así que no se dibuja nada sobre él. La línea discontinua es el tipo medio actual de la escalera, calculado por la app, y las mismas cifras aparecen en una tabla bajo el gráfico. Cuando el índice no puede confirmar el plazo de un préstamo, no lo coloca en ningún mercado; el desk indica cuántos préstamos así tiene el par de tokens.

<a id="desk-history"></a>

### Rate desk: tus préstamos vivos y tu historial

Debajo de la actividad de un mercado, el Rate desk muestra tus préstamos vivos en ese mercado. Provienen de la lectura que la propia app hace de tus posiciones en la cadena, la misma que usa Posiciones. Cada uno indica el lado que tienes, el importe y la tasa, y su factor de salud o que no hay lectura, y abre la página del préstamo, donde lo gestionas. Debajo está tu historial: cada préstamo de tokens con garantía en tokens en el que has tenido un lado, en cualquier estado, del más reciente al más antiguo, de veinte en veinte. El estado mostrado es el registro del índice, que puede ir por detrás de la cadena; la página del préstamo es la que cuenta. "Mostrar préstamos anteriores" solo aparece si de verdad los hay, y si el historial no se puede leer el desk lo dice en lugar de mostrar una lista vacía.

<a id="desk-ticket"></a>

### Rate desk: el ticket de orden

Bajo la escalera de un mercado, el Rate desk tiene un ticket de orden. Con él publicas una oferta para prestar o una solicitud para pedir prestado en ese mercado, sin pasar por los pasos guiados. El mercado ya fija los dos tokens y el plazo. Tú eliges tu lado, el importe, la garantía, el tipo, cuánto tiempo sigue abierta y cómo puede llenarse. Si permites que se llene por partes, también fijas el menor llenado individual: una oferta de un solo tamaño siempre se llena entera. El tipo es un tipo exacto, no un mínimo ni un máximo: un emparejamiento necesita que el rango de tipos de la otra parte lo incluya. El ticket muestra solo lo primero que lo impide, bajo el botón, para que arregles una cosa cada vez. "Fill to balance" escribe todo el saldo de tu wallet del token que bloquearías, exacto. El ticket también indica los términos que fija por ti y las comisiones a las tarifas de hoy. Publicado, va a la cadena: pagas gas, y lo que bloqueas espera en tu propio vault hasta un emparejamiento. También puedes firmarlo sin gas, como explica la sección siguiente. "Review" abre la misma revisión que usan las páginas Pedir prestado y Prestar, donde aceptas y confirmas.

<a id="desk-sign"></a>

### Rate desk: firmar una orden sin gas

En el ticket de orden puedes elegir "Signed without gas" en lugar de publicar. Firmas los términos de la orden en tu wallet, la app envía la orden firmada al libro de ofertas y nada llega a la cadena hasta que alguien la llena. No se aparta nada: cuando alguien la llena, el importe o la garantía se toma de tu propio vault en ese momento, y el llenado falla si tu vault no puede cubrirlo. Una orden firmada se llena entera, de una vez, y debe vencer: "Until taken or cancelled" no está permitido, porque solo una cancelación en la cadena la detendría. La revisión muestra exactamente la orden que firmarás: cuándo vence, qué tomaría un llenado de tu vault y cuánto de ese token tiene libre tu vault ahora. Si tiene demasiado poco, la revisión te dice cuánto añadir; no te detiene. Tras aceptar y firmar, muestra la respuesta del libro de ofertas: listada, rechazada con su motivo, o desconocida. Si la respuesta es desconocida, la app conserva la orden firmada para que puedas enviarla de nuevo. Una orden listada aparece en tus órdenes firmadas, donde puedes cancelarla en la cadena.

<a id="desk-signed"></a>

### Rate desk: tus órdenes firmadas

Una orden firmada es una oferta que aceptas firmándola, sin pagar gas. El libro de ofertas guarda tu firma, y nada llega a la cadena hasta que alguien la llena. Bajo el ticket de orden de un mercado, el Rate desk lista las órdenes firmadas de tu wallet en ese mercado, tal como las lista el libro de ofertas, y comprueba cada una en la cadena: abierta, parcialmente llenada por emparejamientos (el resto aún puede llenarse hasta que la canceles), llenada del todo o cancelada, detenida porque su nonce se canceló, o vencida. No se aparta nada para una orden firmada: un llenado toma el importe o la garantía de tu propio vault en ese momento, y falla si tu vault no lo cubre. Quitar una orden del libro de ofertas no la detendría, porque cualquiera que ya tenga la firma puede seguir enviándola. La única forma de detener una antes de que venza es cancelarla en la cadena, lo que cuesta gas y no devuelve nada, ya que no se retenía nada. Puedes cancelar una orden o, cuando varias de tus órdenes abiertas comparten un nonce, todas a la vez; eso también detiene cualquier otra orden que firmaste con ese nonce, en cualquier mercado. Un llenado enviado antes de tu cancelación aún puede llegar primero. Cuando la cadena reemplaza algunos bloques recientes, el libro de ofertas vuelve a comprobar tus órdenes y las deja fuera de la lista compartida hasta terminar. Esa orden se marca aquí. Su estado se sigue leyendo de la cadena y, mientras la cadena la muestre abierta, quien ya tenga su firma aún puede llenarla y tú aún puedes cancelarla.

<a id="console-source"></a>

### Consola del protocolo: de dónde vienen los ajustes

La Consola del protocolo muestra los ajustes e interruptores del protocolo en la red que estás viendo. Es pública y de solo lectura: no necesitas cartera y nada se puede cambiar allí. La página muestra la copia guardada del índice solo mientras tiene menos de un día y no se ha quedado atrás de un cambio de gobernanza; si no, lee los ajustes directamente de la cadena y dice por qué. Si no se puede usar ninguna respuesta, los ajustes se muestran como desconocidos, nunca como sin definir ni como cero. Un cambio de ajuste nunca cambia el precio de un préstamo ya abierto.

<a id="console-switches"></a>

### Consola del protocolo: interruptores y la pausa global

Cada interruptor aparece con su clase y lo que detiene. Los interruptores de nuevas posiciones solo detienen nuevas ofertas y préstamos. Los de ciclo de vida detienen también una función en los préstamos abiertos, mientras el reembolso, añadir garantía y los reclamos siguen abiertos. Los interruptores de keepers solo cambian quién ejecuta un paso; siempre puedes ejecutarlo tú. La pausa global se lee en vivo: mientras está activa se detienen las nuevas posiciones, los reclamos, los retiros, las liquidaciones y los impagos, pero el reembolso total y parcial y añadir garantía siguen abiertos. Un interruptor que la página aún no lee se nombra igualmente, con su estado como no leído. Una pausa administrativa larga abre una vía de escape que devuelve lo que está libre en tu bóveda, y la Consola dice cuándo se abre.

<a id="recover-adopt"></a>

### Recuperar: adoptar un activo enviado directamente a tu bóveda

Tu bóveda solo cuenta lo que llega a través del protocolo: un depósito, un préstamo, un cobro. Un token o NFT enviado directamente a la dirección de tu bóveda, desde una cartera o un exchange, queda allí sin contar, así que no puedes retirarlo. La página Recuperar muestra la cifra del propio protocolo de lo que queda sin contar. Si lo enviaste tú, adóptalo: indicas la dirección de origen, lees la declaración y escribes CONFIRM, luego la firmas y envías la adopción. Nada se mueve; el activo pasa a contar como tuyo y solo sale mediante un retiro ordinario. El protocolo vuelve a revisar el origen al confirmar. Si el filtro de sanciones lo marca, no se acredita nada y tu bóveda queda bloqueada hasta que esa dirección salga de la lista, por eso la app nunca envía una adopción para un origen que el filtro ya marca. Adoptar está cerrado mientras el protocolo está en pausa, para una cartera reemplazada y para una cuenta de contrato. Nunca adoptes lo que otra persona te envió.

<a id="recover-disown"></a>

### Recuperar: renunciar a un activo

Si llegó a tu bóveda algo que no reclamas, renuncia a ello. Renunciar deja constancia en la cadena, a la vista de todos, de que no lo reclamas. No mueve ni acredita nada, y el activo sigue en tu bóveda sin contar. No pide declaración, firma ni filtro de sanciones, y sigue abierto mientras el protocolo está en pausa, para una cartera reemplazada y para una bóveda bloqueada por una adopción anterior.

<a id="analytics-figures"></a>

### Analítica: las cifras públicas del protocolo

La página Analítica muestra las cifras del propio protocolo en una red, sin necesidad de cartera: préstamos abiertos, préstamos y ofertas creados desde el inicio, las carteras que participaron, el tipo medio acordado, el valor en préstamos abiertos y los totales prestados desde el inicio. Elige cualquier red que sirva la app. Cada cifra se lee del contrato del protocolo en un mismo bloque, y la página indica qué bloque, su antigüedad y el bloque en que empezó este despliegue, donde empiezan los contadores. Una cifra que no se pudo leer lo dice en lugar de mostrar cero, y un tipo sin nada que dividir dice que aún no hay ninguno. Los valores están en la moneda de referencia del protocolo, valorados ahora con su propia regla; un activo que no puede valorar cuenta como nada en un total, y la página nombra ese activo y lista sus importes. El interés cuenta lo que pagaron los prestatarios; la garantía que recibió un prestamista tras un impago no es interés. La página no muestra un porcentaje de impagos: el contador del protocolo para él también cuenta los préstamos cerrados tras un reembolso ordinario, así que no distingue un impago de un cierre normal.

<a id="analytics-fees"></a>

### Analítica: las comisiones y la tesorería

La sección de comisiones muestra la parte de la tesorería sobre el interés y la comisión de inicio del préstamo tal como están fijadas ahora, y las comisiones cobradas desde el inicio, en el último día y en la última semana. Cada comisión se valora en la moneda de referencia en el momento en que se cobró, así que un cambio de precio posterior no la mueve; una comisión que el protocolo no pudo valorar entonces cuenta como nada. Las cifras del día y de la semana cuentan como mucho un número fijo de las comisiones más recientes, así que con más que eso en el periodo quedan por debajo de la cifra real. La página nombra y enlaza la tesorería a la que el código de bóveda actual paga las comisiones. Una bóveda que sigue con código anterior paga a la tesorería que nombra su propio código, y las comisiones que llegaron antes al contrato del protocolo siguen allí, así que la página también muestra lo que guarda el contrato, contando solo activos de préstamos abiertos. La tesorería no se invierte para obtener un rendimiento.

<a id="analytics-vpfi"></a>

### Analítica: el token VPFI

La sección VPFI de la página Analítica lee el token que el protocolo indica en la red elegida: su nombre, símbolo, decimales y suministro. VPFI se emite en una sola red, su red de origen. Allí la página también muestra el tope escrito en el token, lo que aún puede acuñarse bajo él, la cantidad acuñada en el lanzamiento, el acuñador y el propietario del token. Solo el acuñador puede acuñar, y solo el propietario puede cambiar el acuñador. En cualquier otra red la página muestra el VPFI que hay allí y dice que el tope pertenece a la red de origen, donde cada VPFI de allí está respaldado por uno bloqueado. Debajo están las direcciones de VPFI en cada red que sirve la app y la asignación publicada del tope de 230.000.000: cada línea es lo máximo que puede acuñarse para ella, y la reserva del 24% está sin decidir, sin acuñar nada hasta que la gobernanza elija.
