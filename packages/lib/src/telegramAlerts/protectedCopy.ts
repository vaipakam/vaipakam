// packages/lib/src/telegramAlerts/protectedCopy.ts (moved from apps/keeper, #1722)
//
// #3088 — what the protected account pass says to an owner on Telegram and
// Push: the answer to a LOCK the owner sent, and the alerts on a lock, a
// queued payout and a proposed replacement of the primary wallet. One
// catalogue per locale, falling back to English, like `i18n.ts`; kept apart
// from it so that file stays the HF watcher's.
//
// Every message says what the chain shows and nothing more: a LOCK answer
// names the outcome the keeper saw, never "locked" before the lock landed,
// and an alert names the figures from the event and the chain, with the raw
// amount when the token's decimals could not be read.

import { SUPPORTED_LOCALES, type Locale } from './hfCopy';
import type { ChangeKind } from './message';

function resolve(s: string | null | undefined): Locale {
  return s && (SUPPORTED_LOCALES as readonly string[]).includes(s) ? (s as Locale) : 'en';
}

/** `w`: the wallet, shortened; `c`: the chain id. */
type Copy = {
  lockDone: (w: string, c: number) => string;
  /** Locked since the request was made: nothing to do. */
  lockAlready: (w: string, c: number) => string;
  /** Locked before the request: locked again, which drops what was asked since. */
  lockAgain: (w: string, c: number) => string;
  /** The wallet has no vault: there is nothing to lock. */
  lockNoVault: (w: string, c: number) => string;
  lockNotAllowed: (w: string, c: number) => string;
  lockRefused: (w: string, c: number, reason: string) => string;
  lockExpired: (w: string, c: number) => string;
  alertLockedByOwner: (w: string, c: number) => string;
  /** A lock by a wallet other than the account itself. Only a signer or, after
   *  a replacement, the controlling primary may lock, so the copy names both
   *  rather than assert a role it has not read (Codex #3092). */
  alertLockedBy: (w: string, c: number, by: string) => string;
  /** `what`: the asset and amount; `when`: the release time, UTC. */
  /** `lockHint`: whether a LOCK from Telegram would lock this vault. It
   *  would not where this keeper does not work LOCK requests (the duty off,
   *  or no signing key), nor for a vault whose wallet a replacement retired:
   *  the alert goes to the wallet that replaced it, and a LOCK from that
   *  wallet's chat locks that wallet's own vault (Codex #3092 r10, r11). */
  alertPayout: (w: string, c: number, what: string, to: string, when: string, code: string, lockHint: boolean) => string;
  /** A due payout the chain refuses because too little would arrive: the least that has to, and what would. */
  /** Said after `alertPayout` when the withdrawal limit held the payout for
   *  want of a vouched price. */
  payoutPriceHeld: string;
  alertPayoutShort: (w: string, c: number, least: string, arrives: string, to: string) => string;
  /** A proposed replacement of the primary wallet. The contract refuses the
   *  owner's cancel while a signer holds a lock (`OwnerCannotCancelWhileSignerLock`),
   *  so the advice to cancel says so instead of offering an action that
   *  would fail (Codex #3092). */
  alertReplacement: (w: string, c: number, nominee: string, by: string) => string;
  /** A loan queued to join a borrowing; `when` is UTC, "YYYY-MM-DD HH:MM". */
  alertGather: (w: string, c: number, loanId: number, borrowingId: number, by: string, when: string) => string;
  /** #3797 / #4028 — a delayed change (`what`, from {@link Copy.change});
   *  `by` the key that asked, null where the event names none; `when` UTC. */
  alertChange: (w: string, c: number, what: string, by: string | null, when: string, lockHint: boolean) => string;
  /** The words for one delayed change, filled from its fields. */
  change: (k: ChangeKind, f: ChangeFields) => string;
  /** The first line of an alert whose event could only be read later than it
   *  happened; `when` is UTC. */
  late: (when: string) => string;
  pushTitle: string;
};

/** The fields a delayed change carries (`message.ts`). */
export interface ChangeFields {
  subject: string | null;
  value: number | null;
  what: string | null;
}
/** A duration's unit: the largest of day, hour, minute and second that
 *  divides it exactly, so the figure shown is the figure set. */
type Unit = 'd' | 'h' | 'm' | 's';
type Phrases = { [K in ChangeKind]: (f: { s: string; v: number; what: string; d: string }) => string };

/** `sec` in the largest unit that divides it exactly. */
export function durationParts(sec: number): { n: number; u: Unit } {
  if (sec > 0 && sec % 86_400 === 0) return { n: sec / 86_400, u: 'd' };
  if (sec > 0 && sec % 3_600 === 0) return { n: sec / 3_600, u: 'h' };
  if (sec > 0 && sec % 60 === 0) return { n: sec / 60, u: 'm' };
  return { n: sec, u: 's' };
}

function changeIn(p: Phrases, unit: (n: number, u: Unit) => string): Copy['change'] {
  return (k, f) => {
    const v = f.value ?? 0;
    const { n, u } = durationParts(v);
    return p[k]({ s: f.subject ?? '?', v, what: f.what ?? '?', d: unit(n, u) });
  };
}

/** A duration's figure and unit in words, per locale: the one wording the
 *  change alert and the protection-step alert (#4890) both use. */
const UNIT_WORDS: Record<Locale, (n: number, u: Unit) => string> = {
  en: (n, u) => `${n} ${u === 'd' ? (n === 1 ? 'day' : 'days') : u === 'h' ? (n === 1 ? 'hour' : 'hours') : u === 'm' ? (n === 1 ? 'minute' : 'minutes') : n === 1 ? 'second' : 'seconds'}`,
  es: (n, u) => `${n} ${u === 'd' ? (n === 1 ? 'día' : 'días') : u === 'h' ? (n === 1 ? 'hora' : 'horas') : u === 'm' ? (n === 1 ? 'minuto' : 'minutos') : n === 1 ? 'segundo' : 'segundos'}`,
  fr: (n, u) => `${n} ${u === 'd' ? (n === 1 ? 'jour' : 'jours') : u === 'h' ? (n === 1 ? 'heure' : 'heures') : u === 'm' ? (n === 1 ? 'minute' : 'minutes') : n === 1 ? 'seconde' : 'secondes'}`,
  de: (n, u) => `${n} ${u === 'd' ? (n === 1 ? 'Tag' : 'Tage') : u === 'h' ? (n === 1 ? 'Stunde' : 'Stunden') : u === 'm' ? (n === 1 ? 'Minute' : 'Minuten') : n === 1 ? 'Sekunde' : 'Sekunden'}`,
  ja: (n, u) => `${n} ${u === 'd' ? '日' : u === 'h' ? '時間' : u === 'm' ? '分' : '秒'}`,
  zh: (n, u) => `${n} ${u === 'd' ? '天' : u === 'h' ? '小时' : u === 'm' ? '分钟' : '秒'}`,
  ko: (n, u) => `${n}${u === 'd' ? '일' : u === 'h' ? '시간' : u === 'm' ? '분' : '초'}`,
  hi: (n, u) => `${n} ${u === 'd' ? 'दिन' : u === 'h' ? 'घंटे' : u === 'm' ? 'मिनट' : 'सेकंड'}`,
  ta: (n, u) => `${n} ${u === 'd' ? 'நாள்' : u === 'h' ? 'மணி' : u === 'm' ? 'நிமிடம்' : 'விநாடி'}`,
  ar: (n, u) => `${n} ${u === 'd' ? 'يوم' : u === 'h' ? 'ساعة' : u === 'm' ? 'دقيقة' : 'ثانية'}`,
};

/** `sec` in words, in the largest unit that divides it exactly. */
export function durationWords(locale: string | null | undefined, sec: number): string {
  const { n, u } = durationParts(sec);
  const l = locale && (SUPPORTED_LOCALES as readonly string[]).includes(locale) ? (locale as Locale) : 'en';
  return UNIT_WORDS[l](n, u);
}

const COPY: Record<Locale, Copy> = {
  en: {
    lockDone: (w, c) => `Locked: the vault of wallet ${w} on chain ${c} is now locked. Every queued payout and position transfer was cancelled, and nothing new can be queued. Every loan waiting to join one of the account's borrowings was cancelled too, and so was every exit-instruction change still waiting. Set any of them again after unlocking if you still want it. Unlocking takes its full waiting time and is requested from the app.`,
    lockAlready: (w, c) => `Wallet ${w} on chain ${c} was already locked. Nothing changed.`,
    lockAgain: (w, c) => `Wallet ${w} on chain ${c} was already locked. The lock was set again, which cancels any pending unlock or other loosening change.`,
    lockNoVault: (w, c) => `Wallet ${w} on chain ${c} has no vault, so there is nothing to lock.`,
    lockNotAllowed: (w, c) => `Wallet ${w} on chain ${c} was not locked: you have not allowed the keeper to lock your vault. Grant the lock permission in the app, or lock the vault from the app now.`,
    lockRefused: (w, c, r) => `Wallet ${w} on chain ${c} was not locked: the protocol refused the call (${r}). Lock the vault from the app.`,
    lockExpired: (w, c) => `Your LOCK for wallet ${w} on chain ${c} was not acted on within an hour, so it was dropped and nothing was locked. Send LOCK again if you still want the vault locked.`,
    alertLockedByOwner: (w, c) => `The vault of wallet ${w} on chain ${c} was locked by its owner (from the app, or by the keeper on your LOCK). Every queued payout and position transfer was cancelled. Every loan waiting to join one of the account's borrowings was cancelled too, and so was every exit-instruction change still waiting. Set any of them again after unlocking if you still want it.`,
    alertLockedBy: (w, c, by) => `The vault of wallet ${w} on chain ${c} was locked by ${by}, a wallet allowed to lock it (one of its signers, or its primary wallet after a replacement). Every queued payout and position transfer was cancelled. Every loan waiting to join one of the account's borrowings was cancelled too, and so was every exit-instruction change still waiting. Set any of them again after unlocking if you still want it. If you did not expect this, check its signers and primary wallet in the app.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `A payout from the vault of wallet ${w} on chain ${c} was queued: ${what} to ${to}, released no earlier than ${when} UTC. Request code ${code}; the app shows the same code for this payout. ${lockHint ? 'If you did not ask for it, cancel it in the app or send LOCK.' : 'If you did not ask for it, cancel it or lock the vault in the app.'}`,
    payoutPriceHeld: 'No vouched price is on record for this asset now, so it waits past that time until the price can be vouched for again. If its price source is on record as ended, it leaves whole once its delay has passed.',
    alertPayoutShort: (w, c, least, arrives, to) => `A payout from the vault of wallet ${w} on chain ${c} cannot be sent: at least ${least} has to reach ${to}, and only ${arrives} would arrive, because the token delivers less than is sent. Nothing left the vault. The payout stays queued until you cancel it in the app. You can then ask again and accept the smaller amount.`,
    alertReplacement: (w, c, n, by) => `A replacement of the primary wallet ${w} on chain ${c} was proposed by ${by}, naming ${n} as the new primary. If you did not ask for it, cancel it in the app. While one of your signers holds a lock on the vault, only a signer can cancel it, so ask one of them to.`,
    alertGather: (w, c, l, b, by, when) => `${by} queued loan #${l} to join borrowing #${b} of the wallet ${w} on chain ${c}. It can join no earlier than ${when} UTC, and from then that borrowing's exit instruction can sell this loan's collateral. If you did not ask for it, cancel it in the app before then. Locking the vault also cancels it.`,
    alertChange: (w, c, what, by, when, lockHint) => `A change to the protected vault of wallet ${w} on chain ${c} is waiting: ${what}.${by ? ` It was asked by ${by}.` : ' This alert cannot say who asked for it: the record of this change does not name them.'} It applies no earlier than ${when} UTC. ${lockHint ? 'If you did not ask for it, cancel it in the app before then, or send LOCK: a lock ends it.' : 'If you did not ask for it, cancel it in the app before then, or lock the vault in the app: a lock ends it.'}`,
    change: changeIn(
      {
      signerAdd: ({ s, v, what, d }) => `adding ${s} as a signer`,
      signerRemove: ({ s, v, what, d }) => `removing the signer ${s}`,
      allowlistAdd: ({ s, v, what, d }) => `adding ${s} to the approved payout destinations`,
      delayLower: ({ s, v, what, d }) => `lowering the protection delay to ${d}`,
      protectionOff: ({ s, v, what, d }) => `switching protected mode off`,
      unlock: ({ s, v, what, d }) => `unlocking the vault`,
      cosignOff: ({ s, v, what, d }) => `switching off the co-sign requirement on payouts`,
      recoveryAddress: ({ s, v, what, d }) => `setting ${s} as the recovery address`,
      claimSetting: ({ s, v, what, d }) => `letting the recovery address claim the account after a wait of ${d}`,
      recoveryClaim: ({ s, v, what, d }) => `a claim of the account by its recovery address ${s}`,
      positionMove: ({ s, v, what, d }) => `moving the account's positions to ${s}`,
      readyTopUp: ({ s, v, what, d }) => `moving ${what} from the Protected balance into Ready`,
      readyIdle: ({ s, v, what, d }) => v === 0 ? `turning off the expiry of the Ready balance` : `lengthening the Ready balance's idle period to ${d}`,
      exitLoosen: ({ s, v, what, d }) => `loosening the exit instruction of borrowing #${v}`,
      },
      UNIT_WORDS.en,
    ),
    late: (when) => `Late alert: this happened at ${when} UTC and could only be read now.`,
    pushTitle: 'Vaipakam protected vault',
  },
  es: {
    lockDone: (w, c) => `Bloqueada: la bóveda de la billetera ${w} en la cadena ${c} ya está bloqueada. Se cancelaron todos los pagos y transferencias de posiciones en cola, y no se puede poner nada nuevo en cola. También se cancelaron todos los préstamos en espera de unirse a uno de sus préstamos agrupados, y todos los cambios de instrucción de salida aún en espera. Si aún los quieres, vuelve a configurarlos después de desbloquear. Desbloquearla tarda todo su plazo de espera y se solicita desde la app.`,
    lockAlready: (w, c) => `La billetera ${w} en la cadena ${c} ya estaba bloqueada. No cambió nada.`,
    lockAgain: (w, c) => `La billetera ${w} en la cadena ${c} ya estaba bloqueada. El bloqueo se aplicó de nuevo, lo que cancela cualquier desbloqueo pendiente u otro cambio que relaje la protección.`,
    lockNoVault: (w, c) => `La billetera ${w} en la cadena ${c} no tiene bóveda, así que no hay nada que bloquear.`,
    lockNotAllowed: (w, c) => `La billetera ${w} en la cadena ${c} no se bloqueó: no has permitido al keeper bloquear tu bóveda. Concede el permiso de bloqueo en la app o bloquea la bóveda desde la app ahora.`,
    lockRefused: (w, c, r) => `La billetera ${w} en la cadena ${c} no se bloqueó: el protocolo rechazó la llamada (${r}). Bloquea la bóveda desde la app.`,
    lockExpired: (w, c) => `Tu LOCK para la billetera ${w} en la cadena ${c} no se atendió en una hora, así que se descartó y no se bloqueó nada. Envía LOCK de nuevo si aún quieres bloquear la bóveda.`,
    alertLockedByOwner: (w, c) => `La bóveda de la billetera ${w} en la cadena ${c} fue bloqueada por su propietario (desde la app, o por el keeper tras tu LOCK). Se cancelaron todos los pagos y transferencias de posiciones en cola. También se cancelaron todos los préstamos en espera de unirse a uno de sus préstamos agrupados, y todos los cambios de instrucción de salida aún en espera. Si aún los quieres, vuelve a configurarlos después de desbloquear.`,
    alertLockedBy: (w, c, by) => `La bóveda de la billetera ${w} en la cadena ${c} fue bloqueada por ${by}, una billetera autorizada para bloquearla (uno de sus firmantes, o su billetera principal tras un reemplazo). Se cancelaron todos los pagos y transferencias de posiciones en cola. También se cancelaron todos los préstamos en espera de unirse a uno de sus préstamos agrupados, y todos los cambios de instrucción de salida aún en espera. Si aún los quieres, vuelve a configurarlos después de desbloquear. Si no lo esperabas, revisa sus firmantes y su billetera principal en la app.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `Se puso en cola un pago desde la bóveda de la billetera ${w} en la cadena ${c}: ${what} a ${to}, liberado no antes de ${when} UTC. Código de solicitud ${code}; la app muestra el mismo código para este pago. ${lockHint ? 'Si no lo pediste, cancélalo en la app o envía LOCK.' : 'Si no lo pediste, cancélalo o bloquea la bóveda en la app.'}`,
    payoutPriceHeld: 'Ahora no hay un precio avalado para este activo, así que espera más allá de esa hora hasta que el precio vuelva a poder avalarse. Si consta que su fuente de precio ha terminado, sale entero una vez pasado su plazo.',
    alertPayoutShort: (w, c, least, arrives, to) => `No se puede enviar un pago desde la bóveda de la billetera ${w} en la cadena ${c}: a ${to} deben llegar al menos ${least} y solo llegarían ${arrives}, porque el token entrega menos de lo que se envía. Nada salió de la bóveda. El pago sigue en cola hasta que lo canceles en la app. Después puedes pedirlo de nuevo y aceptar la cantidad menor.`,
    alertReplacement: (w, c, n, by) => `${by} propuso reemplazar la billetera principal ${w} en la cadena ${c}, nombrando a ${n} como nueva principal. Si no lo pediste, cancélalo en la app. Mientras uno de tus firmantes mantenga un bloqueo sobre la bóveda, solo un firmante puede cancelarlo, así que pídeselo a uno de ellos.`,
    alertGather: (w, c, l, b, by, when) => `${by} puso en cola el préstamo #${l} para unirse al préstamo agrupado #${b} de la billetera ${w} en la cadena ${c}. Puede unirse no antes de ${when} UTC y, desde entonces, la instrucción de salida de ese préstamo agrupado puede vender la garantía de este préstamo. Si no lo pediste, cancélalo en la app antes de esa hora. Bloquear la bóveda también lo cancela.`,
    alertChange: (w, c, what, by, when, lockHint) => `Hay un cambio en espera en la bóveda protegida de la billetera ${w} en la cadena ${c}: ${what}.${by ? ` Lo pidió ${by}.` : ' Este aviso no puede decir quién lo pidió: el registro de este cambio no lo indica.'} Se aplica no antes de ${when} UTC. ${lockHint ? 'Si no lo pediste, cancélalo en la app antes de esa hora o envía LOCK: un bloqueo lo termina.' : 'Si no lo pediste, cancélalo en la app antes de esa hora o bloquea la bóveda en la app: un bloqueo lo termina.'}`,
    change: changeIn(
      {
      signerAdd: ({ s, v, what, d }) => `añadir ${s} como firmante`,
      signerRemove: ({ s, v, what, d }) => `quitar al firmante ${s}`,
      allowlistAdd: ({ s, v, what, d }) => `añadir ${s} a los destinos de pago aprobados`,
      delayLower: ({ s, v, what, d }) => `reducir el retraso de protección a ${d}`,
      protectionOff: ({ s, v, what, d }) => `desactivar el modo protegido`,
      unlock: ({ s, v, what, d }) => `desbloquear la bóveda`,
      cosignOff: ({ s, v, what, d }) => `desactivar la exigencia de cofirma en los pagos`,
      recoveryAddress: ({ s, v, what, d }) => `establecer ${s} como dirección de recuperación`,
      claimSetting: ({ s, v, what, d }) => `permitir que la dirección de recuperación reclame la cuenta tras una espera de ${d}`,
      recoveryClaim: ({ s, v, what, d }) => `una reclamación de la cuenta por su dirección de recuperación ${s}`,
      positionMove: ({ s, v, what, d }) => `mover las posiciones de la cuenta a ${s}`,
      readyTopUp: ({ s, v, what, d }) => `mover ${what} del saldo Protegido a Ready`,
      readyIdle: ({ s, v, what, d }) => v === 0 ? `desactivar la caducidad del saldo Ready` : `alargar el periodo de inactividad del saldo Ready a ${d}`,
      exitLoosen: ({ s, v, what, d }) => `relajar la instrucción de salida del préstamo agrupado #${v}`,
      },
      UNIT_WORDS.es,
    ),
    late: (when) => `Aviso tardío: esto ocurrió el ${when} UTC y solo se pudo leer ahora.`,
    pushTitle: 'Bóveda protegida de Vaipakam',
  },
  fr: {
    lockDone: (w, c) => `Verrouillé : le coffre du portefeuille ${w} sur la chaîne ${c} est maintenant verrouillé. Tous les paiements et transferts de position en file d'attente ont été annulés, et rien de nouveau ne peut être mis en file. Tous les prêts en attente de rejoindre l'un de ses emprunts groupés ont aussi été annulés, ainsi que tout changement d'instruction de sortie encore en attente. Si vous les voulez toujours, refaites-les après le déverrouillage. Le déverrouillage prend tout son délai d'attente et se demande depuis l'application.`,
    lockAlready: (w, c) => `Le portefeuille ${w} sur la chaîne ${c} était déjà verrouillé. Rien n'a changé.`,
    lockAgain: (w, c) => `Le portefeuille ${w} sur la chaîne ${c} était déjà verrouillé. Le verrou a été posé à nouveau, ce qui annule tout déverrouillage en attente ou autre changement qui assouplit la protection.`,
    lockNoVault: (w, c) => `Le portefeuille ${w} sur la chaîne ${c} n'a pas de coffre, il n'y a donc rien à verrouiller.`,
    lockNotAllowed: (w, c) => `Le portefeuille ${w} sur la chaîne ${c} n'a pas été verrouillé : vous n'avez pas autorisé le keeper à verrouiller votre coffre. Accordez la permission de verrouillage dans l'application, ou verrouillez le coffre depuis l'application maintenant.`,
    lockRefused: (w, c, r) => `Le portefeuille ${w} sur la chaîne ${c} n'a pas été verrouillé : le protocole a refusé l'appel (${r}). Verrouillez le coffre depuis l'application.`,
    lockExpired: (w, c) => `Votre LOCK pour le portefeuille ${w} sur la chaîne ${c} n'a pas été traité dans l'heure, il a donc été abandonné et rien n'a été verrouillé. Renvoyez LOCK si vous voulez toujours verrouiller le coffre.`,
    alertLockedByOwner: (w, c) => `Le coffre du portefeuille ${w} sur la chaîne ${c} a été verrouillé par son propriétaire (depuis l'application, ou par le keeper sur votre LOCK). Tous les paiements et transferts de position en file d'attente ont été annulés. Tous les prêts en attente de rejoindre l'un de ses emprunts groupés ont aussi été annulés, ainsi que tout changement d'instruction de sortie encore en attente. Si vous les voulez toujours, refaites-les après le déverrouillage.`,
    alertLockedBy: (w, c, by) => `Le coffre du portefeuille ${w} sur la chaîne ${c} a été verrouillé par ${by}, un portefeuille autorisé à le verrouiller (l'un de ses signataires, ou son portefeuille principal après un remplacement). Tous les paiements et transferts de position en file d'attente ont été annulés. Tous les prêts en attente de rejoindre l'un de ses emprunts groupés ont aussi été annulés, ainsi que tout changement d'instruction de sortie encore en attente. Si vous les voulez toujours, refaites-les après le déverrouillage. Si vous ne vous y attendiez pas, vérifiez ses signataires et son portefeuille principal dans l'application.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `Un paiement depuis le coffre du portefeuille ${w} sur la chaîne ${c} a été mis en file : ${what} vers ${to}, libéré au plus tôt le ${when} UTC. Code de demande ${code} ; l'application affiche le même code pour ce paiement. ${lockHint ? 'Si vous ne l\'avez pas demandé, annulez-le dans l\'application ou envoyez LOCK.' : 'Si vous ne l\'avez pas demandé, annulez-le ou verrouillez le coffre dans l\'application.'}`,
    payoutPriceHeld: "Aucun prix confirmé n'existe actuellement pour cet actif ; il attend donc au-delà de cette heure jusqu'à ce que le prix puisse de nouveau être confirmé. Si l'arrêt de sa source de prix est enregistré, il part en entier une fois son délai écoulé.",
    alertPayoutShort: (w, c, least, arrives, to) => `Un paiement depuis le coffre du portefeuille ${w} sur la chaîne ${c} ne peut pas être envoyé : au moins ${least} doit arriver à ${to}, et seulement ${arrives} arriverait, car le jeton livre moins que ce qui est envoyé. Rien n'a quitté le coffre. Le paiement reste en file jusqu'à ce que vous l'annuliez dans l'application. Vous pourrez alors le redemander en acceptant le montant plus faible.`,
    alertReplacement: (w, c, n, by) => `${by} a proposé de remplacer le portefeuille principal ${w} sur la chaîne ${c}, en désignant ${n} comme nouveau principal. Si vous ne l'avez pas demandé, annulez-le dans l'application. Tant qu'un de vos signataires maintient un verrouillage sur le coffre, seul un signataire peut l'annuler : demandez-le à l'un d'eux.`,
    alertGather: (w, c, l, b, by, when) => `${by} a mis en file le prêt n°${l} pour rejoindre l'emprunt groupé n°${b} du portefeuille ${w} sur la chaîne ${c}. Il peut le rejoindre au plus tôt le ${when} UTC, et dès lors l'instruction de sortie de cet emprunt groupé peut vendre la garantie de ce prêt. Si vous ne l'avez pas demandé, annulez-le dans l'application avant cette heure. Verrouiller le coffre l'annule aussi.`,
    alertChange: (w, c, what, by, when, lockHint) => `Un changement est en attente sur le coffre protégé du portefeuille ${w} sur la chaîne ${c} : ${what}.${by ? ` Il a été demandé par ${by}.` : ' Cette alerte ne peut pas dire qui l\'a demandé : l\'enregistrement de ce changement ne l\'indique pas.'} Il s'applique au plus tôt le ${when} UTC. ${lockHint ? 'Si vous ne l\'avez pas demandé, annulez-le dans l\'application avant cette heure, ou envoyez LOCK : un verrouillage y met fin.' : 'Si vous ne l\'avez pas demandé, annulez-le dans l\'application avant cette heure, ou verrouillez le coffre dans l\'application : un verrouillage y met fin.'}`,
    change: changeIn(
      {
      signerAdd: ({ s, v, what, d }) => `l'ajout de ${s} comme signataire`,
      signerRemove: ({ s, v, what, d }) => `le retrait du signataire ${s}`,
      allowlistAdd: ({ s, v, what, d }) => `l'ajout de ${s} aux destinations de paiement approuvées`,
      delayLower: ({ s, v, what, d }) => `la réduction du délai de protection à ${d}`,
      protectionOff: ({ s, v, what, d }) => `la désactivation du mode protégé`,
      unlock: ({ s, v, what, d }) => `le déverrouillage du coffre`,
      cosignOff: ({ s, v, what, d }) => `la suppression de la cosignature exigée sur les paiements`,
      recoveryAddress: ({ s, v, what, d }) => `la désignation de ${s} comme adresse de récupération`,
      claimSetting: ({ s, v, what, d }) => `l'autorisation pour l'adresse de récupération de réclamer le compte après une attente de ${d}`,
      recoveryClaim: ({ s, v, what, d }) => `une réclamation du compte par son adresse de récupération ${s}`,
      positionMove: ({ s, v, what, d }) => `le transfert des positions du compte vers ${s}`,
      readyTopUp: ({ s, v, what, d }) => `le transfert de ${what} du solde Protégé vers Ready`,
      readyIdle: ({ s, v, what, d }) => v === 0 ? `la suppression de l'expiration du solde Ready` : `l'allongement de la période d'inactivité du solde Ready à ${d}`,
      exitLoosen: ({ s, v, what, d }) => `l'assouplissement de l'instruction de sortie de l'emprunt groupé n°${v}`,
      },
      UNIT_WORDS.fr,
    ),
    late: (when) => `Alerte tardive : cela s'est produit le ${when} UTC et n'a pu être lu que maintenant.`,
    pushTitle: 'Coffre protégé Vaipakam',
  },
  de: {
    lockDone: (w, c) => `Gesperrt: Der Tresor von Wallet ${w} auf Chain ${c} ist jetzt gesperrt. Alle wartenden Auszahlungen und Positionsübertragungen wurden storniert, und es kann nichts Neues eingereiht werden. Auch alle Kredite, die auf den Beitritt zu einer ihrer Kreditgruppen warteten, wurden storniert, ebenso jede noch wartende Änderung einer Ausstiegsanweisung. Wenn Sie sie weiterhin möchten, richten Sie sie nach dem Entsperren erneut ein. Das Entsperren dauert die volle Wartezeit und wird in der App beantragt.`,
    lockAlready: (w, c) => `Wallet ${w} auf Chain ${c} war bereits gesperrt. Es hat sich nichts geändert.`,
    lockAgain: (w, c) => `Wallet ${w} auf Chain ${c} war bereits gesperrt. Die Sperre wurde erneut gesetzt; damit sind eine anstehende Entsperrung und jede andere anstehende Lockerung aufgehoben.`,
    lockNoVault: (w, c) => `Wallet ${w} auf Chain ${c} hat keinen Tresor, daher gibt es nichts zu sperren.`,
    lockNotAllowed: (w, c) => `Wallet ${w} auf Chain ${c} wurde nicht gesperrt: Sie haben dem Keeper das Sperren Ihres Tresors nicht erlaubt. Erteilen Sie die Sperrberechtigung in der App oder sperren Sie den Tresor jetzt in der App.`,
    lockRefused: (w, c, r) => `Wallet ${w} auf Chain ${c} wurde nicht gesperrt: Das Protokoll hat den Aufruf abgelehnt (${r}). Sperren Sie den Tresor in der App.`,
    lockExpired: (w, c) => `Ihr LOCK für Wallet ${w} auf Chain ${c} wurde nicht innerhalb einer Stunde bearbeitet, daher wurde er verworfen und nichts gesperrt. Senden Sie LOCK erneut, wenn Sie den Tresor weiterhin sperren möchten.`,
    alertLockedByOwner: (w, c) => `Der Tresor von Wallet ${w} auf Chain ${c} wurde von seinem Eigentümer gesperrt (in der App oder durch den Keeper auf Ihr LOCK). Alle wartenden Auszahlungen und Positionsübertragungen wurden storniert. Auch alle Kredite, die auf den Beitritt zu einer ihrer Kreditgruppen warteten, wurden storniert, ebenso jede noch wartende Änderung einer Ausstiegsanweisung. Wenn Sie sie weiterhin möchten, richten Sie sie nach dem Entsperren erneut ein.`,
    alertLockedBy: (w, c, by) => `Der Tresor von Wallet ${w} auf Chain ${c} wurde von ${by} gesperrt, einer Wallet, die ihn sperren darf (einer seiner Unterzeichner oder nach einer Ersetzung seine primäre Wallet). Alle wartenden Auszahlungen und Positionsübertragungen wurden storniert. Auch alle Kredite, die auf den Beitritt zu einer ihrer Kreditgruppen warteten, wurden storniert, ebenso jede noch wartende Änderung einer Ausstiegsanweisung. Wenn Sie sie weiterhin möchten, richten Sie sie nach dem Entsperren erneut ein. Falls Sie das nicht erwartet haben, prüfen Sie seine Unterzeichner und seine primäre Wallet in der App.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `Eine Auszahlung aus dem Tresor von Wallet ${w} auf Chain ${c} wurde eingereiht: ${what} an ${to}, frühestens freigegeben am ${when} UTC. Anfragecode ${code}; die App zeigt für diese Auszahlung denselben Code. ${lockHint ? 'Falls Sie sie nicht angefordert haben, stornieren Sie sie in der App oder senden Sie LOCK.' : 'Falls Sie sie nicht angefordert haben, stornieren Sie sie oder sperren Sie den Tresor in der App.'}`,
    payoutPriceHeld: 'Für diesen Vermögenswert liegt derzeit kein bestätigter Preis vor, daher wartet die Auszahlung über diesen Zeitpunkt hinaus, bis der Preis wieder bestätigt werden kann. Ist das Ende seiner Preisquelle vermerkt, geht sie nach Ablauf der Wartezeit vollständig hinaus.',
    alertPayoutShort: (w, c, least, arrives, to) => `Eine Auszahlung aus dem Tresor von Wallet ${w} auf Chain ${c} kann nicht gesendet werden: Mindestens ${least} müssen bei ${to} ankommen, es würden aber nur ${arrives} ankommen, weil der Token weniger liefert, als gesendet wird. Nichts hat den Tresor verlassen. Die Auszahlung bleibt eingereiht, bis Sie sie in der App stornieren. Danach können Sie sie neu anfordern und den kleineren Betrag akzeptieren.`,
    alertReplacement: (w, c, n, by) => `${by} hat vorgeschlagen, die primäre Wallet ${w} auf Chain ${c} zu ersetzen, mit ${n} als neuer primärer Wallet. Falls Sie das nicht angefordert haben, stornieren Sie es in der App. Solange einer Ihrer Unterzeichner den Tresor gesperrt hält, kann nur ein Unterzeichner es stornieren; bitten Sie einen von ihnen darum.`,
    alertGather: (w, c, l, b, by, when) => `${by} hat Kredit #${l} eingereiht, um der Kreditgruppe #${b} der Wallet ${w} auf Chain ${c} beizutreten. Er kann frühestens am ${when} UTC beitreten, und ab dann kann die Ausstiegsanweisung dieser Kreditgruppe die Sicherheit dieses Kredits verkaufen. Falls Sie das nicht angefordert haben, stornieren Sie es vorher in der App. Eine Sperre des Tresors storniert es ebenfalls.`,
    alertChange: (w, c, what, by, when, lockHint) => `Für den geschützten Tresor von Wallet ${w} auf Chain ${c} wartet eine Änderung: ${what}.${by ? ` Angefordert von ${by}.` : ' Diese Meldung kann nicht sagen, wer sie angefordert hat: der Eintrag dieser Änderung nennt es nicht.'} Sie gilt frühestens ab ${when} UTC. ${lockHint ? 'Falls Sie sie nicht angefordert haben, stornieren Sie sie vorher in der App oder senden Sie LOCK: eine Sperre beendet sie.' : 'Falls Sie sie nicht angefordert haben, stornieren Sie sie vorher in der App oder sperren Sie den Tresor in der App: eine Sperre beendet sie.'}`,
    change: changeIn(
      {
      signerAdd: ({ s, v, what, d }) => `${s} als Unterzeichner hinzufügen`,
      signerRemove: ({ s, v, what, d }) => `den Unterzeichner ${s} entfernen`,
      allowlistAdd: ({ s, v, what, d }) => `${s} zu den freigegebenen Auszahlungszielen hinzufügen`,
      delayLower: ({ s, v, what, d }) => `die Schutzverzögerung auf ${d} senken`,
      protectionOff: ({ s, v, what, d }) => `den geschützten Modus ausschalten`,
      unlock: ({ s, v, what, d }) => `den Tresor entsperren`,
      cosignOff: ({ s, v, what, d }) => `die Mitzeichnungspflicht für Auszahlungen ausschalten`,
      recoveryAddress: ({ s, v, what, d }) => `${s} als Wiederherstellungsadresse festlegen`,
      claimSetting: ({ s, v, what, d }) => `der Wiederherstellungsadresse erlauben, das Konto nach einer Wartezeit von ${d} zu beanspruchen`,
      recoveryClaim: ({ s, v, what, d }) => `ein Anspruch auf das Konto durch seine Wiederherstellungsadresse ${s}`,
      positionMove: ({ s, v, what, d }) => `die Positionen des Kontos zu ${s} verschieben`,
      readyTopUp: ({ s, v, what, d }) => `${what} vom geschützten Guthaben nach Ready verschieben`,
      readyIdle: ({ s, v, what, d }) => v === 0 ? `den Ablauf des Ready-Guthabens ausschalten` : `die Ruhezeit des Ready-Guthabens auf ${d} verlängern`,
      exitLoosen: ({ s, v, what, d }) => `die Ausstiegsanweisung der Kreditgruppe #${v} lockern`,
      },
      UNIT_WORDS.de,
    ),
    late: (when) => `Verspätete Meldung: Dies geschah am ${when} UTC und konnte erst jetzt gelesen werden.`,
    pushTitle: 'Geschützter Vaipakam-Tresor',
  },
  ja: {
    lockDone: (w, c) => `ロックしました：チェーン ${c} のウォレット ${w} のボールトはロックされました。キュー中の支払いとポジション移転はすべて取り消され、新たにキューに入れることはできません。借入グループへの参加を待っていたローンもすべて取り消され、待機中の退出指示の変更もすべて取り消されました。必要であれば、ロック解除後にもう一度設定してください。ロック解除には所定の待機時間がすべてかかり、アプリから申請します。`,
    lockAlready: (w, c) => `チェーン ${c} のウォレット ${w} はすでにロックされていました。変更はありません。`,
    lockAgain: (w, c) => `チェーン ${c} のウォレット ${w} はすでにロックされていました。ロックを再設定したため、保留中のロック解除や保護を緩めるその他の変更はすべて取り消されました。`,
    lockNoVault: (w, c) => `チェーン ${c} のウォレット ${w} にはボールトがないため、ロックするものがありません。`,
    lockNotAllowed: (w, c) => `チェーン ${c} のウォレット ${w} はロックされませんでした。キーパーにボールトのロックを許可していません。アプリでロック権限を付与するか、今すぐアプリからボールトをロックしてください。`,
    lockRefused: (w, c, r) => `チェーン ${c} のウォレット ${w} はロックされませんでした。プロトコルが呼び出しを拒否しました（${r}）。アプリからボールトをロックしてください。`,
    lockExpired: (w, c) => `チェーン ${c} のウォレット ${w} への LOCK は1時間以内に処理されなかったため破棄され、何もロックされていません。まだロックしたい場合は、もう一度 LOCK を送ってください。`,
    alertLockedByOwner: (w, c) => `チェーン ${c} のウォレット ${w} のボールトが所有者によってロックされました（アプリから、またはあなたの LOCK によりキーパーが実行）。キュー中の支払いとポジション移転はすべて取り消されました。借入グループへの参加を待っていたローンもすべて取り消され、待機中の退出指示の変更もすべて取り消されました。必要であれば、ロック解除後にもう一度設定してください。`,
    alertLockedBy: (w, c, by) => `チェーン ${c} のウォレット ${w} のボールトが、ロック権限を持つウォレット ${by}（署名者の一人、または置き換え後のプライマリウォレット）によってロックされました。キュー中の支払いとポジション移転はすべて取り消されました。借入グループへの参加を待っていたローンもすべて取り消され、待機中の退出指示の変更もすべて取り消されました。必要であれば、ロック解除後にもう一度設定してください。心当たりがない場合は、アプリで署名者とプライマリウォレットを確認してください。`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `チェーン ${c} のウォレット ${w} のボールトから支払いがキューに入りました：${what} を ${to} へ、${when} UTC 以降に解放。リクエストコード ${code}（アプリにもこの支払いの同じコードが表示されます）。${lockHint ? '心当たりがない場合は、アプリで取り消すか LOCK を送ってください。' : '心当たりがない場合は、アプリで取り消すかボールトをロックしてください。'}`,
    payoutPriceHeld: '現在この資産には確認済みの価格がないため、価格が再び確認できるまで、この時刻を過ぎても待機します。価格ソースの終了が記録されている場合は、待機時間の経過後に全額が支払われます。',
    alertPayoutShort: (w, c, least, arrives, to) => `チェーン ${c} のウォレット ${w} のボールトからの支払いを送れません：${to} に少なくとも ${least} が届く必要がありますが、トークンが送った量より少なく届けるため、届くのは ${arrives} だけです。ボールトからは何も出ていません。この支払いは、アプリで取り消すまでキューに残ります。取り消した後、少ない額を受け入れてもう一度申請できます。`,
    alertReplacement: (w, c, n, by) => `${by} が、チェーン ${c} のプライマリウォレット ${w} を ${n} に置き換えることを提案しました。心当たりがない場合は、アプリで取り消してください。 署名者のいずれかがボールトをロックしている間は、署名者しか取り消せないため、署名者に依頼してください。`,
    alertGather: (w, c, l, b, by, when) => `${by} が、チェーン ${c} のウォレット ${w} のローン #${l} を借入グループ #${b} に加える予約をしました。加わるのは早くても ${when} UTC で、それ以降はその借入グループの退出指示がこのローンの担保を売却できます。心当たりがない場合は、それまでにアプリで取り消してください。ボールトをロックしてもこれは取り消されます。`,
    alertChange: (w, c, what, by, when, lockHint) => `チェーン ${c} のウォレット ${w} の保護ボールトに変更が保留中です：${what}。${by ? `依頼者は ${by} です。` : 'この変更の記録には依頼者が記載されていないため、この通知では依頼者を示せません。'}適用は早くても ${when} UTC です。${lockHint ? '心当たりがない場合は、それまでにアプリで取り消すか LOCK を送ってください。ロックするとこの変更は終了します。' : '心当たりがない場合は、それまでにアプリで取り消すか、アプリでボールトをロックしてください。ロックするとこの変更は終了します。'}`,
    change: changeIn(
      {
      signerAdd: ({ s, v, what, d }) => `${s} を署名者に追加`,
      signerRemove: ({ s, v, what, d }) => `署名者 ${s} を削除`,
      allowlistAdd: ({ s, v, what, d }) => `${s} を承認済みの支払先に追加`,
      delayLower: ({ s, v, what, d }) => `保護の遅延を ${d} に短縮`,
      protectionOff: ({ s, v, what, d }) => `保護モードをオフにする`,
      unlock: ({ s, v, what, d }) => `ボールトのロック解除`,
      cosignOff: ({ s, v, what, d }) => `支払いの共同署名の要件をオフにする`,
      recoveryAddress: ({ s, v, what, d }) => `${s} を復旧アドレスに設定`,
      claimSetting: ({ s, v, what, d }) => `復旧アドレスが ${d} の待機後にアカウントを請求できるようにする`,
      recoveryClaim: ({ s, v, what, d }) => `復旧アドレス ${s} によるアカウントの請求`,
      positionMove: ({ s, v, what, d }) => `アカウントのポジションを ${s} に移す`,
      readyTopUp: ({ s, v, what, d }) => `${what} を保護残高から Ready に移す`,
      readyIdle: ({ s, v, what, d }) => v === 0 ? `Ready 残高の期限切れをオフにする` : `Ready 残高の待機期間を ${d} に延ばす`,
      exitLoosen: ({ s, v, what, d }) => `借入グループ #${v} の退出指示を緩める`,
      },
      UNIT_WORDS.ja,
    ),
    late: (when) => `遅れて届いた通知：これは ${when} UTC に発生し、今になって読み取れました。`,
    pushTitle: 'Vaipakam 保護ボールト',
  },
  zh: {
    lockDone: (w, c) => `已锁定：链 ${c} 上钱包 ${w} 的金库现已锁定。所有排队中的付款和头寸转移均已取消，且无法再排入新的。等待加入其借款组的贷款也已全部取消，所有仍在等待的退出指令变更也已取消。如仍需要，请在解锁后重新设置。解锁需要等满规定的等待时间，并须在应用中申请。`,
    lockAlready: (w, c) => `链 ${c} 上的钱包 ${w} 早已锁定。没有任何变化。`,
    lockAgain: (w, c) => `链 ${c} 上的钱包 ${w} 早已锁定。已再次设置锁定，这会取消任何待生效的解锁或其他放宽保护的更改。`,
    lockNoVault: (w, c) => `链 ${c} 上的钱包 ${w} 没有金库，因此没有可锁定的内容。`,
    lockNotAllowed: (w, c) => `链 ${c} 上的钱包 ${w} 未被锁定：你尚未允许 keeper 锁定你的金库。请在应用中授予锁定权限，或立即在应用中锁定金库。`,
    lockRefused: (w, c, r) => `链 ${c} 上的钱包 ${w} 未被锁定：协议拒绝了该调用（${r}）。请在应用中锁定金库。`,
    lockExpired: (w, c) => `你对链 ${c} 上钱包 ${w} 的 LOCK 请求在一小时内未被处理，因此已被丢弃，未锁定任何内容。如仍需锁定金库，请再次发送 LOCK。`,
    alertLockedByOwner: (w, c) => `链 ${c} 上钱包 ${w} 的金库已被其所有者锁定（通过应用，或由 keeper 根据你的 LOCK 执行）。所有排队中的付款和头寸转移均已取消。等待加入其借款组的贷款也已全部取消，所有仍在等待的退出指令变更也已取消。如仍需要，请在解锁后重新设置。`,
    alertLockedBy: (w, c, by) => `链 ${c} 上钱包 ${w} 的金库已被 ${by} 锁定，该钱包有权锁定它（其签名人之一，或替换后的主钱包）。所有排队中的付款和头寸转移均已取消。等待加入其借款组的贷款也已全部取消，所有仍在等待的退出指令变更也已取消。如仍需要，请在解锁后重新设置。如非预期，请在应用中检查其签名人和主钱包。`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `链 ${c} 上钱包 ${w} 的金库有一笔付款已排队：${what} 付给 ${to}，最早于 ${when} UTC 放行。请求码 ${code}；应用中这笔付款显示相同的码。${lockHint ? '如果不是你发起的，请在应用中取消或发送 LOCK。' : '如果不是你发起的，请在应用中取消或锁定金库。'}`,
    payoutPriceHeld: '该资产目前没有经确认的价格，因此在价格重新得到确认之前，即使过了该时间也会继续等待。如果记录显示其价格来源已终止，则在延迟期过后全额放行。',
    alertPayoutShort: (w, c, least, arrives, to) => `链 ${c} 上钱包 ${w} 的金库有一笔付款无法发送：至少须有 ${least} 到达 ${to}，但由于该代币实际送达的数量少于发送的数量，只会到达 ${arrives}。没有任何资产离开金库。这笔付款会一直排队，直到你在应用中取消。之后你可以重新申请并接受较小的数量。`,
    alertReplacement: (w, c, n, by) => `${by} 提议替换链 ${c} 上的主钱包 ${w}，新的主钱包为 ${n}。如果不是你发起的，请在应用中取消。 当你的某位签名人对金库设有锁定时，只有签名人可以取消，请让其中一位签名人取消。`,
    alertGather: (w, c, l, b, by, when) => `${by} 已将链 ${c} 上钱包 ${w} 的贷款 #${l} 排队加入借款组 #${b}。最早于 ${when} UTC 加入，此后该借款组的退出指令可以出售这笔贷款的抵押品。如果不是你发起的，请在此之前在应用中取消。锁定金库也会取消它。`,
    alertChange: (w, c, what, by, when, lockHint) => `链 ${c} 上钱包 ${w} 的受保护金库有一项变更正在等待：${what}。${by ? `发起者为 ${by}。` : '此变更的记录未写明发起者，因此本提醒无法告知是谁发起的。'}最早于 ${when} UTC 生效。${lockHint ? '如果不是你发起的，请在此之前在应用中取消，或发送 LOCK：锁定会终止它。' : '如果不是你发起的，请在此之前在应用中取消，或在应用中锁定金库：锁定会终止它。'}`,
    change: changeIn(
      {
      signerAdd: ({ s, v, what, d }) => `添加 ${s} 为签名者`,
      signerRemove: ({ s, v, what, d }) => `移除签名者 ${s}`,
      allowlistAdd: ({ s, v, what, d }) => `将 ${s} 加入已批准的付款目的地`,
      delayLower: ({ s, v, what, d }) => `将保护延迟降低到 ${d}`,
      protectionOff: ({ s, v, what, d }) => `关闭受保护模式`,
      unlock: ({ s, v, what, d }) => `解锁金库`,
      cosignOff: ({ s, v, what, d }) => `关闭付款的联署要求`,
      recoveryAddress: ({ s, v, what, d }) => `将 ${s} 设为恢复地址`,
      claimSetting: ({ s, v, what, d }) => `允许恢复地址在等待 ${d} 后认领该账户`,
      recoveryClaim: ({ s, v, what, d }) => `恢复地址 ${s} 对该账户的认领`,
      positionMove: ({ s, v, what, d }) => `将该账户的头寸转移到 ${s}`,
      readyTopUp: ({ s, v, what, d }) => `将 ${what} 从受保护余额转入 Ready`,
      readyIdle: ({ s, v, what, d }) => v === 0 ? `关闭 Ready 余额的到期` : `将 Ready 余额的闲置期延长到 ${d}`,
      exitLoosen: ({ s, v, what, d }) => `放宽借款组 #${v} 的退出指令`,
      },
      UNIT_WORDS.zh,
    ),
    late: (when) => `迟到的提醒：此事发生于 ${when} UTC，直到现在才读取到。`,
    pushTitle: 'Vaipakam 受保护金库',
  },
  ko: {
    lockDone: (w, c) => `잠금 완료: 체인 ${c}의 지갑 ${w} 볼트가 이제 잠겼습니다. 대기 중인 모든 지급과 포지션 이전이 취소되었으며 새로 대기열에 넣을 수 없습니다. 차입 그룹 합류를 기다리던 대출도 모두 취소되었고, 아직 대기 중인 종료 지시 변경도 모두 취소되었습니다. 여전히 필요하다면 잠금 해제 후 다시 설정하세요. 잠금 해제에는 정해진 대기 시간 전체가 걸리며 앱에서 요청합니다.`,
    lockAlready: (w, c) => `체인 ${c}의 지갑 ${w}은(는) 이미 잠겨 있었습니다. 변경된 것은 없습니다.`,
    lockAgain: (w, c) => `체인 ${c}의 지갑 ${w}은(는) 이미 잠겨 있었습니다. 잠금을 다시 설정했으므로 대기 중인 잠금 해제나 보호를 완화하는 다른 변경은 모두 취소되었습니다.`,
    lockNoVault: (w, c) => `체인 ${c}의 지갑 ${w}에는 볼트가 없어 잠글 것이 없습니다.`,
    lockNotAllowed: (w, c) => `체인 ${c}의 지갑 ${w}이(가) 잠기지 않았습니다. 키퍼에게 볼트 잠금을 허용하지 않았습니다. 앱에서 잠금 권한을 부여하거나 지금 앱에서 볼트를 잠그세요.`,
    lockRefused: (w, c, r) => `체인 ${c}의 지갑 ${w}이(가) 잠기지 않았습니다. 프로토콜이 호출을 거부했습니다(${r}). 앱에서 볼트를 잠그세요.`,
    lockExpired: (w, c) => `체인 ${c}의 지갑 ${w}에 대한 LOCK이 한 시간 안에 처리되지 않아 폐기되었고, 아무것도 잠기지 않았습니다. 여전히 볼트를 잠그려면 LOCK을 다시 보내세요.`,
    alertLockedByOwner: (w, c) => `체인 ${c}의 지갑 ${w} 볼트가 소유자에 의해 잠겼습니다(앱에서, 또는 LOCK에 따라 키퍼가 실행). 대기 중인 모든 지급과 포지션 이전이 취소되었습니다. 차입 그룹 합류를 기다리던 대출도 모두 취소되었고, 아직 대기 중인 종료 지시 변경도 모두 취소되었습니다. 여전히 필요하다면 잠금 해제 후 다시 설정하세요.`,
    alertLockedBy: (w, c, by) => `체인 ${c}의 지갑 ${w} 볼트가 잠금 권한이 있는 지갑 ${by}(서명자 중 한 명, 또는 교체 후의 기본 지갑)에 의해 잠겼습니다. 대기 중인 모든 지급과 포지션 이전이 취소되었습니다. 차입 그룹 합류를 기다리던 대출도 모두 취소되었고, 아직 대기 중인 종료 지시 변경도 모두 취소되었습니다. 여전히 필요하다면 잠금 해제 후 다시 설정하세요. 예상하지 못했다면 앱에서 서명자와 기본 지갑을 확인하세요.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `체인 ${c}의 지갑 ${w} 볼트에서 지급이 대기열에 들어갔습니다: ${what}을(를) ${to}에게, ${when} UTC 이후 지급. 요청 코드 ${code}(앱에도 이 지급에 같은 코드가 표시됩니다). ${lockHint ? '요청하지 않았다면 앱에서 취소하거나 LOCK을 보내세요.' : '요청하지 않았다면 앱에서 취소하거나 볼트를 잠그세요.'}`,
    payoutPriceHeld: '현재 이 자산에는 확인된 가격이 없어, 가격이 다시 확인될 때까지 이 시각이 지나도 기다립니다. 가격 출처가 종료된 것으로 기록되어 있으면 지연 시간이 지난 뒤 전액이 지급됩니다.',
    alertPayoutShort: (w, c, least, arrives, to) => `체인 ${c}의 지갑 ${w} 볼트에서 지급을 보낼 수 없습니다: ${to}에 최소 ${least}이(가) 도착해야 하지만, 토큰이 보낸 것보다 적게 전달하므로 ${arrives}만 도착합니다. 볼트에서 나간 것은 없습니다. 이 지급은 앱에서 취소할 때까지 대기열에 남습니다. 취소한 뒤 더 적은 금액을 받아들이고 다시 요청할 수 있습니다.`,
    alertReplacement: (w, c, n, by) => `${by}이(가) 체인 ${c}의 기본 지갑 ${w}을(를) ${n}(으)로 교체할 것을 제안했습니다. 요청하지 않았다면 앱에서 취소하세요. 서명자 중 한 명이 볼트를 잠그고 있는 동안에는 서명자만 취소할 수 있으므로, 서명자에게 요청하세요.`,
    alertGather: (w, c, l, b, by, when) => `${by}이(가) 체인 ${c}의 지갑 ${w}에서 대출 #${l}을(를) 차입 그룹 #${b}에 합류하도록 대기열에 넣었습니다. 가장 빠른 합류 시점은 ${when} UTC이며, 그 이후에는 해당 차입 그룹의 종료 지시가 이 대출의 담보를 매도할 수 있습니다. 요청하지 않았다면 그 전에 앱에서 취소하세요. 볼트를 잠그면 이것도 취소됩니다.`,
    alertChange: (w, c, what, by, when, lockHint) => `체인 ${c}의 지갑 ${w} 보호 볼트에 대기 중인 변경이 있습니다: ${what}.${by ? ` 요청자는 ${by}입니다.` : ' 이 변경의 기록에 요청자가 나와 있지 않아 이 알림은 누가 요청했는지 알려 줄 수 없습니다.'} 가장 빠른 적용 시점은 ${when} UTC입니다. ${lockHint ? '요청하지 않았다면 그 전에 앱에서 취소하거나 LOCK을 보내세요. 잠그면 이 변경은 종료됩니다.' : '요청하지 않았다면 그 전에 앱에서 취소하거나 앱에서 볼트를 잠그세요. 잠그면 이 변경은 종료됩니다.'}`,
    change: changeIn(
      {
      signerAdd: ({ s, v, what, d }) => `${s}을(를) 서명자로 추가`,
      signerRemove: ({ s, v, what, d }) => `서명자 ${s} 제거`,
      allowlistAdd: ({ s, v, what, d }) => `${s}을(를) 승인된 지급 대상에 추가`,
      delayLower: ({ s, v, what, d }) => `보호 지연을 ${d}(으)로 단축`,
      protectionOff: ({ s, v, what, d }) => `보호 모드 끄기`,
      unlock: ({ s, v, what, d }) => `볼트 잠금 해제`,
      cosignOff: ({ s, v, what, d }) => `지급의 공동 서명 요구 끄기`,
      recoveryAddress: ({ s, v, what, d }) => `${s}을(를) 복구 주소로 설정`,
      claimSetting: ({ s, v, what, d }) => `복구 주소가 ${d} 대기 후 계정을 청구하도록 허용`,
      recoveryClaim: ({ s, v, what, d }) => `복구 주소 ${s}의 계정 청구`,
      positionMove: ({ s, v, what, d }) => `계정의 포지션을 ${s}(으)로 이동`,
      readyTopUp: ({ s, v, what, d }) => `${what}을(를) 보호 잔액에서 Ready로 이동`,
      readyIdle: ({ s, v, what, d }) => v === 0 ? `Ready 잔액의 만료 끄기` : `Ready 잔액의 유휴 기간을 ${d}(으)로 연장`,
      exitLoosen: ({ s, v, what, d }) => `차입 그룹 #${v}의 종료 지시 완화`,
      },
      UNIT_WORDS.ko,
    ),
    late: (when) => `늦은 알림: 이 일은 ${when} UTC에 일어났으며 이제야 읽을 수 있었습니다.`,
    pushTitle: 'Vaipakam 보호 볼트',
  },
  hi: {
    lockDone: (w, c) => `लॉक हो गया: चेन ${c} पर वॉलेट ${w} का वॉल्ट अब लॉक है। कतार में लगे सभी भुगतान और पोज़िशन ट्रांसफ़र रद्द कर दिए गए, और कुछ भी नया कतार में नहीं लगाया जा सकता। इसके किसी उधार समूह में शामिल होने की प्रतीक्षा कर रहे सभी ऋण भी रद्द कर दिए गए, और अब भी प्रतीक्षा में हर निकास निर्देश बदलाव भी। अगर आप अब भी इन्हें चाहते हैं, तो अनलॉक के बाद इन्हें फिर से सेट करें। अनलॉक करने में पूरा प्रतीक्षा समय लगता है और इसका अनुरोध ऐप से किया जाता है।`,
    lockAlready: (w, c) => `चेन ${c} पर वॉलेट ${w} पहले से लॉक था। कुछ नहीं बदला।`,
    lockAgain: (w, c) => `चेन ${c} पर वॉलेट ${w} पहले से लॉक था। लॉक फिर से लगाया गया, जिससे कोई भी लंबित अनलॉक या सुरक्षा ढीली करने वाला अन्य बदलाव रद्द हो जाता है।`,
    lockNoVault: (w, c) => `चेन ${c} पर वॉलेट ${w} का कोई वॉल्ट नहीं है, इसलिए लॉक करने के लिए कुछ नहीं है।`,
    lockNotAllowed: (w, c) => `चेन ${c} पर वॉलेट ${w} लॉक नहीं हुआ: आपने keeper को अपना वॉल्ट लॉक करने की अनुमति नहीं दी है। ऐप में लॉक की अनुमति दें, या अभी ऐप से वॉल्ट लॉक करें।`,
    lockRefused: (w, c, r) => `चेन ${c} पर वॉलेट ${w} लॉक नहीं हुआ: प्रोटोकॉल ने कॉल अस्वीकार कर दी (${r})। ऐप से वॉल्ट लॉक करें।`,
    lockExpired: (w, c) => `चेन ${c} पर वॉलेट ${w} के लिए आपके LOCK पर एक घंटे के भीतर कार्रवाई नहीं हुई, इसलिए उसे छोड़ दिया गया और कुछ भी लॉक नहीं हुआ। अगर आप अब भी वॉल्ट लॉक करना चाहते हैं तो फिर से LOCK भेजें।`,
    alertLockedByOwner: (w, c) => `चेन ${c} पर वॉलेट ${w} का वॉल्ट उसके मालिक ने लॉक किया (ऐप से, या आपके LOCK पर keeper ने)। कतार में लगे सभी भुगतान और पोज़िशन ट्रांसफ़र रद्द कर दिए गए। इसके किसी उधार समूह में शामिल होने की प्रतीक्षा कर रहे सभी ऋण भी रद्द कर दिए गए, और अब भी प्रतीक्षा में हर निकास निर्देश बदलाव भी। अगर आप अब भी इन्हें चाहते हैं, तो अनलॉक के बाद इन्हें फिर से सेट करें।`,
    alertLockedBy: (w, c, by) => `चेन ${c} पर वॉलेट ${w} का वॉल्ट ${by} ने लॉक किया, जो इसे लॉक करने की अनुमति वाला वॉलेट है (इसका कोई हस्ताक्षरकर्ता, या बदलाव के बाद इसका प्राथमिक वॉलेट)। कतार में लगे सभी भुगतान और पोज़िशन ट्रांसफ़र रद्द कर दिए गए। इसके किसी उधार समूह में शामिल होने की प्रतीक्षा कर रहे सभी ऋण भी रद्द कर दिए गए, और अब भी प्रतीक्षा में हर निकास निर्देश बदलाव भी। अगर आप अब भी इन्हें चाहते हैं, तो अनलॉक के बाद इन्हें फिर से सेट करें। अगर आपको इसकी उम्मीद नहीं थी, तो ऐप में इसके हस्ताक्षरकर्ता और प्राथमिक वॉलेट जाँचें।`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `चेन ${c} पर वॉलेट ${w} के वॉल्ट से एक भुगतान कतार में लगा: ${what}, ${to} को, ${when} UTC से पहले जारी नहीं होगा। अनुरोध कोड ${code}; ऐप इस भुगतान के लिए यही कोड दिखाता है। ${lockHint ? 'अगर आपने यह नहीं माँगा, तो ऐप में इसे रद्द करें या LOCK भेजें।' : 'अगर आपने यह नहीं माँगा, तो ऐप में इसे रद्द करें या वॉल्ट लॉक करें।'}`,
    payoutPriceHeld: 'इस एसेट के लिए अभी कोई पुष्ट कीमत नहीं है, इसलिए कीमत की फिर से पुष्टि होने तक यह उस समय के बाद भी रुका रहता है। अगर इसका कीमत स्रोत समाप्त दर्ज है, तो देरी पूरी होने पर यह पूरा जारी होता है।',
    alertPayoutShort: (w, c, least, arrives, to) => `चेन ${c} पर वॉलेट ${w} के वॉल्ट से एक भुगतान भेजा नहीं जा सकता: ${to} तक कम से कम ${least} पहुँचना चाहिए, पर केवल ${arrives} पहुँचेगा, क्योंकि यह टोकन भेजी गई मात्रा से कम पहुँचाता है। वॉल्ट से कुछ नहीं निकला। भुगतान तब तक कतार में रहेगा जब तक आप इसे ऐप में रद्द नहीं करते। उसके बाद आप कम राशि स्वीकार करके फिर से माँग सकते हैं।`,
    alertReplacement: (w, c, n, by) => `${by} ने चेन ${c} पर प्राथमिक वॉलेट ${w} को ${n} से बदलने का प्रस्ताव रखा है। अगर आपने यह नहीं माँगा, तो ऐप में इसे रद्द करें। जब तक आपके किसी हस्ताक्षरकर्ता ने वॉल्ट पर लॉक लगा रखा है, केवल हस्ताक्षरकर्ता ही इसे रद्द कर सकता है, इसलिए उनमें से किसी से कहें।`,
    alertGather: (w, c, l, b, by, when) => `${by} ने चेन ${c} पर वॉलेट ${w} के ऋण #${l} को उधार समूह #${b} में शामिल करने के लिए कतार में रखा है। यह ${when} UTC से पहले शामिल नहीं हो सकता, और उसके बाद उस उधार समूह का निकास निर्देश इस ऋण की संपार्श्विक बेच सकता है। अगर आपने यह नहीं माँगा, तो उससे पहले ऐप में इसे रद्द करें। वॉल्ट लॉक करने से भी यह रद्द हो जाता है।`,
    alertChange: (w, c, what, by, when, lockHint) => `चेन ${c} पर वॉलेट ${w} के सुरक्षित वॉल्ट में एक बदलाव प्रतीक्षा में है: ${what}।${by ? ` इसे ${by} ने माँगा।` : ' यह अलर्ट नहीं बता सकता कि इसे किसने माँगा: इस बदलाव के रिकॉर्ड में उनका नाम नहीं है।'} यह ${when} UTC से पहले लागू नहीं होगा। ${lockHint ? 'अगर आपने यह नहीं माँगा, तो उससे पहले ऐप में इसे रद्द करें या LOCK भेजें: लॉक इसे समाप्त कर देता है।' : 'अगर आपने यह नहीं माँगा, तो उससे पहले ऐप में इसे रद्द करें या ऐप में वॉल्ट लॉक करें: लॉक इसे समाप्त कर देता है।'}`,
    change: changeIn(
      {
      signerAdd: ({ s, v, what, d }) => `${s} को हस्ताक्षरकर्ता के रूप में जोड़ना`,
      signerRemove: ({ s, v, what, d }) => `हस्ताक्षरकर्ता ${s} को हटाना`,
      allowlistAdd: ({ s, v, what, d }) => `${s} को स्वीकृत भुगतान गंतव्यों में जोड़ना`,
      delayLower: ({ s, v, what, d }) => `सुरक्षा विलंब को घटाकर ${d} करना`,
      protectionOff: ({ s, v, what, d }) => `सुरक्षित मोड बंद करना`,
      unlock: ({ s, v, what, d }) => `वॉल्ट को अनलॉक करना`,
      cosignOff: ({ s, v, what, d }) => `भुगतानों पर सह-हस्ताक्षर की आवश्यकता बंद करना`,
      recoveryAddress: ({ s, v, what, d }) => `${s} को रिकवरी पता बनाना`,
      claimSetting: ({ s, v, what, d }) => `रिकवरी पते को ${d} की प्रतीक्षा के बाद खाते पर दावा करने देना`,
      recoveryClaim: ({ s, v, what, d }) => `रिकवरी पते ${s} द्वारा खाते पर दावा`,
      positionMove: ({ s, v, what, d }) => `खाते की पोज़िशन ${s} पर ले जाना`,
      readyTopUp: ({ s, v, what, d }) => `${what} को सुरक्षित शेष से Ready में ले जाना`,
      readyIdle: ({ s, v, what, d }) => v === 0 ? `Ready शेष की समाप्ति बंद करना` : `Ready शेष की निष्क्रिय अवधि बढ़ाकर ${d} करना`,
      exitLoosen: ({ s, v, what, d }) => `उधार समूह #${v} के निकास निर्देश को ढीला करना`,
      },
      UNIT_WORDS.hi,
    ),
    late: (when) => `देर से आया अलर्ट: यह ${when} UTC पर हुआ और अभी जाकर पढ़ा जा सका।`,
    pushTitle: 'Vaipakam सुरक्षित वॉल्ट',
  },
  ta: {
    lockDone: (w, c) => `பூட்டப்பட்டது: சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இன் பெட்டகம் இப்போது பூட்டப்பட்டுள்ளது. வரிசையில் இருந்த அனைத்து பணம் செலுத்துதல்களும் நிலை மாற்றங்களும் ரத்து செய்யப்பட்டன, புதிதாக எதையும் வரிசையில் சேர்க்க முடியாது. அதன் கடன் குழுக்களில் சேரக் காத்திருந்த அனைத்துக் கடன்களும் ரத்து செய்யப்பட்டன, இன்னும் காத்திருக்கும் ஒவ்வொரு வெளியேறும் அறிவுறுத்தல் மாற்றமும் ரத்து செய்யப்பட்டது. இன்னும் தேவைப்பட்டால், திறந்த பிறகு அவற்றை மீண்டும் அமையுங்கள். திறக்க முழு காத்திருப்பு நேரமும் ஆகும், அதை செயலியில் கோர வேண்டும்.`,
    lockAlready: (w, c) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} ஏற்கனவே பூட்டப்பட்டிருந்தது. எதுவும் மாறவில்லை.`,
    lockAgain: (w, c) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} ஏற்கனவே பூட்டப்பட்டிருந்தது. பூட்டு மீண்டும் அமைக்கப்பட்டது; இதனால் நிலுவையில் உள்ள திறப்பு அல்லது பாதுகாப்பைத் தளர்த்தும் வேறு எந்த மாற்றமும் ரத்தாகிறது.`,
    lockNoVault: (w, c) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} க்குப் பெட்டகம் இல்லை, எனவே பூட்ட எதுவும் இல்லை.`,
    lockNotAllowed: (w, c) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} பூட்டப்படவில்லை: உங்கள் பெட்டகத்தைப் பூட்ட keeper க்கு நீங்கள் அனுமதி தரவில்லை. செயலியில் பூட்டு அனுமதியை வழங்குங்கள், அல்லது இப்போதே செயலியில் பெட்டகத்தைப் பூட்டுங்கள்.`,
    lockRefused: (w, c, r) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} பூட்டப்படவில்லை: நெறிமுறை அழைப்பை மறுத்தது (${r}). செயலியில் பெட்டகத்தைப் பூட்டுங்கள்.`,
    lockExpired: (w, c) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} க்கான உங்கள் LOCK ஒரு மணி நேரத்துக்குள் செயல்படுத்தப்படவில்லை, எனவே அது கைவிடப்பட்டது, எதுவும் பூட்டப்படவில்லை. இன்னும் பெட்டகத்தைப் பூட்ட வேண்டுமானால் மீண்டும் LOCK அனுப்புங்கள்.`,
    alertLockedByOwner: (w, c) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இன் பெட்டகம் அதன் உரிமையாளரால் பூட்டப்பட்டது (செயலியில், அல்லது உங்கள் LOCK இன் பேரில் keeper ஆல்). வரிசையில் இருந்த அனைத்து பணம் செலுத்துதல்களும் நிலை மாற்றங்களும் ரத்து செய்யப்பட்டன. அதன் கடன் குழுக்களில் சேரக் காத்திருந்த அனைத்துக் கடன்களும் ரத்து செய்யப்பட்டன, இன்னும் காத்திருக்கும் ஒவ்வொரு வெளியேறும் அறிவுறுத்தல் மாற்றமும் ரத்து செய்யப்பட்டது. இன்னும் தேவைப்பட்டால், திறந்த பிறகு அவற்றை மீண்டும் அமையுங்கள்.`,
    alertLockedBy: (w, c, by) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இன் பெட்டகம், அதைப் பூட்ட அனுமதி உள்ள வாலெட்டான ${by} ஆல் பூட்டப்பட்டது (அதன் கையொப்பமிடுபவர்களில் ஒருவர், அல்லது மாற்றத்துக்குப் பின் அதன் முதன்மை வாலெட்). வரிசையில் இருந்த அனைத்துக் கொடுப்பனவுகளும் நிலை மாற்றங்களும் ரத்து செய்யப்பட்டன. அதன் கடன் குழுக்களில் சேரக் காத்திருந்த அனைத்துக் கடன்களும் ரத்து செய்யப்பட்டன, இன்னும் காத்திருக்கும் ஒவ்வொரு வெளியேறும் அறிவுறுத்தல் மாற்றமும் ரத்து செய்யப்பட்டது. இன்னும் தேவைப்பட்டால், திறந்த பிறகு அவற்றை மீண்டும் அமையுங்கள். இதை நீங்கள் எதிர்பார்க்கவில்லை என்றால், செயலியில் அதன் கையொப்பமிடுபவர்களையும் முதன்மை வாலெட்டையும் சரிபாருங்கள்.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இன் பெட்டகத்திலிருந்து ஒரு பணம் செலுத்துதல் வரிசையில் சேர்க்கப்பட்டது: ${what}, ${to} க்கு, ${when} UTC க்கு முன் விடுவிக்கப்படாது. கோரிக்கைக் குறியீடு ${code}; இந்தப் பணம் செலுத்துதலுக்குச் செயலியும் அதே குறியீட்டைக் காட்டும். ${lockHint ? 'நீங்கள் இதைக் கோரவில்லை என்றால், செயலியில் ரத்து செய்யுங்கள் அல்லது LOCK அனுப்புங்கள்.' : 'நீங்கள் இதைக் கோரவில்லை என்றால், செயலியில் ரத்து செய்யுங்கள் அல்லது பெட்டகத்தைப் பூட்டுங்கள்.'}`,
    payoutPriceHeld: 'இந்தச் சொத்துக்கு இப்போது உறுதிசெய்யப்பட்ட விலை இல்லை, எனவே விலை மீண்டும் உறுதிசெய்யப்படும் வரை அந்த நேரத்திற்குப் பிறகும் இது காத்திருக்கும். அதன் விலை மூலம் முடிவடைந்ததாகப் பதிவாகியிருந்தால், தாமத நேரம் முடிந்ததும் முழுவதும் வெளியேறும்.',
    alertPayoutShort: (w, c, least, arrives, to) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இன் பெட்டகத்திலிருந்து ஒரு பணம் செலுத்துதலை அனுப்ப முடியவில்லை: ${to} க்கு குறைந்தது ${least} சேர வேண்டும், ஆனால் அனுப்பியதை விடக் குறைவாகவே டோக்கன் சேர்ப்பதால் ${arrives} மட்டுமே சேரும். பெட்டகத்திலிருந்து எதுவும் வெளியேறவில்லை. நீங்கள் செயலியில் ரத்து செய்யும் வரை இது வரிசையில் இருக்கும். பிறகு குறைந்த தொகையை ஏற்று மீண்டும் கோரலாம்.`,
    alertReplacement: (w, c, n, by) => `சங்கிலி ${c} இல் உள்ள முதன்மை வாலெட் ${w} ஐ ${n} ஆல் மாற்ற ${by} முன்மொழிந்துள்ளார். நீங்கள் இதைக் கோரவில்லை என்றால், செயலியில் ரத்து செய்யுங்கள். உங்கள் கையொப்பமிடுபவர்களில் ஒருவர் வால்ட்டில் பூட்டு வைத்திருக்கும் வரை, கையொப்பமிடுபவர் மட்டுமே இதை ரத்து செய்ய முடியும், எனவே அவர்களில் ஒருவரிடம் கேளுங்கள்.`,
    alertGather: (w, c, l, b, by, when) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இன் கடன் #${l} ஐ கடன் குழு #${b} இல் சேர்க்க ${by} வரிசையில் வைத்துள்ளார். இது ${when} UTC க்கு முன் சேர முடியாது, அதன் பிறகு அந்தக் கடன் குழுவின் வெளியேறும் அறிவுறுத்தல் இந்தக் கடனின் பிணையத்தை விற்கலாம். நீங்கள் இதைக் கோரவில்லை என்றால், அதற்கு முன் செயலியில் ரத்து செய்யுங்கள். வால்ட்டைப் பூட்டினாலும் இது ரத்தாகும்.`,
    alertChange: (w, c, what, by, when, lockHint) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இன் பாதுகாக்கப்பட்ட பெட்டகத்தில் ஒரு மாற்றம் காத்திருக்கிறது: ${what}.${by ? ` இதைக் கோரியவர் ${by}.` : ' இதை யார் கோரினார் என்று இந்த எச்சரிக்கையால் சொல்ல முடியாது: இந்த மாற்றத்தின் பதிவில் அவர் பெயர் இல்லை.'} இது ${when} UTC க்கு முன் நடைமுறைக்கு வராது. ${lockHint ? 'நீங்கள் இதைக் கோரவில்லை என்றால், அதற்கு முன் செயலியில் ரத்து செய்யுங்கள் அல்லது LOCK அனுப்புங்கள்: பூட்டு இதை முடித்துவிடும்.' : 'நீங்கள் இதைக் கோரவில்லை என்றால், அதற்கு முன் செயலியில் ரத்து செய்யுங்கள் அல்லது செயலியில் பெட்டகத்தைப் பூட்டுங்கள்: பூட்டு இதை முடித்துவிடும்.'}`,
    change: changeIn(
      {
      signerAdd: ({ s, v, what, d }) => `${s} ஐ கையொப்பமிடுபவராகச் சேர்த்தல்`,
      signerRemove: ({ s, v, what, d }) => `கையொப்பமிடுபவர் ${s} ஐ நீக்குதல்`,
      allowlistAdd: ({ s, v, what, d }) => `${s} ஐ அங்கீகரிக்கப்பட்ட பணம் செலுத்தும் இலக்குகளில் சேர்த்தல்`,
      delayLower: ({ s, v, what, d }) => `பாதுகாப்புத் தாமதத்தை ${d} ஆகக் குறைத்தல்`,
      protectionOff: ({ s, v, what, d }) => `பாதுகாக்கப்பட்ட பயன்முறையை அணைத்தல்`,
      unlock: ({ s, v, what, d }) => `பெட்டகத்தைத் திறத்தல்`,
      cosignOff: ({ s, v, what, d }) => `பணம் செலுத்துதலுக்கான இணைக் கையொப்பத் தேவையை அணைத்தல்`,
      recoveryAddress: ({ s, v, what, d }) => `${s} ஐ மீட்பு முகவரியாக அமைத்தல்`,
      claimSetting: ({ s, v, what, d }) => `${d} காத்திருப்புக்குப் பின் மீட்பு முகவரி கணக்கைக் கோர அனுமதித்தல்`,
      recoveryClaim: ({ s, v, what, d }) => `மீட்பு முகவரி ${s} கணக்கைக் கோருதல்`,
      positionMove: ({ s, v, what, d }) => `கணக்கின் நிலைகளை ${s} க்கு நகர்த்துதல்`,
      readyTopUp: ({ s, v, what, d }) => `${what} ஐ பாதுகாக்கப்பட்ட இருப்பிலிருந்து Ready க்கு நகர்த்துதல்`,
      readyIdle: ({ s, v, what, d }) => v === 0 ? `Ready இருப்பின் காலாவதியை அணைத்தல்` : `Ready இருப்பின் செயலற்ற காலத்தை ${d} ஆக நீட்டித்தல்`,
      exitLoosen: ({ s, v, what, d }) => `கடன் குழு #${v} இன் வெளியேறும் அறிவுறுத்தலைத் தளர்த்துதல்`,
      },
      UNIT_WORDS.ta,
    ),
    late: (when) => `தாமதமான எச்சரிக்கை: இது ${when} UTC இல் நிகழ்ந்தது, இப்போதுதான் படிக்க முடிந்தது.`,
    pushTitle: 'Vaipakam பாதுகாக்கப்பட்ட பெட்டகம்',
  },
  ar: {
    lockDone: (w, c) => `تم القفل: خزنة المحفظة ${w} على السلسلة ${c} مقفلة الآن. أُلغيت كل المدفوعات وعمليات نقل المراكز في قائمة الانتظار، ولا يمكن إضافة شيء جديد إليها. وأُلغيت أيضًا كل القروض المنتظرة للانضمام إلى إحدى مجموعات الاقتراض، وكل تغيير في تعليمات الخروج لا يزال في الانتظار. إن كنت لا تزال تريدها، فأعد ضبطها بعد فتح القفل. يستغرق فتح القفل مدة الانتظار كاملة ويُطلب من التطبيق.`,
    lockAlready: (w, c) => `المحفظة ${w} على السلسلة ${c} كانت مقفلة بالفعل. لم يتغير شيء.`,
    lockAgain: (w, c) => `المحفظة ${w} على السلسلة ${c} كانت مقفلة بالفعل. أُعيد تعيين القفل، وهذا يلغي أي فتح معلّق أو أي تغيير آخر يخفف الحماية.`,
    lockNoVault: (w, c) => `المحفظة ${w} على السلسلة ${c} ليس لها خزنة، لذا لا يوجد ما يُقفل.`,
    lockNotAllowed: (w, c) => `لم تُقفل المحفظة ${w} على السلسلة ${c}: لم تسمح للـ keeper بقفل خزنتك. امنح إذن القفل في التطبيق، أو أقفل الخزنة من التطبيق الآن.`,
    lockRefused: (w, c, r) => `لم تُقفل المحفظة ${w} على السلسلة ${c}: رفض البروتوكول الاستدعاء (${r}). أقفل الخزنة من التطبيق.`,
    lockExpired: (w, c) => `لم يُنفّذ طلب LOCK للمحفظة ${w} على السلسلة ${c} خلال ساعة، لذا أُسقط ولم يُقفل أي شيء. أرسل LOCK مرة أخرى إن كنت لا تزال تريد قفل الخزنة.`,
    alertLockedByOwner: (w, c) => `أقفل مالكُ المحفظة ${w} على السلسلة ${c} خزنتها (من التطبيق، أو عبر الـ keeper بناءً على طلب LOCK). أُلغيت كل المدفوعات وعمليات نقل المراكز في قائمة الانتظار. وأُلغيت أيضًا كل القروض المنتظرة للانضمام إلى إحدى مجموعات الاقتراض، وكل تغيير في تعليمات الخروج لا يزال في الانتظار. إن كنت لا تزال تريدها، فأعد ضبطها بعد فتح القفل.`,
    alertLockedBy: (w, c, by) => `أُقفلت خزنة المحفظة ${w} على السلسلة ${c} بواسطة ${by}، وهي محفظة مخوّلة بإقفالها (أحد موقّعيها، أو محفظتها الرئيسية بعد استبدال). أُلغيت كل المدفوعات وعمليات نقل المراكز في قائمة الانتظار. وأُلغيت أيضًا كل القروض المنتظرة للانضمام إلى إحدى مجموعات الاقتراض، وكل تغيير في تعليمات الخروج لا يزال في الانتظار. إن كنت لا تزال تريدها، فأعد ضبطها بعد فتح القفل. إن لم تكن تتوقع ذلك، فراجع موقّعيها ومحفظتها الرئيسية في التطبيق.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `أُضيفت دفعة من خزنة المحفظة ${w} على السلسلة ${c} إلى قائمة الانتظار: ${what} إلى ${to}، لا تُصرف قبل ${when} UTC. رمز الطلب ${code}؛ يعرض التطبيق الرمز نفسه لهذه الدفعة. ${lockHint ? 'إن لم تطلبها، فألغها في التطبيق أو أرسل LOCK.' : 'إن لم تطلبها، فألغها أو اقفل الخزنة في التطبيق.'}`,
    payoutPriceHeld: 'لا يوجد حاليًا سعر مؤكد لهذا الأصل، لذا تنتظر الدفعة بعد ذلك الوقت حتى يمكن تأكيد السعر من جديد. وإذا كان انتهاء مصدر سعره مسجلاً، فإنها تخرج كاملة بعد انقضاء مدة الانتظار.',
    alertPayoutShort: (w, c, least, arrives, to) => `تعذّر إرسال دفعة من خزنة المحفظة ${w} على السلسلة ${c}: يجب أن يصل إلى ${to} ما لا يقل عن ${least}، ولن يصل سوى ${arrives}، لأن الرمز يسلّم أقل مما يُرسل. لم يخرج شيء من الخزنة. تبقى الدفعة في قائمة الانتظار حتى تلغيها في التطبيق. بعد ذلك يمكنك طلبها من جديد وقبول المبلغ الأقل.`,
    alertReplacement: (w, c, n, by) => `اقترح ${by} استبدال المحفظة الرئيسية ${w} على السلسلة ${c} بالمحفظة ${n}. إن لم تطلب ذلك، فألغه في التطبيق. ما دام أحد الموقّعين لديك يُبقي الخزنة مقفلة، فلا يستطيع إلغاءه إلا موقّع، فاطلب ذلك من أحدهم.`,
    alertGather: (w, c, l, b, by, when) => `وضع ${by} القرض رقم ${l} في الانتظار للانضمام إلى مجموعة الاقتراض رقم ${b} للمحفظة ${w} على السلسلة ${c}. لا يمكنه الانضمام قبل ${when} UTC، ومن ذلك الحين يمكن لتعليمات الخروج لتلك المجموعة بيع ضمان هذا القرض. إن لم تطلب ذلك، فألغه في التطبيق قبل ذلك الوقت. وقفل الخزنة يلغيه أيضًا.`,
    alertChange: (w, c, what, by, when, lockHint) => `يوجد تغيير قيد الانتظار في الخزنة المحمية للمحفظة ${w} على السلسلة ${c}: ${what}.${by ? ` طلبه ${by}.` : ' لا يستطيع هذا التنبيه أن يذكر من طلبه: سجل هذا التغيير لا يذكره.'} لا يُطبَّق قبل ${when} UTC. ${lockHint ? 'إن لم تطلبه، فألغه في التطبيق قبل ذلك الوقت أو أرسل LOCK: القفل ينهيه.' : 'إن لم تطلبه، فألغه في التطبيق قبل ذلك الوقت أو اقفل الخزنة في التطبيق: القفل ينهيه.'}`,
    change: changeIn(
      {
      signerAdd: ({ s, v, what, d }) => `إضافة ${s} موقّعًا`,
      signerRemove: ({ s, v, what, d }) => `إزالة الموقّع ${s}`,
      allowlistAdd: ({ s, v, what, d }) => `إضافة ${s} إلى وجهات الدفع المعتمدة`,
      delayLower: ({ s, v, what, d }) => `خفض مهلة الحماية إلى ${d}`,
      protectionOff: ({ s, v, what, d }) => `إيقاف الوضع المحمي`,
      unlock: ({ s, v, what, d }) => `فتح قفل الخزنة`,
      cosignOff: ({ s, v, what, d }) => `إيقاف اشتراط التوقيع المشترك على المدفوعات`,
      recoveryAddress: ({ s, v, what, d }) => `تعيين ${s} عنوانًا للاسترداد`,
      claimSetting: ({ s, v, what, d }) => `السماح لعنوان الاسترداد بالمطالبة بالحساب بعد انتظار ${d}`,
      recoveryClaim: ({ s, v, what, d }) => `مطالبة بالحساب من عنوان الاسترداد ${s}`,
      positionMove: ({ s, v, what, d }) => `نقل مراكز الحساب إلى ${s}`,
      readyTopUp: ({ s, v, what, d }) => `نقل ${what} من الرصيد المحمي إلى Ready`,
      readyIdle: ({ s, v, what, d }) => v === 0 ? `إيقاف انتهاء صلاحية رصيد Ready` : `تمديد فترة خمول رصيد Ready إلى ${d}`,
      exitLoosen: ({ s, v, what, d }) => `تخفيف تعليمات الخروج لمجموعة الاقتراض رقم ${v}`,
      },
      UNIT_WORDS.ar,
    ),
    late: (when) => `تنبيه متأخر: حدث هذا في ${when} UTC ولم تتسنَّ قراءته إلا الآن.`,
    pushTitle: 'خزنة Vaipakam المحمية',
  },
};

/** The copy for `locale`, English when it is not one this catalogue has. */
export function protectedCopy(locale: string | null | undefined): Copy {
  return COPY[resolve(locale)];
}

/** A wallet as the messages show it. */
export const shortAddress = (a: string): string => `${a.slice(0, 8)}…${a.slice(-6)}`;
