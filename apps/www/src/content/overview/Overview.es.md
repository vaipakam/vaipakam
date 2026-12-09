# Bienvenido a Vaipakam

Vaipakam es una plataforma de préstamos vault-to-vault. Prestas activos
y ganas intereses. Tomas activos prestados y aportas garantía.
Alquilas NFTs y el propietario cobra renta diaria. Todo ocurre
directamente entre dos billeteras, con los contratos inteligentes
manteniendo los activos en vault hasta que termina el préstamo o el
alquiler.

Esta página es el **recorrido amigable**. Si buscas más profundidad
técnica, usa la pestaña **Guía de usuario** para ayuda pantalla por
pantalla, o la pestaña **Técnico** para el whitepaper completo. Si
solo quieres saber "qué es esto y cómo lo uso" — sigue leyendo.

---

## Lo que puedes hacer

Vaipakam es para cuatro tipos de personas:

- **Prestamistas** — tienes un activo (USDC, ETH, USDT, etc.) sin uso.
  Te gustaría que generara intereses sin renunciar a la seguridad.
  Publicas una oferta de prestamista; un prestatario la acepta; ganas
  intereses según tus condiciones.
- **Prestatarios** — necesitas efectivo durante unos días, semanas o
  meses y no quieres vender tu garantía (porque crees que va a subir,
  o porque es un NFT del que no puedes desprenderte). Aportas tu
  garantía; recibes el préstamo; lo devuelves a la tasa acordada.
- **Propietarios de NFT** — tienes un NFT valioso que otorga utilidad
  dentro de un juego o una app. Venderlo significaría perder esa
  utilidad para siempre. Alquilarlo permite que otra persona lo use
  unos días mientras tú conservas la propiedad y cobras la renta
  diaria.
- **Inquilinos de NFT** — quieres acceso temporal a un NFT (un
  artículo de juego, un pase de membresía, un dominio) sin pagar el
  precio completo. Lo alquilas, lo usas durante el periodo, y el
  propietario conserva el activo.

No te registras. No rellenas un perfil. Conectas una billetera y
puedes prestar, pedir prestado o alquilar.

---

## Cómo funciona un préstamo (ejemplo concreto)

Supongamos que tienes **1.000 USDC** quietos en tu billetera en Base.
Te gustaría ganar intereses. Aquí está el ciclo completo.

### Paso 1 — Crear una oferta

Abres la app de Vaipakam, conectas tu billetera y haces clic en
**Crear oferta**. Eres prestamista, así que rellenas:

- Estoy prestando **1.000 USDC**
- Quiero **8% APR**
- Garantía aceptable: **WETH**, con **LTV máximo del 70%**
- Duración del préstamo: **30 días**

Firmas una transacción. Tus 1.000 USDC se mueven de tu billetera a
tu **vault personal** (una bóveda privada que solo tú controlas).
Permanecen ahí hasta que un prestatario acepte tu oferta.

### Paso 2 — Un prestatario acepta

Tal vez una hora después, otra persona ve tu oferta en el **Libro
de ofertas**. Tiene WETH y quiere pedir prestado USDC usando ese WETH
durante un mes. Hace clic en **Aceptar** y aporta WETH por valor,
digamos, de 1.500 $ (un LTV de aproximadamente 67% — por debajo de
tu límite del 70%, así que la oferta se acepta).

En el momento que acepta:

- Tus 1.000 USDC se mueven de tu vault al suyo
- Su WETH queda bloqueado en su vault como garantía
- Ambos recibís un NFT de posición — el tuyo dice "Se me deben 1.000
  USDC + intereses"; el suyo dice "Se me debe mi WETH cuando pague"
- El cronómetro del préstamo empieza a correr

Una pequeña **Comisión de iniciación del préstamo** (según el plazo del préstamo; ver las comisiones más abajo) se descuenta
del importe prestado y se envía al tesoro del protocolo. Así que el
prestatario recibe `{liveValue:exampleBorrowerReceives}` USDC, no 1.000. (Tener **VPFI** reduce esta comisión
—siempre que el prestatario haya activado el ajuste de descuento y el activo
prestado sea líquido— así que conserva más de los 1.000. El descuento se
resta de la propia comisión y no se devuelve después. Más sobre VPFI más
abajo.)

### Paso 3 — Pasa el tiempo; el prestatario devuelve

Tras 30 días, el prestatario te debe el principal más los intereses:

```
Intereses = 1.000 USDC × 8% × (30 / 365) = ~6,58 USDC
```

Hace clic en **Devolver**, firma una transacción, y 1.006,58 USDC
entran en la liquidación del préstamo. De ahí:

- Tú recibes **`{liveValue:exampleLenderNet}` USDC** (principal + intereses menos una
  Comisión sobre Rendimiento del `{liveValue:treasuryFeeBps}`% aplicada únicamente a los intereses)
- El tesoro recibe **`{liveValue:exampleTreasuryYieldFee}` USDC** como Comisión sobre Rendimiento
- El WETH del prestatario se desbloquea

Estas cifras están redondeadas al céntimo. Los intereses exactos son
6,575342 USDC y la Comisión sobre Rendimiento exacta `{liveValue:exampleTreasuryYieldFeeExact}` USDC, así
que restar una cifra redondeada de otra te deja a un céntimo — el
protocolo liquida con los importes sin redondear.

En tu panel ves un botón **Reclamar**. Al hacer clic, los `{liveValue:exampleLenderNet}`
USDC se mueven de la liquidación a tu billetera. El prestatario hace
clic en reclamar y su WETH vuelve a su billetera. El préstamo se
cierra.

### Paso 4 — ¿Y si el prestatario no devuelve?

Dos cosas pueden salir mal, y el protocolo gestiona cada una de
forma automática.

**El precio de la garantía se desploma a mitad del préstamo.**
Vaipakam rastrea el **Factor de Salud** de cada préstamo (un único
número que compara el valor de la garantía con la deuda). Si cae por
debajo de 1,0, cualquiera — sí, cualquiera, incluido un bot que
pase por allí — puede llamar a **Liquidar**. El protocolo enruta la
garantía a través de hasta cuatro agregadores DEX (0x, 1inch,
Uniswap, Balancer), toma la mejor ejecución, te paga lo que se te
debe, da una pequeña bonificación al liquidador y devuelve cualquier
sobrante al prestatario.

**El prestatario desaparece después de la fecha de vencimiento.**
Tras un **periodo de gracia** configurable (una hora para préstamos
cortos, dos semanas para los de un año), cualquiera puede llamar a
**Default**. Se ejecuta el mismo proceso de liquidación.

En casos raros — todos los agregadores devuelven un mal precio, o
la garantía ha caído mucho — el protocolo *se niega a vender* en un
mal mercado. En su lugar, recibes la propia garantía más una pequeña
prima, y puedes conservarla o venderla cuando elijas. Esta **vía de
respaldo** está documentada por adelantado y la aceptas como parte
de las condiciones del préstamo.

### Paso 5 — Cualquiera puede pagar

Si un amigo o un keeper delegado quiere saldar el préstamo de tu
prestatario, puede hacerlo. La garantía sigue volviendo al
prestatario (no al tercero servicial). Es una puerta de un solo
sentido: pagar el préstamo de otra persona no te da su garantía.

---

## Cómo funcionan los alquileres de NFT

Mismo flujo que un préstamo, con dos diferencias:

- **El NFT permanece en vault**; el inquilino nunca lo tiene
  directamente. En su lugar, el protocolo usa **ERC-4907** para dar
  al inquilino "derechos de uso" sobre el NFT durante la ventana
  de alquiler. Los juegos y apps compatibles leen los derechos de
  uso, así que el inquilino puede jugar, iniciar sesión o usar la
  utilidad del NFT sin poseerlo.
- **Las comisiones diarias se descuentan automáticamente** de un
  fondo prepagado. El inquilino paga todo el alquiler por adelantado
  más un 5% de margen. Cada día el protocolo libera la comisión de
  ese día al propietario. Si el inquilino quiere terminar antes,
  los días no usados se reembolsan.

Cuando el alquiler termina (por vencimiento o por incumplimiento),
el NFT vuelve al vault del propietario. El propietario puede
entonces volver a listarlo o reclamarlo de vuelta a su billetera.

---

## Lo que hace el protocolo y qué riesgo queda

Prestar y pedir prestado en Vaipakam conlleva riesgos: los fallos en los contratos inteligentes, los movimientos de precio y los mercados con poca liquidez pueden costarte dinero. El protocolo tiene varias capas integradas, y cada una tiene sus límites:

- **Vault por usuario.** Tus activos están en tu propia bóveda, un contrato inteligente que pertenece a tu billetera, y nunca se mezclan con los fondos de otros usuarios. Solo tú puedes retirar de ella. La plataforma mueve lo que contiene solo según los préstamos y las ofertas que aceptas, y cualquier cambio en el código de la bóveda se anuncia al menos 7 días antes de aplicarse. Una pausa, la protección de la cuenta o el límite de retiro pueden retrasar un retiro.
- **Aplicación del Factor de Salud.** Un préstamo solo puede
  iniciarse si la garantía vale al menos 1,5× el valor del préstamo
  en el origen. Si el precio se mueve en contra del prestatario a
  mitad del préstamo, cualquiera puede liquidar antes de que la
  garantía valga menos que la deuda — protegiendo al prestamista.
- **Oráculo de precios multi-fuente.** Los precios vienen primero
  de Chainlink, y luego se contrastan con Tellor, API3 y DIA. Si
  difieren más allá de un umbral configurado, el préstamo no puede
  abrirse y una posición existente no puede liquidarse de forma
  injusta. Un atacante necesitaría corromper **varios oráculos
  independientes en el mismo bloque** para falsear un precio.
- **Tope de slippage.** Las liquidaciones rechazan vender la
  garantía con peor de un 6% de slippage. Si el mercado es
  demasiado fino, el protocolo pasa a darte la garantía
  directamente.
- **Conciencia del secuenciador L2.** En cadenas L2, la liquidación
  se pausa brevemente cuando el secuenciador de la cadena acaba de
  recuperarse, para que los atacantes no puedan usar la ventana de
  precio obsoleto para perjudicarte.
- **Interruptores de pausa.** Cada contrato tiene palancas de pausa
  de emergencia para que el operador pueda detener nuevas
  operaciones en segundos si algo no parece bien, mientras los
  usuarios existentes pueden cerrar sus posiciones de forma
  segura.
- **Auditoría pendiente antes de mainnet.** El lanzamiento en mainnet requiere una revisión de seguridad por terceros. Los informes de auditoría se publicarán cuando estén disponibles. No se ofrece ningún programa de bug bounty.

Aún así deberías entender en qué te estás metiendo. Lee el
**consentimiento de riesgos** combinado que aparece antes de cada
préstamo — explica la vía de respaldo en mercado anormal y la vía
de liquidación en especie para garantías ilíquidas. La app no te
dejará aceptar hasta marcar la casilla de consentimiento.

---

## ¿Cuánto cuesta?

Dos comisiones, ambas pequeñas:

- **Comisión sobre Rendimiento — `{liveValue:treasuryFeeBps}`%** de
  los **intereses** que ganas como prestamista (no de tu principal).
  En un préstamo a 30 días al 8% APR de 1.000 USDC, el prestamista
  gana ~6,58 USDC de intereses, de los cuales ~0,132 USDC son la
  Comisión sobre Rendimiento al tipo por defecto.
- **Comisión de Iniciación del Préstamo** — una parte del importe
  prestado que depende del plazo del préstamo, pagada por el
  prestatario en el origen: `{liveValue:loanInitiationFeeBps}`% para un plazo de hasta
  `{liveValue:lifBaseTermDays}` días, subiendo de forma uniforme hasta `{liveValue:lifYearlyBps}`%
  a los `{liveValue:lifYearDays}` días y, a partir de ahí, `{liveValue:lifYearlyBps}`% por cada
  `{liveValue:lifYearDays}` días de plazo, de forma proporcional. En el préstamo
  de 1.000 USDC a 30 días de arriba, eso es `{liveValue:exampleInitiationFee}` USDC.

Ambas comisiones pueden tener un **descuento de hasta el
`{liveValue:tier4DiscountBps}`%** manteniendo VPFI en vault (ver más
abajo). En caso de incumplimiento o liquidación, no se cobra Comisión
sobre Rendimiento sobre los intereses recuperados — el protocolo no
se beneficia de un préstamo fallido.

No hay comisiones de retirada, ni comisiones por inactividad, ni
comisiones de streaming, ni comisiones de "rendimiento" sobre el
principal. Los únicos importes que toma el protocolo son las dos
comisiones anteriores.

> **Nota sobre la comisión de gas de la red blockchain.** Cuando
> creas una oferta, aceptas un préstamo, repagas, reclamas o haces
> cualquier otra acción on-chain, también pagas una pequeña
> **comisión de gas de red** a los validadores de la blockchain que
> incluyen tu transacción en un bloque. Esa comisión de gas va a la
> red, **no a Vaipakam** — es la misma comisión que pagarías al
> enviar cualquier token en la misma cadena. El importe depende de
> la cadena y de la congestión de la red en ese momento, no del
> tamaño de tu préstamo. Las comisiones del protocolo anteriores
> (Comisión sobre Rendimiento `{liveValue:treasuryFeeBps}`%
> y Comisión de Iniciación del Préstamo)
> son completamente independientes del gas de red y son las únicas
> que cobra el propio protocolo.

---

## ¿Qué es VPFI?

**VPFI** es el token de utilidad de Vaipakam. Hace dos cosas:

### 1. Descuentos en comisiones

Si mantienes VPFI en tu vault en una cadena, eso descuenta tus
comisiones de protocolo en los préstamos en los que participes en
esa cadena:

| VPFI en vault | Descuento de comisión |
|---|---|
| `{liveValue:tier1Min}` – `{liveValue:tier2Min}` (excl.) | `{liveValue:tier1DiscountBps}`% |
| `{liveValue:tier2Min}` – `{liveValue:tier3Min}` (excl.) | `{liveValue:tier2DiscountBps}`% |
| `{liveValue:tier3Min}` – `{liveValue:tier4Min}` | `{liveValue:tier3DiscountBps}`% |
| Por encima de `{liveValue:tier4Min}` | `{liveValue:tier4DiscountBps}`% |

Los descuentos se aplican tanto a las comisiones del prestamista
como del prestatario. Tu nivel es un **promedio ponderado en el
tiempo de lo que has mantenido durante una ventana reciente de como
mucho 30 días**, contada desde que empezó tu tenencia actual.
Después se **rebaja al nivel más bajo al que hayas caído en
cualquier momento desde que empezó esa tenencia**, mirando hasta 30
días atrás — una caída cuenta aunque vuelvas a recargar el mismo
día, y ese retroceso es un historial propio, no la ventana del
promedio anterior. No ganas ningún descuento hasta que hayas
mantenido un saldo distinto de cero de forma **continua** durante un
número mínimo de días; si llega a cero, ese contador vuelve a
empezar. La ventana y ese mínimo son ambos ajustes del protocolo.

Por eso recargar justo antes de que acabe un préstamo no sirve.
Fíjate en qué regla hace el trabajo: si llevas tiempo manteniendo el
saldo, el periodo mínimo ya está cumplido y no estorba — es la regla
del nivel más bajo la que mantiene tu tasa en lo que realmente
sostuviste.

### 2. Recompensas por interacción en la plataforma

Cada día se distribuye un fondo fijo de VPFI a prestamistas y
prestatarios proporcional a los **intereses** movidos por el
protocolo. Ganas una parte si ganaste intereses como prestamista, o
si pagaste intereses limpiamente como prestatario (sin
comisiones por demora, sin incumplimiento).

El fondo de recompensas es mayor en los primeros seis meses y
disminuye a lo largo de siete años. Los primeros usuarios reciben
las mayores emisiones.

### Cómo conseguir VPFI

Dos caminos:

- **Ganarlo** — participando (recompensas por interacción arriba).
- **Moverlo por puente** — VPFI es un token Chainlink CCIP CCT, así que
  se mueve entre cadenas compatibles usando el puente oficial. También
  puedes adquirir VPFI en el mercado abierto allá donde se negocie.

---

## ¿Qué cadenas?

Vaipakam funciona como un despliegue independiente en cada cadena
compatible: **Ethereum**, **Base**, **Arbitrum**, **Optimism**,
**Polygon**.

Un préstamo abierto en Base se liquida en Base. Un préstamo abierto
en Arbitrum se liquida en Arbitrum. No hay deuda entre cadenas. Lo
único que cruza cadenas es el token VPFI y el denominador diario de
recompensas (que asegura que las recompensas sean justas entre
cadenas activas y tranquilas).

---

## Por dónde empezar

Si quieres **prestar**:

1. Abre la app de Vaipakam, conecta tu billetera.
2. Ve a **Crear oferta**, elige "Prestamista".
3. Define tu activo, importe, APR, garantía aceptada y duración.
4. Firma dos transacciones (una aprobación, una creación) y tu
   oferta queda activa.
5. Espera a que un prestatario acepte. El panel muestra tus
   préstamos activos.

Si quieres **pedir prestado**:

1. Abre la app, conecta tu billetera.
2. Recorre el **Libro de ofertas** en busca de una oferta que
   coincida con tu garantía y el APR que puedes pagar.
3. Haz clic en **Aceptar**, firma dos transacciones, y recibes el
   importe del préstamo en tu billetera (menos la Comisión de
   Iniciación del Préstamo).
4. Devuelve antes de la fecha de vencimiento más el periodo de
   gracia. Tu garantía vuelve a tu billetera.

Si quieres **alquilar o listar un NFT**:

Mismo flujo, pero en la página **Crear oferta** eliges "Alquiler de
NFT" en lugar de préstamo ERC-20. El formulario te guía.

Si solo quieres **rebajar tus comisiones de protocolo**, deposita VPFI
en tu vault en la página de **Panel**. Eso es todo — tu nivel de
descuento de comisiones se aplica automáticamente desde ese momento.

---

## Una nota sobre lo que *no* hacemos

Algunas cosas que otras plataformas DeFi sí hacen y nosotros
deliberadamente **no**:

- **Sin préstamos pooleados.** Cada préstamo es entre dos billeteras
  específicas con condiciones que ambas firmaron. Sin pool de
  liquidez compartido, sin curva de utilización, sin picos
  sorpresivos de tasa.
- **Sin custodia por proxy.** Tus activos están en tu propio vault,
  no en una bóveda compartida. El protocolo solo los mueve con las
  acciones que firmas.
- **Sin actualizaciones sorpresa.** Las actualizaciones del vault
  están limitadas; las actualizaciones obligatorias aparecen en la
  app para que las apliques explícitamente. Nada reescribe tu
  bóveda a tus espaldas.

---

## ¿Necesitas más?

- La pestaña **Guía de usuario** recorre cada pantalla de la app
  tarjeta por tarjeta. Buena para preguntas tipo "¿qué hace este
  botón?".
- La pestaña **Técnico** es el whitepaper completo. Buena para
  preguntas tipo "¿cómo funciona realmente el motor de
  liquidación?".
- La página **FAQ** atiende las preguntas más comunes de una sola
  línea.
- El Discord y el repo de GitHub están enlazados desde el pie de la
  app.

Eso es Vaipakam. Conecta una billetera y estás dentro.
