# Cómo trata la plataforma cualquier token

Esta página es para los equipos que están detrás de un token o una colección. Explica qué lee la plataforma sobre un activo, qué decide cada lectura y qué no hace nunca la plataforma por un proyecto. No da consejos sobre precios, ventas de tokens ni recompensas.

## No hay listado

<!-- claim:open-to-any-token -->
No hay nada que solicitar. Quien presta o quien toma prestado puede nombrar cualquier token ERC-20, artículo ERC-721 o artículo ERC-1155 en una oferta, y la plataforma lee los mismos datos de cada activo, desde la cadena, en el momento en que un paso los necesita. Ningún formulario, comisión, votación ni revisión pone un token en la plataforma, y ninguno lo retira.

<!-- claim:asset-pause -->
Las claves de pausa de la plataforma pueden detener las nuevas ofertas y los nuevos préstamos en un activo. Mientras dura la pausa, siguen disponibles la devolución, añadir garantía, la liquidación, el impago y el cobro de lo debido. Los pasos que sacan garantía de un préstamo, o que traen una nueva parte o un nuevo plazo, esperan a que se levante la pausa: vender una posición de prestamista, un adelanto sobre ella, traspasar un préstamo a un nuevo prestatario, ampliar un préstamo sin cerrarlo y retirar la garantía sobrante. Cada pausa y cada levantamiento quedan registrados en la cadena, donde cualquiera puede leerlos.

## Las tres lecturas

<!-- claim:price-guard -->
**Precio.** La plataforma lee el precio de un activo a través de su guardián de precios, a partir de las fuentes de precios de esa red. Cuando el guardián no puede dar un precio en el que confíe, por ejemplo porque una fuente está desactualizada o sus fuentes no coinciden, el paso que necesitaba el precio se rechaza y nada se mueve.

<!-- claim:depth-tiers -->
**Profundidad.** La plataforma pregunta cuánto por debajo de ese precio se ejecutaría una venta de un tamaño fijo en los mercados de la misma red. Pregunta con un tamaño mínimo pequeño y con tres tamaños mayores. Un activo con un precio que supera la prueba en el tamaño mínimo es líquido. Superarla también en el siguiente tamaño le da el primer nivel, luego el segundo y luego el tercero. Superarla en un tamaño mayor nunca compensa fallarla en uno menor, y no se consulta ninguna otra red.

<!-- claim:keeper-confirmation -->
**Confirmación.** El nivel que usa un préstamo nuevo es el menor entre el nivel que mide la cadena y el nivel que el keeper de la plataforma ha confirmado con sus propias comprobaciones. Hasta que el keeper confirme más, un activo no pasa del primer nivel. La confirmación solo puede mantener un activo por debajo de lo que mide la cadena. Nadie puede subirlo por encima: ni el equipo de la plataforma, ni el keeper, ni el proyecto.

## Tres respuestas separadas

La plataforma responde tres preguntas sobre un activo y las mantiene separadas.

<!-- claim:unpriced-worth -->
**Cuánto vale.** Un activo líquido se valora al precio del guardián. Un activo que no es líquido no vale nada para ninguna cifra de riesgo, sea cual sea su precio en otro lugar.

<!-- claim:tier-caps -->
**Con qué límite se abre un préstamo contra él.** Un préstamo nuevo contra un activo líquido se abre en un tope de su relación préstamo-valor o por debajo, y el tope lo fija el nivel de la garantía. Los topes por nivel son un ajuste de la red. Mientras están activos, un activo líquido cuya profundidad no alcanzó ningún nivel tiene un tope de cero, así que no puede respaldar un préstamo nuevo.

<!-- claim:vault-access -->
**Qué vaults pueden usarlo.** Cada titular de un vault elige el tipo de activo con el que puede operar su vault. Todo vault empieza pudiendo usar solo los activos más profundos: el tercer nivel, los activos a los que vende la prueba de profundidad y la moneda de la red en su forma envuelta. El titular puede ampliar el ajuste a todo activo líquido con un nivel, o a un ajuste personalizado que nombra cada par con un activo que no es líquido. Una ampliación surte efecto solo después de una espera que fija la red, y una reducción surte efecto de inmediato. Estos ajustes del vault son un interruptor de la red, la puerta de acceso. Mientras la puerta de una red está apagada, cualquier vault puede usar cualquier activo y el ajuste no tiene efecto.

## Un activo que no es líquido

<!-- claim:unpriced-loans -->
Un activo que no es líquido aún puede prestarse o darse en garantía, pero solo cuando ambas partes lo nombraron como no líquido en lo que acordaron y el vault de cada parte tiene el ajuste personalizado para ese par. El ajuste personalizado solo se exige mientras la puerta de acceso de la red está encendida. Un préstamo así no tiene relación préstamo-valor ni factor de salud, y ningún precio puede liquidarlo. Si quien tomó prestado incumple, toda la garantía pasa a quien prestó, valga lo que valga en un mercado. Quien prestó puede recuperar mucho menos de lo prestado, y ambas partes aceptan exactamente eso.

<!-- claim:rentals -->
Un artículo ERC-721 o ERC-1155 nunca es líquido, tenga el mercado que tenga. También puede alquilarse: el propietario lo ofrece, un arrendatario lo alquila por un plazo y el artículo permanece en el vault del propietario, con el arrendatario registrado como su usuario hasta que termina el plazo.

## Lo que la plataforma nunca hace por un proyecto

- Nunca lista, revisa, clasifica, promociona ni respalda un token o un proyecto.
- Nunca cobra a un proyecto para que pueda usarse, y no vende ningún camino más rápido hacia un nivel.
- Nunca sube un nivel a petición. Un nivel sale de las lecturas anteriores, en la cadena.
- No da consejos sobre precios, ventas de tokens ni recompensas, y no hace ninguna afirmación sobre la demanda de ningún activo.
