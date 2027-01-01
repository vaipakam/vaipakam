import { marketLabels } from '../marketText.ts'
import { routingGuide } from '../../routeOptions.ts'
import type { GuideCopy } from '../catalogue.ts'

export default {
  sections: {
    start: "Primeros pasos",
    markets: "Mercados",
    borrowing: "Pedir prestado",
    lending: "Prestar",
    portfolio: "Portafolio y bóveda",
    automation: "Automatización",
    settings: "Ajustes y alertas",
    private: "Ofertas privadas",
    nfts: "NFT y alquileres",
  },
  unavailable: "Tema no disponible. Puedes buscar en la guía.",
  empty: "No hay temas para esa búsqueda.",
  glossary: {
    "markets/interest": ["APR", "Tasa anual fija para calcular intereses."],
    "markets/ltv": ["LTV", "Importe prestado como porcentaje del valor de la garantía."],
    "portfolio/vault": ["Bóveda", "Cuenta de la red con activos disponibles y reservados."],
    "portfolio/deadlines": ["Vencimiento", "Momento en que se debe pagar."],
    "borrowing/repayment": ["Pago", "Abono a una deuda pendiente."],
    "portfolio/claims": ["Cobro", "Liberación de fondos a la bóveda del titular."],
    "automation/reserves": ["Reserva", "Fondos apartados para una financiación."],
    "private/lists": ["Lista de billeteras", "Direcciones firmadas y alias sugeridos para elegir destinatario."],
    "settings/channels": ["Avisos", "Alertas opcionales de eventos admitidos."],
  },
  articles: {
    "markets/pair": [
      "Tokens del préstamo y de la garantía",
      "Se presta el primer token. El segundo garantiza cada préstamo de esta red.",
      "En Inicio, busca cualquier símbolo. Usa una barra para indicar primero el préstamo y luego la garantía. El recuento muestra órdenes abiertas, sin garantía de coincidencia. El libro muestra las órdenes del par en el primer token, salvo indicación de garantía. Los mismos símbolos en otra red corresponden a mercados y saldos distintos.",
    ],
    "markets/apr-groups": [
      "Agrupación por APR",
      "Una fila puede agrupar varias tasas anuales. Solo cambia la vista.",
      "Un intervalo menor distingue tasas más cercanas. Despliega la fila para ver las órdenes originales. Cada préstamo conserva su prestamista, importe, tasa fija y plazo.",
    ],
    "lending/records": [
      "Pagos al prestamista",
      "El interés bruto devengado puede incluir intereses ya retenidos.",
      "Los vendedores anteriores pueden cobrar primero. El derecho registrado puede estar en el activo prestado o en la garantía y su importe puede desconocerse si hay un anticipo. Sumar estas cifras duplicaría conceptos. La posición muestra lo cobrable según comisiones y derechos previos.",
    ],
    "lending/buyers": [
      "Búsqueda de compradores",
      "Un comprador adquiere toda la posición sin cambiar las condiciones del prestatario.",
      "Se consulta una página de ofertas y reglas con fondos. También se admite un número de oferta o una billetera y número de regla. La compra paga el precio cotizado y el traspaso el capital pendiente. Rige un abono mínimo común. Solo el primero que complete la operación adquiere la posición.",
    ],
    "lending/listing": [
      "Tasa y vencimiento de la venta",
      "La APR de venta determina el precio para el comprador. La del préstamo sigue fija.",
      "Indica la APR y horas enteras, como máximo hasta el vencimiento. La vista previa muestra el abono mínimo a la bóveda y los fondos retenidos transferibles. El anuncio bloquea transferencias y autorizaciones. Normalmente se puede cancelar tras cinco minutos, salvo ejecución previa.",
    ],
    "lending/advance": [
      "Anticipo y devolución",
      "El anticipo crea otra deuda y bloquea la venta de tu posición hasta saldarla.",
      "La búsqueda consulta por páginas las reglas autorizadas en el bloque indicado. Cambiar el importe borra los resultados. Cada regla tiene billetera y número. La comisión reduce el abono. Los pagos cubren primero intereses y capital del anticipo. El máximo de la bóveda limita el pago.",
    ],
    "lending/instruction": [
      "Permiso de venta futura",
      "Cualquiera podrá ejecutar la venta en tus condiciones sin otra firma.",
      "El traspaso paga el capital pendiente. La venta porcentual paga la fracción exacta al ejecutarse, aunque se pudiera cobrar más. Los pagos reducen la base. El retraso y la duración delimitan el permiso. Una instrucción sustituye a la anterior. La cancelación debe confirmarse antes de la venta.",
    ],
    "borrowing/payment-source": [
      "Origen e importe del pago",
      "La billetera puede requerir autorización. La bóveda usa fondos disponibles y puede imponer esperas.",
      "El pago total cubre lo debido al ejecutarse. En pagos parciales se indica solo capital. Intereses y recargos pueden aumentar el cargo. Pagar solo intereses usa la billetera y mantiene capital y vencimiento. La revisión muestra importe y origen.",
    ],
    "borrowing/adjust": [
      "Garantía y salud objetivo",
      "El objetivo calcula un borrador a precios actuales, sin automatizarlo.",
      "Añadir garantía aumenta el respaldo. El pago parcial reduce capital y liquida intereses. Liberar garantía reduce el respaldo y abona la bóveda del titular. La salud estimada antes y después varía con precios y tiempo. Puede haber liquidación.",
    ],
    "portfolio/extension": [
      "Condiciones de prórroga",
      "Durante la ventana de renovación se requieren fondos y condiciones compatibles de ambas partes.",
      "Los préstamos con intereses programados quedan excluidos incluso al día. El primer rechazo puede ocultar otros. Se verifican fondos y límite de comisión por separado. El plazo corre desde la ejecución y la tasa rige la prórroga. El límite solo cubre la comisión adicional. Pueden deberse intereses y recargos.",
    ],
    "portfolio/settlement": [
      "Liquidación tras la gracia",
      "El impago habilita una comprobación. La liquidación requiere confirmación y puede pasar al modo alternativo.",
      "En ese modo el reparto indica garantía. El cobro del prestamista puede cerrar la opción de pago. Un reintento puede cambiar la garantía al activo prestado o liquidar en especie con ella. Lo reconocido se cobra en la bóveda del titular.",
    ],
    "borrowing/weighted": [
      "APR ponderada",
      "La tasa anual media pondera cada tasa por su capital.",
      "El desglose indica prestamista, importe, tasa y plazo por préstamo. La media no incorpora comisiones ni diferencias de duración. Cada contrato mantiene sus condiciones.",
    ],
    "start/movements": [
      "Movimiento de fondos",
      "La vista previa indica origen, importe y destino de cada paso.",
      "El idioma no altera cifras ni direcciones. La autorización limita el gasto y puede persistir si falla un paso posterior. Puede abarcar toda una colección presente y futura. Otra transacción mueve los tokens. Comisiones y límites pueden cambiar antes de confirmar en la billetera.",
    ],
    "markets/orders": [
      "Órdenes abiertas",
      "Cada ejecución crea un préstamo por el importe, tasa y plazo acordados. Con fecha límite cuentan los días enteros restantes y puede vencer antes.",
      "Elige el activo para filtrar el importe directo. Con un importe se excluyen las órdenes que solo se pueden emparejar. Filtra por red y par para ver condiciones y saldo. En Portafolio se puede cancelar el resto, incluso en solicitudes vencidas, sin cambiar préstamos existentes.",
    ],
    "markets/risks": [
      "Riesgos y comprobaciones de tokens",
      "Se indican problemas conocidos y lagunas. La ausencia de avisos no confirma el funcionamiento.",
      "Riesgos del token muestra cada contrato. Precios variables o ausentes y restricciones de transferencia afectan al pago y la liquidación. El acceso al mercado se regula aparte.",
    ],
    "markets/insights": [
      "Estadísticas de red",
      "Las cifras indexadas por red pueden incluir más préstamos que la muestra visible.",
      "Despliega una red para ver hora de consulta, cobertura, cantidades por token y datos faltantes.",
    ],
    "lending/exit": [
      "Opciones del prestamista",
      "Se puede vender toda la posición, anunciarla o solicitar un anticipo que crea otra deuda.",
      "Antes del vencimiento, la gestión permite comparar venta, anticipo y renovación. Busca ofertas y reglas por páginas o indica una fuente. Hasta ocho alternativas comparten mínimo de abono. Solo gana la primera ejecución. Pueden transferirse pagos retenidos. Una instrucción vigente permite vender a terceros en tus condiciones. El anuncio bloquea transferencias y autorizaciones y puede ejecutarse antes de cancelarse. Un anticipo requiere consentimiento y restringe la venta hasta saldarlo.",
    ],
    "lending/instant": [
      "Mercado instantáneo",
      "Las reglas de préstamo automático aptas financian préstamos con un prestamista cada uno.",
      "La vista previa separa importes y condiciones. La elegibilidad y los fondos pueden cambiar. Las reglas determinan qué préstamos futuros usan tu saldo.",
    ],
    "borrowing/refinance": [
      "Solicitudes de refinanciación",
      "Proponer un préstamo de sustitución no paga el actual.",
      "Con el número de solicitud el prestamista consulta tasa, plazo y garantía. Las obligaciones siguen hasta que se complete el reemplazo.",
    ],
    "portfolio/deadlines": [
      "Vencimiento y gracia",
      "La red indica las fechas efectivas. Tras el vencimiento pueden acumularse recargos.",
      "El pago ordinario debe confirmarse antes del fin de la gracia. Una pausa puede cambiar fechas. Después cabe liquidación por impago. Añadir garantía a un préstamo activo vencido no reabre el pago ni impide el impago. El modo alternativo tiene reglas propias. La cotización de pago difiere de los derechos del prestamista. Consultar venta, anuncio o anticipo no confirma comprador ni fondos.",
    ],
    "portfolio/overview": [
      "Secciones del portafolio",
      "La red elegida determina posiciones, órdenes, bóveda y automatización.",
      "Redes reúne posiciones indexadas. Las operaciones usan una sola red. La transacción y su registro pueden actualizarse a distinta hora.",
    ],
    "portfolio/history": [
      "Historial de préstamos",
      "Un préstamo pagado aún puede tener fondos pendientes de cobro.",
      "Cada préstamo muestra sus condiciones. Los importes cobrables dependen de la posición. Cobrar y retirar son pasos separados.",
    ],
    "portfolio/balances": [
      "Saldo y disponibilidad",
      "Los dos importes de retiro dividen el total de la bóveda. La billetera va aparte.",
      "La parte no disponible puede incluir garantía, órdenes, pagos pendientes y saldo listo. Los cobros estimados siguen al titular y pueden solaparse. Cifras iguales no identifican los mismos fondos. La vista exacta evita redondeos.",
    ],
    "settings/networks": [
      "Selección de redes",
      "El filtro cambia la vista sin cambiar la red de la billetera.",
      "Selecciona una o varias redes. Restablecer muestra todas. Reintentar consulta solo la que falló y actualizar recarga la selección. La billetera puede pedir un cambio antes de firmar.",
    ],
    "settings/preferences": [
      "Ajustes de la aplicación",
      "Idioma y apariencia cambian la vista. El acceso y los controles dependen de la billetera.",
      "Sistema usa el tema del dispositivo. Algunos detalles y firmas siguen en inglés. Los cambios de cuenta se revisan aparte.",
    ],
    "settings/activity": [
      "Registros de actividad",
      "La actividad del mercado muestra préstamos. La personal agrupa transacciones por red y separa acciones pendientes de cambios anteriores.",
      "Se filtran los registros cargados. Esta pestaña conserva hasta 12 identificadores por billetera y despliegue. Consultar el recibo puede anticiparse al índice sin reenviar nada. Borrar la lista no cancela operaciones ni permisos. Una transacción puede tener varios eventos. El cobro libera fondos reservados en la bóveda. Un cambio de permiso o el registro de quién ejecutó el cobro no añade fondos. Tras recuperar la billetera, el historial puede estar incompleto.",
    ],
    "settings/changes": [
      "Cambios de cuenta",
      "Los eventos de control, acceso y permisos son históricos y pueden tener retraso.",
      "El punto indica cambios de las últimas 24 horas en la muestra y el número cuenta acciones pendientes. Primero aparecen los roles. Una fecha puede cambiar y una dirección de recuperación puede reflejar una solicitud, sustitución o cancelación. El acceso y los controles de cuenta muestran el estado actual de la red.",
    ],
    "settings/alert-saves": [
      "Guardar preferencias de alertas",
      "Solo se envían los cambios de esta red y billetera. Guardar no confirma el envío de alertas.",
      "Con la protección de cuenta, los cambios que reducen las alertas pueden tardar en aplicarse. Puede haber solicitudes anteriores pendientes. Solo se aplazan las bajadas de los niveles de salud. El plazo empieza al avisar al titular. El rechazo afecta a ese intento. Si falta confirmación, el servicio ya pudo aplicar el cambio. Repetir no aclara el resultado anterior. El borrador se conserva sin reenvío automático.",
    ],
    "settings/channels": [
      "Avisos de Telegram",
      "Vincular asocia el chat a una billetera y red. Cada solicitud habilitada requiere firma. Pueden llegar avisos con el sitio cerrado. Las alertas del navegador son opcionales.",
      "Solo se usa @VaipakamBot. El enlace privado dura diez minutos para pulsar Iniciar. Reintentar la comprobación del servicio solo consulta su disponibilidad, sin firma. Consultar el estado del vínculo con el chat sí requiere una firma de la billetera.\nLa frase privada de 3 a 32 caracteres y el emoji opcional se guardan juntos. Ayudan a reconocer, sin autenticar. La frase abarca todas las redes con clave y solo la autorizada con contrato.\nTelegram y Push comparten preferencias por red. Mantener conserva sin consultar. Los niveles de salud descienden y superan 1. Los recordatorios incluyen el fin de gracia. Por defecto solo se avisan salidas de cuentas protegidas. Desactivar también silencia delegación y código de bóveda. La revisión muestra qué se firma. La aceptación del servicio no confirma recepción.",
    ],
    "start/overview": [
      "Cómo funciona Vaipakam",
      "Cada préstamo tiene un prestamista, un prestatario, una tasa anual fija y un plazo acordado.",
      "Inicio muestra hasta diez órdenes directas por tasa anual. La fecha filtra vencimientos, no pagos anticipados. Mercados incluye préstamos combinados y automáticos. Inicio permite explorar préstamos y alquileres sin conectar. Cada mercado pertenece a una red. Las operaciones requieren billetera. Portafolio abre Posiciones. Órdenes incluye ofertas privadas y refinanciación. Bóveda muestra saldos, permisos y reservas. El préstamo automático muestra intereses. Historial y Redes reúnen registros anteriores y de otras redes.",
    ],
    "start/wallet": [
      "Billetera y red",
      "Conectar identifica posiciones sin autorizar gastos.",
      "El menú de la billetera se carga al abrirlo. Abrirlo no solicita una firma. Mercados y Órdenes comparten filtro local. Selecciona una red o aplica varias. Abrir un mercado elige su red. Portafolio opera en una red. Redes y Actividad tienen filtros independientes. Filtrar no cambia la billetera. Su dirección permite cambiar o desconectar. Para operar se verifica red y cuenta. Ajustes incluye acceso, idioma y tema. Cada red tiene saldos propios. Mientras se carga el menú, la × de la cabecera o la tecla Esc evitan que se abra y conservan los cambios. Las solicitudes que ya llegaron a la billetera se gestionan allí.",
    ],
    "markets/explore": [
      "Explorar mercados",
      "Primero figura el activo prestado y después la garantía. Inicio muestra hasta cuatro pares por número de órdenes abiertas.",
      "Filtra por red y activos. Favoritos y orden se guardan en el navegador y los recientes en la pestaña. La APR publicada puede variar según importe, fecha y billetera. Los préstamos recientes se ordenan por apertura e indican red y mercado.",
    ],
    "markets/order-book": [
      "Libro de órdenes",
      "Las ofertas bajan hasta la APR mínima y las solicitudes empiezan por la máxima. Los totales directos crecen desde el centro.",
      "Selecciona una tasa para copiarla. Cambiar de lado borra importes. Despliega la fila para ver condiciones y tasas exactas. La fecha filtra ambos lados. Cada ejecución directa abre un préstamo. La estimación automática va aparte y puede incluir reglas propias.",
    ],
    "markets/rate-gap": [
      "Diferencia de tasas",
      "Es la APR mínima ofrecida menos la máxima solicitada en puntos porcentuales. Requiere órdenes directas en ambos lados.",
      "Agrupar y estimar préstamos automáticos no cambia el cálculo. Incluso con tasas compatibles pueden diferir plazos, importes, garantías, permisos o disponibilidad. Cada orden tiene condiciones propias.",
    ],
    "markets/interest": [
      "APR fija e intereses",
      "La APR expresa el interés anual. El importe depende del capital, plazo y método.",
      "El interés proporcional cubre el tiempo usado. El de plazo completo puede cobrarse incluso al pagar antes. La media pondera el capital. Las tasas históricas corresponden a préstamos anteriores.",
    ],
    "lending/offers": [
      "Ofertas puntuales",
      "El prestamista acepta una solicitud o publica condiciones para otra billetera.",
      "En Prestar se muestran mercado, capital, garantía, APR y plazo. La orden puede quedar abierta. Cancelar el resto mantiene préstamos y autorizaciones. Inicio y Mercados comparan hasta tres solicitudes que suman tu importe. Cada una debe cumplir la tasa mínima. Revísalas por separado. No se reservan fondos.",
    ],
    "lending/auto-lend": [
      "Préstamo automático",
      "Cada regla ocupa una plaza. Las del mismo token usan el saldo de préstamo de esta red.",
      "En Prestar se fijan APR mínima, importe o exposición máxima, plazo y garantía. Añadir fondos requiere firma de la bóveda y no altera las reglas. Reinvertir decide por regla si se reutilizan pagos. Detenerla mantiene los préstamos abiertos.",
    ],
    "lending/reinvestment": [
      "Reinversión",
      "Los pagos aptos pueden volver al saldo de préstamo durante el préstamo o al cerrarse.",
      "El permiso se ajusta en la regla. La revisión de la red puede omitir un pago. El retorno y el nuevo préstamo son eventos distintos que pueden figurar en Mi actividad.",
    ],
    "borrowing/routes": [
      "Opciones de financiación",
      "Cada oferta se comprueba por separado. Una ruta directa cubre el importe completo con entre uno y tres préstamos. Una oferta menor puede formar parte de la ruta aunque por sí sola sea insuficiente.",
      routingGuide('es', "Buscar coincidencias compara las rutas consultadas. Cada parte muestra prestamista, APR, garantía, vencimiento, interés estimado y comisiones. En una operación conjunta un fallo revierte todo. Con firmas independientes los préstamos anteriores pueden seguir abiertos.\n" + marketLabels.on.es + ' ' + marketLabels.fixed.es),
    ],
    "borrowing/loan-to-value": [
      "Garantía y liquidación",
      "La LTV compara el valor prestado con la garantía y varía con los precios.",
      "El prestatario fija un umbral mínimo y descuento máximo. Fuera de ellos no se abre el préstamo. Cero desactiva la vía con descuento. Por debajo de salud 1 puede venderse garantía para cubrir la deuda. El resto vuelve a la bóveda. Si falla la venta, el prestamista puede recibir toda la garantía.",
    ],
    "borrowing/repay-all": [
      "Pagar todas las partes",
      "Una transacción paga los préstamos indicados. Si falla una parte se revierte todo.",
      "Portafolio muestra importes y total. Autorizar la billetera es independiente. Los préstamos posteriores se pagan aparte. También cabe pagar uno por uno.",
    ],
    "borrowing/conversion": [
      "Pago por conversión",
      "Se cambia un activo por el token adeudado. Vender garantía usa fondos comprometidos.",
      "Las opciones muestran entrada máxima, mínimo recibido y pago. Los precios pueden cambiar. Si la venta falla, la deuda sigue pendiente.",
    ],
    "borrowing/repayment": [
      "Pago y refinanciación",
      "El pago total cierra el préstamo y permite al titular prestatario reclamar la garantía restante. El parcial conserva el vencimiento.",
      "Comprueba el número de solicitud. El traspaso exige el mismo préstamo y garantía suficiente, con el mismo ID y al menos las mismas unidades ERC-1155. Solo lectura. La gestión muestra origen, importe y límites de liberación. Tras vencer se agrupan intereses y recargos. Las condiciones y automatizaciones se gestionan aparte. El pago conjunto incluye los préstamos indicados. Refinanciar liquida la deuda con otro préstamo y requiere revisión propia.",
    ],
    "nfts/renting": [
      "Alquiler de NFT",
      "El alquiler concede uso temporal sin transferir la propiedad.",
      "La revisión comprueba el precio diario y si se permite aceptar. Los anuncios ofrecen un NFT y las solicitudes lo buscan. Cada orden fija colección, ID y cantidad. El precio diario cubre todas las unidades. El propietario reserva el NFT y el arrendatario prepaga el plazo más una reserva por demora. Aprobar y empezar son pasos distintos.\nLa bóveda del propietario registra el uso. Una colección ERC-721 compatible puede registrar también al arrendatario. Otras apps pueden no reconocerlo. La cartera muestra el fin del uso. Una pausa puede retrasar la liquidación sin ampliarlo.\nLos cargos diarios salen del prepago. Al devolver antes se cuenta cada día iniciado, salvo si rige el plazo completo. El alquiler y la reserva sobrantes se reclaman aparte. En impago no hay reembolso. Cada titular cobra en su bóveda.",
    ],
    "nfts/collateral": [
      "NFT en garantía",
      "La colección y número identifican el NFT que respalda un préstamo.",
      "Busca por colección, dirección o ID. El prestatario solicita mUSDC. El prestamista los ofrece por ese NFT. Una orden cubre todas las unidades con tasa anual y plazo fijos. La estimación al vencimiento incluye capital e intereses. Las comisiones se muestran aparte. Una orden ERC-721 siempre corresponde a un NFT. Si la cantidad registrada es distinta, el resumen muestra el valor exacto que se conserva en la firma. Para ERC-1155, la cartera muestra las unidades confirmadas de la posición. Una cantidad no disponible no equivale a cero.\nPublicar reserva el NFT o los mUSDC en la bóveda del creador. Una autorización ERC-721 cubre un token. Una autorización de operador ERC-1155 puede cubrir todas las unidades actuales y futuras de la colección. Autorizar no abre el préstamo.\nEn Cartera aparecen el pago desde la cartera del prestatario, el vencimiento y el fin del periodo de gracia. Tras la gracia, el impago puede asignar toda la garantía al prestamista. Cada titular reclama en su bóveda. El retiro es independiente."
    ],
    "portfolio/vault": [
      "Tu bóveda",
      "Billetera y bóveda tienen saldos distintos. El reservado restringe los retiros.",
      "Solo se ocultan ceros conocidos. En Portafolio los cobros llegan a la bóveda. Retirar solicita el envío a una billetera y puede requerir espera o liberación. Algunas cifras se solapan.",
    ],
    "portfolio/interest": [
      "Intereses del prestamista",
      "El interés devengado puede incluir importes retenidos y coincidir con el estado de 30 días.",
      "En Préstamo automático se carga el periodo indicado. El bruto precede a deducciones. Pueden volver capital e intereses. Si faltan asignaciones puede faltar el total.",
    ],
    "portfolio/claims": [
      "Posiciones y cobros",
      "El NFT identifica al titular de cada lado. Cobrar libera lo asignado a su bóveda.",
      "Portafolio muestra préstamos, activos y destinos. Después se revisa cada retiro por separado. Un retiro pendiente o rechazado no anula el cobro. Pagos pendientes muestra los plazos. Cada parte autoriza el cobro automático por separado. El permiso por sí solo no confirma un intento ni un pago.",
    ],
    "automation/reserves": [
      "Reservas y pagos automáticos",
      "La reserva aparta fondos para uno o varios préstamos de la misma financiación.",
      "Automatizar muestra condiciones de pago, garantía, importes y faltantes. Financiar no paga ni añade garantía por sí mismo. El sobrante se libera según las reglas.",
    ],
    "automation/top-ups": [
      "Aumento automático de garantía",
      "Una instrucción permanente puede comprometer fondos aptos al cumplirse sus condiciones.",
      "Automatizar muestra activador, reserva y límites. El aumento puede omitirse o llegar tarde. Puede perderse garantía al liquidar.",
    ],
    "automation/renewal": [
      "Renovación",
      "Extender un préstamo requiere condiciones y permisos compatibles.",
      "Automatizar muestra límites. El vencimiento actual rige hasta la confirmación.",
    ],
    "automation/status": [
      "Revisiones y precios de red",
      "Una revisión de red no acredita ninguna acción sobre un préstamo concreto.",
      "Algunos cruces requieren precios de las dos últimas horas UTC completas. Consultar reglas actualiza el estado. Influyen fondos, permisos y comisiones. El recibo identifica la operación.",
    ],
    "settings/risk-tiers": [
      "Niveles de riesgo y modo estricto",
      "El acceso determina qué condiciones y pares admite la cuenta.",
      "En Ajustes, Acceso al mercado muestra activos, alcance y demoras. Cada par tiene consentimiento aparte. El permiso no indica valor. Si los ajustes no están disponibles, comprueba la billetera y la red y actualiza el acceso.",
    ],
    "settings/withdrawals": [
      "Controles de retiro",
      "La cuenta puede limitar retiros o aplazar pagos.",
      "La cuenta muestra la dirección de recuperación activa y los cambios pendientes. La cartera de respaldo firma una prueba para la cartera original. El titular revisa la dirección. Mientras esté pendiente se puede activar la demora de retiro, pero la nueva dirección aún no recibe fondos. La recuperación por pérdida necesita un permiso aparte. Desbloquear, acortar o desactivar la demora exige otra transacción tras la espera. La recuperación definitiva bloquea la cuenta y puede transferir fondos disponibles a la dirección activa.",
    ],
    "settings/alerts": [
      "Alertas y actividad",
      "La campana muestra asuntos pendientes. Mi actividad muestra registros que pueden aparecer después.",
      "La campana usa la red elegida y puede incluir vencimientos indexados de otras. El mercado se ordena por apertura. La actividad personal agrupa y busca registros cargados por red. Recargar o cambiar de red borra recibos temporales anteriores al índice. El navegador requiere permiso y pestaña activa. Aceptación no confirma recepción.",
    ],
    "private/offers": [
      "Ofertas a billeteras elegidas",
      "Una oferta firmada puede limitar quién acepta. Cualquiera con el enlace ve las condiciones.",
      "Antes de compartir se muestran destinatario, plazo e importe. Cada oferta se ejecuta por separado. Borrar un enlace no cancela la oferta en la red.",
    ],
    "private/lists": [
      "Contactos y listas",
      "Se buscan alias y direcciones locales. Borrar un contacto no cambia ofertas ni listas firmadas.",
      "La importación muestra firmante, direcciones y cambios. Los alias son sugerencias para elegir destinatario. Cambiar contactos no modifica ofertas firmadas.",
    ],
  },
} satisfies GuideCopy
