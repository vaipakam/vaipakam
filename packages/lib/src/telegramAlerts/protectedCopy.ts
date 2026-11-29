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
  lockNotProtected: (w: string, c: number) => string;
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
  /** A proposed replacement of the primary wallet. The contract refuses the
   *  owner's cancel while a signer holds a lock (`OwnerCannotCancelWhileSignerLock`),
   *  so the advice to cancel says so instead of offering an action that
   *  would fail (Codex #3092). */
  alertReplacement: (w: string, c: number, nominee: string, by: string) => string;
  /** A loan queued to join a borrowing; `when` is UTC, "YYYY-MM-DD HH:MM". */
  alertGather: (w: string, c: number, loanId: number, borrowingId: number, by: string, when: string) => string;
  pushTitle: string;
};

const COPY: Record<Locale, Copy> = {
  en: {
    lockDone: (w, c) => `Locked: the protected vault of wallet ${w} on chain ${c} is now locked. Every queued payout and position transfer was cancelled, and nothing new can be queued. Every loan waiting to join one of the account's borrowings was cancelled too, and so was every exit-instruction change still waiting. Set any of them again after unlocking if you still want it. Unlocking takes your full delay and is requested from the app.`,
    lockAlready: (w, c) => `Wallet ${w} on chain ${c} was already locked. Nothing changed.`,
    lockAgain: (w, c) => `Wallet ${w} on chain ${c} was already locked. The lock was set again, which cancels any pending unlock or other loosening change.`,
    lockNotProtected: (w, c) => `Wallet ${w} on chain ${c} does not have protected mode on, so there is no vault lock to set. Nothing was locked.`,
    lockNotAllowed: (w, c) => `Wallet ${w} on chain ${c} was not locked: you have not allowed the keeper to lock your vault. Grant the lock permission in the app, or lock the vault from the app now.`,
    lockRefused: (w, c, r) => `Wallet ${w} on chain ${c} was not locked: the protocol refused the call (${r}). Lock the vault from the app.`,
    lockExpired: (w, c) => `Your LOCK for wallet ${w} on chain ${c} was not acted on within an hour, so it was dropped and nothing was locked. Send LOCK again if you still want the vault locked.`,
    alertLockedByOwner: (w, c) => `The protected vault of wallet ${w} on chain ${c} was locked by its owner (from the app, or by the keeper on your LOCK). Every queued payout and position transfer was cancelled. Every loan waiting to join one of the account's borrowings was cancelled too, and so was every exit-instruction change still waiting. Set any of them again after unlocking if you still want it.`,
    alertLockedBy: (w, c, by) => `The protected vault of wallet ${w} on chain ${c} was locked by ${by}, a wallet allowed to lock it (one of its signers, or its primary wallet after a replacement). Every queued payout and position transfer was cancelled. Every loan waiting to join one of the account's borrowings was cancelled too, and so was every exit-instruction change still waiting. Set any of them again after unlocking if you still want it. If you did not expect this, check its signers and primary wallet in the app.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `A payout from the protected vault of wallet ${w} on chain ${c} was queued: ${what} to ${to}, released no earlier than ${when} UTC. Request code ${code}; the app shows the same code for this payout. ${lockHint ? 'If you did not ask for it, cancel it in the app or send LOCK.' : 'If you did not ask for it, cancel it or lock the vault in the app.'}`,
    alertReplacement: (w, c, n, by) => `A replacement of the primary wallet ${w} on chain ${c} was proposed by ${by}, naming ${n} as the new primary. If you did not ask for it, cancel it in the app. While one of your signers holds a lock on the vault, only a signer can cancel it, so ask one of them to.`,
    alertGather: (w, c, l, b, by, when) => `${by} queued loan #${l} to join borrowing #${b} of the wallet ${w} on chain ${c}. It can join no earlier than ${when} UTC, and from then that borrowing's exit instruction can sell this loan's collateral. If you did not ask for it, cancel it in the app before then. Locking the vault also cancels it.`,
    pushTitle: 'Vaipakam protected vault',
  },
  es: {
    lockDone: (w, c) => `Bloqueada: la bóveda protegida de la billetera ${w} en la cadena ${c} ya está bloqueada. Se cancelaron todos los pagos y transferencias de posiciones en cola, y no se puede poner nada nuevo en cola. También se cancelaron todos los préstamos en espera de unirse a uno de sus préstamos agrupados, y todos los cambios de instrucción de salida aún en espera. Si aún los quieres, vuelve a configurarlos después de desbloquear. Desbloquearla tarda todo tu plazo y se solicita desde la app.`,
    lockAlready: (w, c) => `La billetera ${w} en la cadena ${c} ya estaba bloqueada. No cambió nada.`,
    lockAgain: (w, c) => `La billetera ${w} en la cadena ${c} ya estaba bloqueada. El bloqueo se aplicó de nuevo, lo que cancela cualquier desbloqueo pendiente u otro cambio que relaje la protección.`,
    lockNotProtected: (w, c) => `La billetera ${w} en la cadena ${c} no tiene el modo protegido activado, así que no hay bloqueo de bóveda que aplicar. No se bloqueó nada.`,
    lockNotAllowed: (w, c) => `La billetera ${w} en la cadena ${c} no se bloqueó: no has permitido al keeper bloquear tu bóveda. Concede el permiso de bloqueo en la app o bloquea la bóveda desde la app ahora.`,
    lockRefused: (w, c, r) => `La billetera ${w} en la cadena ${c} no se bloqueó: el protocolo rechazó la llamada (${r}). Bloquea la bóveda desde la app.`,
    lockExpired: (w, c) => `Tu LOCK para la billetera ${w} en la cadena ${c} no se atendió en una hora, así que se descartó y no se bloqueó nada. Envía LOCK de nuevo si aún quieres bloquear la bóveda.`,
    alertLockedByOwner: (w, c) => `La bóveda protegida de la billetera ${w} en la cadena ${c} fue bloqueada por su propietario (desde la app, o por el keeper tras tu LOCK). Se cancelaron todos los pagos y transferencias de posiciones en cola. También se cancelaron todos los préstamos en espera de unirse a uno de sus préstamos agrupados, y todos los cambios de instrucción de salida aún en espera. Si aún los quieres, vuelve a configurarlos después de desbloquear.`,
    alertLockedBy: (w, c, by) => `La bóveda protegida de la billetera ${w} en la cadena ${c} fue bloqueada por ${by}, una billetera autorizada para bloquearla (uno de sus firmantes, o su billetera principal tras un reemplazo). Se cancelaron todos los pagos y transferencias de posiciones en cola. También se cancelaron todos los préstamos en espera de unirse a uno de sus préstamos agrupados, y todos los cambios de instrucción de salida aún en espera. Si aún los quieres, vuelve a configurarlos después de desbloquear. Si no lo esperabas, revisa sus firmantes y su billetera principal en la app.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `Se puso en cola un pago desde la bóveda protegida de la billetera ${w} en la cadena ${c}: ${what} a ${to}, liberado no antes de ${when} UTC. Código de solicitud ${code}; la app muestra el mismo código para este pago. ${lockHint ? 'Si no lo pediste, cancélalo en la app o envía LOCK.' : 'Si no lo pediste, cancélalo o bloquea la bóveda en la app.'}`,
    alertReplacement: (w, c, n, by) => `${by} propuso reemplazar la billetera principal ${w} en la cadena ${c}, nombrando a ${n} como nueva principal. Si no lo pediste, cancélalo en la app. Mientras uno de tus firmantes mantenga un bloqueo sobre la bóveda, solo un firmante puede cancelarlo, así que pídeselo a uno de ellos.`,
    alertGather: (w, c, l, b, by, when) => `${by} puso en cola el préstamo #${l} para unirse al préstamo agrupado #${b} de la billetera ${w} en la cadena ${c}. Puede unirse no antes de ${when} UTC y, desde entonces, la instrucción de salida de ese préstamo agrupado puede vender la garantía de este préstamo. Si no lo pediste, cancélalo en la app antes de esa hora. Bloquear la bóveda también lo cancela.`,
    pushTitle: 'Bóveda protegida de Vaipakam',
  },
  fr: {
    lockDone: (w, c) => `Verrouillé : le coffre protégé du portefeuille ${w} sur la chaîne ${c} est maintenant verrouillé. Tous les paiements et transferts de position en file d'attente ont été annulés, et rien de nouveau ne peut être mis en file. Tous les prêts en attente de rejoindre l'un de ses emprunts groupés ont aussi été annulés, ainsi que tout changement d'instruction de sortie encore en attente. Si vous les voulez toujours, refaites-les après le déverrouillage. Le déverrouillage prend tout votre délai et se demande depuis l'application.`,
    lockAlready: (w, c) => `Le portefeuille ${w} sur la chaîne ${c} était déjà verrouillé. Rien n'a changé.`,
    lockAgain: (w, c) => `Le portefeuille ${w} sur la chaîne ${c} était déjà verrouillé. Le verrou a été posé à nouveau, ce qui annule tout déverrouillage en attente ou autre changement qui assouplit la protection.`,
    lockNotProtected: (w, c) => `Le portefeuille ${w} sur la chaîne ${c} n'a pas le mode protégé activé, il n'y a donc pas de verrou de coffre à poser. Rien n'a été verrouillé.`,
    lockNotAllowed: (w, c) => `Le portefeuille ${w} sur la chaîne ${c} n'a pas été verrouillé : vous n'avez pas autorisé le keeper à verrouiller votre coffre. Accordez la permission de verrouillage dans l'application, ou verrouillez le coffre depuis l'application maintenant.`,
    lockRefused: (w, c, r) => `Le portefeuille ${w} sur la chaîne ${c} n'a pas été verrouillé : le protocole a refusé l'appel (${r}). Verrouillez le coffre depuis l'application.`,
    lockExpired: (w, c) => `Votre LOCK pour le portefeuille ${w} sur la chaîne ${c} n'a pas été traité dans l'heure, il a donc été abandonné et rien n'a été verrouillé. Renvoyez LOCK si vous voulez toujours verrouiller le coffre.`,
    alertLockedByOwner: (w, c) => `Le coffre protégé du portefeuille ${w} sur la chaîne ${c} a été verrouillé par son propriétaire (depuis l'application, ou par le keeper sur votre LOCK). Tous les paiements et transferts de position en file d'attente ont été annulés. Tous les prêts en attente de rejoindre l'un de ses emprunts groupés ont aussi été annulés, ainsi que tout changement d'instruction de sortie encore en attente. Si vous les voulez toujours, refaites-les après le déverrouillage.`,
    alertLockedBy: (w, c, by) => `Le coffre protégé du portefeuille ${w} sur la chaîne ${c} a été verrouillé par ${by}, un portefeuille autorisé à le verrouiller (l'un de ses signataires, ou son portefeuille principal après un remplacement). Tous les paiements et transferts de position en file d'attente ont été annulés. Tous les prêts en attente de rejoindre l'un de ses emprunts groupés ont aussi été annulés, ainsi que tout changement d'instruction de sortie encore en attente. Si vous les voulez toujours, refaites-les après le déverrouillage. Si vous ne vous y attendiez pas, vérifiez ses signataires et son portefeuille principal dans l'application.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `Un paiement depuis le coffre protégé du portefeuille ${w} sur la chaîne ${c} a été mis en file : ${what} vers ${to}, libéré au plus tôt le ${when} UTC. Code de demande ${code} ; l'application affiche le même code pour ce paiement. ${lockHint ? 'Si vous ne l\'avez pas demandé, annulez-le dans l\'application ou envoyez LOCK.' : 'Si vous ne l\'avez pas demandé, annulez-le ou verrouillez le coffre dans l\'application.'}`,
    alertReplacement: (w, c, n, by) => `${by} a proposé de remplacer le portefeuille principal ${w} sur la chaîne ${c}, en désignant ${n} comme nouveau principal. Si vous ne l'avez pas demandé, annulez-le dans l'application. Tant qu'un de vos signataires maintient un verrouillage sur le coffre, seul un signataire peut l'annuler : demandez-le à l'un d'eux.`,
    alertGather: (w, c, l, b, by, when) => `${by} a mis en file le prêt n°${l} pour rejoindre l'emprunt groupé n°${b} du portefeuille ${w} sur la chaîne ${c}. Il peut le rejoindre au plus tôt le ${when} UTC, et dès lors l'instruction de sortie de cet emprunt groupé peut vendre la garantie de ce prêt. Si vous ne l'avez pas demandé, annulez-le dans l'application avant cette heure. Verrouiller le coffre l'annule aussi.`,
    pushTitle: 'Coffre protégé Vaipakam',
  },
  de: {
    lockDone: (w, c) => `Gesperrt: Der geschützte Tresor von Wallet ${w} auf Chain ${c} ist jetzt gesperrt. Alle wartenden Auszahlungen und Positionsübertragungen wurden storniert, und es kann nichts Neues eingereiht werden. Auch alle Kredite, die auf den Beitritt zu einer ihrer Kreditgruppen warteten, wurden storniert, ebenso jede noch wartende Änderung einer Ausstiegsanweisung. Wenn Sie sie weiterhin möchten, richten Sie sie nach dem Entsperren erneut ein. Das Entsperren dauert Ihre volle Wartezeit und wird in der App beantragt.`,
    lockAlready: (w, c) => `Wallet ${w} auf Chain ${c} war bereits gesperrt. Es hat sich nichts geändert.`,
    lockAgain: (w, c) => `Wallet ${w} auf Chain ${c} war bereits gesperrt. Die Sperre wurde erneut gesetzt; damit sind eine anstehende Entsperrung und jede andere anstehende Lockerung aufgehoben.`,
    lockNotProtected: (w, c) => `Bei Wallet ${w} auf Chain ${c} ist der geschützte Modus nicht aktiv, daher gibt es keine Tresorsperre zu setzen. Es wurde nichts gesperrt.`,
    lockNotAllowed: (w, c) => `Wallet ${w} auf Chain ${c} wurde nicht gesperrt: Sie haben dem Keeper das Sperren Ihres Tresors nicht erlaubt. Erteilen Sie die Sperrberechtigung in der App oder sperren Sie den Tresor jetzt in der App.`,
    lockRefused: (w, c, r) => `Wallet ${w} auf Chain ${c} wurde nicht gesperrt: Das Protokoll hat den Aufruf abgelehnt (${r}). Sperren Sie den Tresor in der App.`,
    lockExpired: (w, c) => `Ihr LOCK für Wallet ${w} auf Chain ${c} wurde nicht innerhalb einer Stunde bearbeitet, daher wurde er verworfen und nichts gesperrt. Senden Sie LOCK erneut, wenn Sie den Tresor weiterhin sperren möchten.`,
    alertLockedByOwner: (w, c) => `Der geschützte Tresor von Wallet ${w} auf Chain ${c} wurde von seinem Eigentümer gesperrt (in der App oder durch den Keeper auf Ihr LOCK). Alle wartenden Auszahlungen und Positionsübertragungen wurden storniert. Auch alle Kredite, die auf den Beitritt zu einer ihrer Kreditgruppen warteten, wurden storniert, ebenso jede noch wartende Änderung einer Ausstiegsanweisung. Wenn Sie sie weiterhin möchten, richten Sie sie nach dem Entsperren erneut ein.`,
    alertLockedBy: (w, c, by) => `Der geschützte Tresor von Wallet ${w} auf Chain ${c} wurde von ${by} gesperrt, einer Wallet, die ihn sperren darf (einer seiner Unterzeichner oder nach einer Ersetzung seine primäre Wallet). Alle wartenden Auszahlungen und Positionsübertragungen wurden storniert. Auch alle Kredite, die auf den Beitritt zu einer ihrer Kreditgruppen warteten, wurden storniert, ebenso jede noch wartende Änderung einer Ausstiegsanweisung. Wenn Sie sie weiterhin möchten, richten Sie sie nach dem Entsperren erneut ein. Falls Sie das nicht erwartet haben, prüfen Sie seine Unterzeichner und seine primäre Wallet in der App.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `Eine Auszahlung aus dem geschützten Tresor von Wallet ${w} auf Chain ${c} wurde eingereiht: ${what} an ${to}, frühestens freigegeben am ${when} UTC. Anfragecode ${code}; die App zeigt für diese Auszahlung denselben Code. ${lockHint ? 'Falls Sie sie nicht angefordert haben, stornieren Sie sie in der App oder senden Sie LOCK.' : 'Falls Sie sie nicht angefordert haben, stornieren Sie sie oder sperren Sie den Tresor in der App.'}`,
    alertReplacement: (w, c, n, by) => `${by} hat vorgeschlagen, die primäre Wallet ${w} auf Chain ${c} zu ersetzen, mit ${n} als neuer primärer Wallet. Falls Sie das nicht angefordert haben, stornieren Sie es in der App. Solange einer Ihrer Unterzeichner den Tresor gesperrt hält, kann nur ein Unterzeichner es stornieren; bitten Sie einen von ihnen darum.`,
    alertGather: (w, c, l, b, by, when) => `${by} hat Kredit #${l} eingereiht, um der Kreditgruppe #${b} der Wallet ${w} auf Chain ${c} beizutreten. Er kann frühestens am ${when} UTC beitreten, und ab dann kann die Ausstiegsanweisung dieser Kreditgruppe die Sicherheit dieses Kredits verkaufen. Falls Sie das nicht angefordert haben, stornieren Sie es vorher in der App. Eine Sperre des Tresors storniert es ebenfalls.`,
    pushTitle: 'Geschützter Vaipakam-Tresor',
  },
  ja: {
    lockDone: (w, c) => `ロックしました：チェーン ${c} のウォレット ${w} の保護ボールトはロックされました。キュー中の支払いとポジション移転はすべて取り消され、新たにキューに入れることはできません。借入グループへの参加を待っていたローンもすべて取り消され、待機中の退出指示の変更もすべて取り消されました。必要であれば、ロック解除後にもう一度設定してください。ロック解除には設定した待機時間がすべてかかり、アプリから申請します。`,
    lockAlready: (w, c) => `チェーン ${c} のウォレット ${w} はすでにロックされていました。変更はありません。`,
    lockAgain: (w, c) => `チェーン ${c} のウォレット ${w} はすでにロックされていました。ロックを再設定したため、保留中のロック解除や保護を緩めるその他の変更はすべて取り消されました。`,
    lockNotProtected: (w, c) => `チェーン ${c} のウォレット ${w} は保護モードが有効ではないため、設定するボールトロックがありません。何もロックされていません。`,
    lockNotAllowed: (w, c) => `チェーン ${c} のウォレット ${w} はロックされませんでした。キーパーにボールトのロックを許可していません。アプリでロック権限を付与するか、今すぐアプリからボールトをロックしてください。`,
    lockRefused: (w, c, r) => `チェーン ${c} のウォレット ${w} はロックされませんでした。プロトコルが呼び出しを拒否しました（${r}）。アプリからボールトをロックしてください。`,
    lockExpired: (w, c) => `チェーン ${c} のウォレット ${w} への LOCK は1時間以内に処理されなかったため破棄され、何もロックされていません。まだロックしたい場合は、もう一度 LOCK を送ってください。`,
    alertLockedByOwner: (w, c) => `チェーン ${c} のウォレット ${w} の保護ボールトが所有者によってロックされました（アプリから、またはあなたの LOCK によりキーパーが実行）。キュー中の支払いとポジション移転はすべて取り消されました。借入グループへの参加を待っていたローンもすべて取り消され、待機中の退出指示の変更もすべて取り消されました。必要であれば、ロック解除後にもう一度設定してください。`,
    alertLockedBy: (w, c, by) => `チェーン ${c} のウォレット ${w} の保護ボールトが、ロック権限を持つウォレット ${by}（署名者の一人、または置き換え後のプライマリウォレット）によってロックされました。キュー中の支払いとポジション移転はすべて取り消されました。借入グループへの参加を待っていたローンもすべて取り消され、待機中の退出指示の変更もすべて取り消されました。必要であれば、ロック解除後にもう一度設定してください。心当たりがない場合は、アプリで署名者とプライマリウォレットを確認してください。`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `チェーン ${c} のウォレット ${w} の保護ボールトから支払いがキューに入りました：${what} を ${to} へ、${when} UTC 以降に解放。リクエストコード ${code}（アプリにもこの支払いの同じコードが表示されます）。${lockHint ? '心当たりがない場合は、アプリで取り消すか LOCK を送ってください。' : '心当たりがない場合は、アプリで取り消すかボールトをロックしてください。'}`,
    alertReplacement: (w, c, n, by) => `${by} が、チェーン ${c} のプライマリウォレット ${w} を ${n} に置き換えることを提案しました。心当たりがない場合は、アプリで取り消してください。 署名者のいずれかがボールトをロックしている間は、署名者しか取り消せないため、署名者に依頼してください。`,
    alertGather: (w, c, l, b, by, when) => `${by} が、チェーン ${c} のウォレット ${w} のローン #${l} を借入グループ #${b} に加える予約をしました。加わるのは早くても ${when} UTC で、それ以降はその借入グループの退出指示がこのローンの担保を売却できます。心当たりがない場合は、それまでにアプリで取り消してください。ボールトをロックしてもこれは取り消されます。`,
    pushTitle: 'Vaipakam 保護ボールト',
  },
  zh: {
    lockDone: (w, c) => `已锁定：链 ${c} 上钱包 ${w} 的受保护金库现已锁定。所有排队中的付款和头寸转移均已取消，且无法再排入新的。等待加入其借款组的贷款也已全部取消，所有仍在等待的退出指令变更也已取消。如仍需要，请在解锁后重新设置。解锁需要等待你设置的完整延迟，并须在应用中申请。`,
    lockAlready: (w, c) => `链 ${c} 上的钱包 ${w} 早已锁定。没有任何变化。`,
    lockAgain: (w, c) => `链 ${c} 上的钱包 ${w} 早已锁定。已再次设置锁定，这会取消任何待生效的解锁或其他放宽保护的更改。`,
    lockNotProtected: (w, c) => `链 ${c} 上的钱包 ${w} 未开启保护模式，因此没有可设置的金库锁。未锁定任何内容。`,
    lockNotAllowed: (w, c) => `链 ${c} 上的钱包 ${w} 未被锁定：你尚未允许 keeper 锁定你的金库。请在应用中授予锁定权限，或立即在应用中锁定金库。`,
    lockRefused: (w, c, r) => `链 ${c} 上的钱包 ${w} 未被锁定：协议拒绝了该调用（${r}）。请在应用中锁定金库。`,
    lockExpired: (w, c) => `你对链 ${c} 上钱包 ${w} 的 LOCK 请求在一小时内未被处理，因此已被丢弃，未锁定任何内容。如仍需锁定金库，请再次发送 LOCK。`,
    alertLockedByOwner: (w, c) => `链 ${c} 上钱包 ${w} 的受保护金库已被其所有者锁定（通过应用，或由 keeper 根据你的 LOCK 执行）。所有排队中的付款和头寸转移均已取消。等待加入其借款组的贷款也已全部取消，所有仍在等待的退出指令变更也已取消。如仍需要，请在解锁后重新设置。`,
    alertLockedBy: (w, c, by) => `链 ${c} 上钱包 ${w} 的受保护金库已被 ${by} 锁定，该钱包有权锁定它（其签名人之一，或替换后的主钱包）。所有排队中的付款和头寸转移均已取消。等待加入其借款组的贷款也已全部取消，所有仍在等待的退出指令变更也已取消。如仍需要，请在解锁后重新设置。如非预期，请在应用中检查其签名人和主钱包。`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `链 ${c} 上钱包 ${w} 的受保护金库有一笔付款已排队：${what} 付给 ${to}，最早于 ${when} UTC 放行。请求码 ${code}；应用中这笔付款显示相同的码。${lockHint ? '如果不是你发起的，请在应用中取消或发送 LOCK。' : '如果不是你发起的，请在应用中取消或锁定金库。'}`,
    alertReplacement: (w, c, n, by) => `${by} 提议替换链 ${c} 上的主钱包 ${w}，新的主钱包为 ${n}。如果不是你发起的，请在应用中取消。 当你的某位签名人对金库设有锁定时，只有签名人可以取消，请让其中一位签名人取消。`,
    alertGather: (w, c, l, b, by, when) => `${by} 已将链 ${c} 上钱包 ${w} 的贷款 #${l} 排队加入借款组 #${b}。最早于 ${when} UTC 加入，此后该借款组的退出指令可以出售这笔贷款的抵押品。如果不是你发起的，请在此之前在应用中取消。锁定金库也会取消它。`,
    pushTitle: 'Vaipakam 受保护金库',
  },
  ko: {
    lockDone: (w, c) => `잠금 완료: 체인 ${c}의 지갑 ${w} 보호 볼트가 이제 잠겼습니다. 대기 중인 모든 지급과 포지션 이전이 취소되었으며 새로 대기열에 넣을 수 없습니다. 차입 그룹 합류를 기다리던 대출도 모두 취소되었고, 아직 대기 중인 종료 지시 변경도 모두 취소되었습니다. 여전히 필요하다면 잠금 해제 후 다시 설정하세요. 잠금 해제에는 설정한 지연 시간 전체가 걸리며 앱에서 요청합니다.`,
    lockAlready: (w, c) => `체인 ${c}의 지갑 ${w}은(는) 이미 잠겨 있었습니다. 변경된 것은 없습니다.`,
    lockAgain: (w, c) => `체인 ${c}의 지갑 ${w}은(는) 이미 잠겨 있었습니다. 잠금을 다시 설정했으므로 대기 중인 잠금 해제나 보호를 완화하는 다른 변경은 모두 취소되었습니다.`,
    lockNotProtected: (w, c) => `체인 ${c}의 지갑 ${w}은(는) 보호 모드가 켜져 있지 않아 설정할 볼트 잠금이 없습니다. 아무것도 잠기지 않았습니다.`,
    lockNotAllowed: (w, c) => `체인 ${c}의 지갑 ${w}이(가) 잠기지 않았습니다. 키퍼에게 볼트 잠금을 허용하지 않았습니다. 앱에서 잠금 권한을 부여하거나 지금 앱에서 볼트를 잠그세요.`,
    lockRefused: (w, c, r) => `체인 ${c}의 지갑 ${w}이(가) 잠기지 않았습니다. 프로토콜이 호출을 거부했습니다(${r}). 앱에서 볼트를 잠그세요.`,
    lockExpired: (w, c) => `체인 ${c}의 지갑 ${w}에 대한 LOCK이 한 시간 안에 처리되지 않아 폐기되었고, 아무것도 잠기지 않았습니다. 여전히 볼트를 잠그려면 LOCK을 다시 보내세요.`,
    alertLockedByOwner: (w, c) => `체인 ${c}의 지갑 ${w} 보호 볼트가 소유자에 의해 잠겼습니다(앱에서, 또는 LOCK에 따라 키퍼가 실행). 대기 중인 모든 지급과 포지션 이전이 취소되었습니다. 차입 그룹 합류를 기다리던 대출도 모두 취소되었고, 아직 대기 중인 종료 지시 변경도 모두 취소되었습니다. 여전히 필요하다면 잠금 해제 후 다시 설정하세요.`,
    alertLockedBy: (w, c, by) => `체인 ${c}의 지갑 ${w} 보호 볼트가 잠금 권한이 있는 지갑 ${by}(서명자 중 한 명, 또는 교체 후의 기본 지갑)에 의해 잠겼습니다. 대기 중인 모든 지급과 포지션 이전이 취소되었습니다. 차입 그룹 합류를 기다리던 대출도 모두 취소되었고, 아직 대기 중인 종료 지시 변경도 모두 취소되었습니다. 여전히 필요하다면 잠금 해제 후 다시 설정하세요. 예상하지 못했다면 앱에서 서명자와 기본 지갑을 확인하세요.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `체인 ${c}의 지갑 ${w} 보호 볼트에서 지급이 대기열에 들어갔습니다: ${what}을(를) ${to}에게, ${when} UTC 이후 지급. 요청 코드 ${code}(앱에도 이 지급에 같은 코드가 표시됩니다). ${lockHint ? '요청하지 않았다면 앱에서 취소하거나 LOCK을 보내세요.' : '요청하지 않았다면 앱에서 취소하거나 볼트를 잠그세요.'}`,
    alertReplacement: (w, c, n, by) => `${by}이(가) 체인 ${c}의 기본 지갑 ${w}을(를) ${n}(으)로 교체할 것을 제안했습니다. 요청하지 않았다면 앱에서 취소하세요. 서명자 중 한 명이 볼트를 잠그고 있는 동안에는 서명자만 취소할 수 있으므로, 서명자에게 요청하세요.`,
    alertGather: (w, c, l, b, by, when) => `${by}이(가) 체인 ${c}의 지갑 ${w}에서 대출 #${l}을(를) 차입 그룹 #${b}에 합류하도록 대기열에 넣었습니다. 가장 빠른 합류 시점은 ${when} UTC이며, 그 이후에는 해당 차입 그룹의 종료 지시가 이 대출의 담보를 매도할 수 있습니다. 요청하지 않았다면 그 전에 앱에서 취소하세요. 볼트를 잠그면 이것도 취소됩니다.`,
    pushTitle: 'Vaipakam 보호 볼트',
  },
  hi: {
    lockDone: (w, c) => `लॉक हो गया: चेन ${c} पर वॉलेट ${w} का सुरक्षित वॉल्ट अब लॉक है। कतार में लगे सभी भुगतान और पोज़िशन ट्रांसफ़र रद्द कर दिए गए, और कुछ भी नया कतार में नहीं लगाया जा सकता। इसके किसी उधार समूह में शामिल होने की प्रतीक्षा कर रहे सभी ऋण भी रद्द कर दिए गए, और अब भी प्रतीक्षा में हर निकास निर्देश बदलाव भी। अगर आप अब भी इन्हें चाहते हैं, तो अनलॉक के बाद इन्हें फिर से सेट करें। अनलॉक करने में आपकी पूरी देरी लगती है और इसका अनुरोध ऐप से किया जाता है।`,
    lockAlready: (w, c) => `चेन ${c} पर वॉलेट ${w} पहले से लॉक था। कुछ नहीं बदला।`,
    lockAgain: (w, c) => `चेन ${c} पर वॉलेट ${w} पहले से लॉक था। लॉक फिर से लगाया गया, जिससे कोई भी लंबित अनलॉक या सुरक्षा ढीली करने वाला अन्य बदलाव रद्द हो जाता है।`,
    lockNotProtected: (w, c) => `चेन ${c} पर वॉलेट ${w} में सुरक्षित मोड चालू नहीं है, इसलिए लगाने के लिए कोई वॉल्ट लॉक नहीं है। कुछ भी लॉक नहीं हुआ।`,
    lockNotAllowed: (w, c) => `चेन ${c} पर वॉलेट ${w} लॉक नहीं हुआ: आपने keeper को अपना वॉल्ट लॉक करने की अनुमति नहीं दी है। ऐप में लॉक की अनुमति दें, या अभी ऐप से वॉल्ट लॉक करें।`,
    lockRefused: (w, c, r) => `चेन ${c} पर वॉलेट ${w} लॉक नहीं हुआ: प्रोटोकॉल ने कॉल अस्वीकार कर दी (${r})। ऐप से वॉल्ट लॉक करें।`,
    lockExpired: (w, c) => `चेन ${c} पर वॉलेट ${w} के लिए आपके LOCK पर एक घंटे के भीतर कार्रवाई नहीं हुई, इसलिए उसे छोड़ दिया गया और कुछ भी लॉक नहीं हुआ। अगर आप अब भी वॉल्ट लॉक करना चाहते हैं तो फिर से LOCK भेजें।`,
    alertLockedByOwner: (w, c) => `चेन ${c} पर वॉलेट ${w} का सुरक्षित वॉल्ट उसके मालिक ने लॉक किया (ऐप से, या आपके LOCK पर keeper ने)। कतार में लगे सभी भुगतान और पोज़िशन ट्रांसफ़र रद्द कर दिए गए। इसके किसी उधार समूह में शामिल होने की प्रतीक्षा कर रहे सभी ऋण भी रद्द कर दिए गए, और अब भी प्रतीक्षा में हर निकास निर्देश बदलाव भी। अगर आप अब भी इन्हें चाहते हैं, तो अनलॉक के बाद इन्हें फिर से सेट करें।`,
    alertLockedBy: (w, c, by) => `चेन ${c} पर वॉलेट ${w} का सुरक्षित वॉल्ट ${by} ने लॉक किया, जो इसे लॉक करने की अनुमति वाला वॉलेट है (इसका कोई हस्ताक्षरकर्ता, या बदलाव के बाद इसका प्राथमिक वॉलेट)। कतार में लगे सभी भुगतान और पोज़िशन ट्रांसफ़र रद्द कर दिए गए। इसके किसी उधार समूह में शामिल होने की प्रतीक्षा कर रहे सभी ऋण भी रद्द कर दिए गए, और अब भी प्रतीक्षा में हर निकास निर्देश बदलाव भी। अगर आप अब भी इन्हें चाहते हैं, तो अनलॉक के बाद इन्हें फिर से सेट करें। अगर आपको इसकी उम्मीद नहीं थी, तो ऐप में इसके हस्ताक्षरकर्ता और प्राथमिक वॉलेट जाँचें।`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `चेन ${c} पर वॉलेट ${w} के सुरक्षित वॉल्ट से एक भुगतान कतार में लगा: ${what}, ${to} को, ${when} UTC से पहले जारी नहीं होगा। अनुरोध कोड ${code}; ऐप इस भुगतान के लिए यही कोड दिखाता है। ${lockHint ? 'अगर आपने यह नहीं माँगा, तो ऐप में इसे रद्द करें या LOCK भेजें।' : 'अगर आपने यह नहीं माँगा, तो ऐप में इसे रद्द करें या वॉल्ट लॉक करें।'}`,
    alertReplacement: (w, c, n, by) => `${by} ने चेन ${c} पर प्राथमिक वॉलेट ${w} को ${n} से बदलने का प्रस्ताव रखा है। अगर आपने यह नहीं माँगा, तो ऐप में इसे रद्द करें। जब तक आपके किसी हस्ताक्षरकर्ता ने वॉल्ट पर लॉक लगा रखा है, केवल हस्ताक्षरकर्ता ही इसे रद्द कर सकता है, इसलिए उनमें से किसी से कहें।`,
    alertGather: (w, c, l, b, by, when) => `${by} ने चेन ${c} पर वॉलेट ${w} के ऋण #${l} को उधार समूह #${b} में शामिल करने के लिए कतार में रखा है। यह ${when} UTC से पहले शामिल नहीं हो सकता, और उसके बाद उस उधार समूह का निकास निर्देश इस ऋण की संपार्श्विक बेच सकता है। अगर आपने यह नहीं माँगा, तो उससे पहले ऐप में इसे रद्द करें। वॉल्ट लॉक करने से भी यह रद्द हो जाता है।`,
    pushTitle: 'Vaipakam सुरक्षित वॉल्ट',
  },
  ta: {
    lockDone: (w, c) => `பூட்டப்பட்டது: சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இன் பாதுகாக்கப்பட்ட பெட்டகம் இப்போது பூட்டப்பட்டுள்ளது. வரிசையில் இருந்த அனைத்து பணம் செலுத்துதல்களும் நிலை மாற்றங்களும் ரத்து செய்யப்பட்டன, புதிதாக எதையும் வரிசையில் சேர்க்க முடியாது. அதன் கடன் குழுக்களில் சேரக் காத்திருந்த அனைத்துக் கடன்களும் ரத்து செய்யப்பட்டன, இன்னும் காத்திருக்கும் ஒவ்வொரு வெளியேறும் அறிவுறுத்தல் மாற்றமும் ரத்து செய்யப்பட்டது. இன்னும் தேவைப்பட்டால், திறந்த பிறகு அவற்றை மீண்டும் அமையுங்கள். திறக்க உங்கள் முழு தாமதமும் ஆகும், அதை செயலியில் கோர வேண்டும்.`,
    lockAlready: (w, c) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} ஏற்கனவே பூட்டப்பட்டிருந்தது. எதுவும் மாறவில்லை.`,
    lockAgain: (w, c) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} ஏற்கனவே பூட்டப்பட்டிருந்தது. பூட்டு மீண்டும் அமைக்கப்பட்டது; இதனால் நிலுவையில் உள்ள திறப்பு அல்லது பாதுகாப்பைத் தளர்த்தும் வேறு எந்த மாற்றமும் ரத்தாகிறது.`,
    lockNotProtected: (w, c) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இல் பாதுகாப்பு முறை இயக்கத்தில் இல்லை, எனவே அமைக்க பெட்டகப் பூட்டு இல்லை. எதுவும் பூட்டப்படவில்லை.`,
    lockNotAllowed: (w, c) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} பூட்டப்படவில்லை: உங்கள் பெட்டகத்தைப் பூட்ட keeper க்கு நீங்கள் அனுமதி தரவில்லை. செயலியில் பூட்டு அனுமதியை வழங்குங்கள், அல்லது இப்போதே செயலியில் பெட்டகத்தைப் பூட்டுங்கள்.`,
    lockRefused: (w, c, r) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} பூட்டப்படவில்லை: நெறிமுறை அழைப்பை மறுத்தது (${r}). செயலியில் பெட்டகத்தைப் பூட்டுங்கள்.`,
    lockExpired: (w, c) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} க்கான உங்கள் LOCK ஒரு மணி நேரத்துக்குள் செயல்படுத்தப்படவில்லை, எனவே அது கைவிடப்பட்டது, எதுவும் பூட்டப்படவில்லை. இன்னும் பெட்டகத்தைப் பூட்ட வேண்டுமானால் மீண்டும் LOCK அனுப்புங்கள்.`,
    alertLockedByOwner: (w, c) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இன் பாதுகாக்கப்பட்ட பெட்டகம் அதன் உரிமையாளரால் பூட்டப்பட்டது (செயலியில், அல்லது உங்கள் LOCK இன் பேரில் keeper ஆல்). வரிசையில் இருந்த அனைத்து பணம் செலுத்துதல்களும் நிலை மாற்றங்களும் ரத்து செய்யப்பட்டன. அதன் கடன் குழுக்களில் சேரக் காத்திருந்த அனைத்துக் கடன்களும் ரத்து செய்யப்பட்டன, இன்னும் காத்திருக்கும் ஒவ்வொரு வெளியேறும் அறிவுறுத்தல் மாற்றமும் ரத்து செய்யப்பட்டது. இன்னும் தேவைப்பட்டால், திறந்த பிறகு அவற்றை மீண்டும் அமையுங்கள்.`,
    alertLockedBy: (w, c, by) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இன் பாதுகாக்கப்பட்ட பெட்டகம், அதைப் பூட்ட அனுமதி உள்ள வாலெட்டான ${by} ஆல் பூட்டப்பட்டது (அதன் கையொப்பமிடுபவர்களில் ஒருவர், அல்லது மாற்றத்துக்குப் பின் அதன் முதன்மை வாலெட்). வரிசையில் இருந்த அனைத்துக் கொடுப்பனவுகளும் நிலை மாற்றங்களும் ரத்து செய்யப்பட்டன. அதன் கடன் குழுக்களில் சேரக் காத்திருந்த அனைத்துக் கடன்களும் ரத்து செய்யப்பட்டன, இன்னும் காத்திருக்கும் ஒவ்வொரு வெளியேறும் அறிவுறுத்தல் மாற்றமும் ரத்து செய்யப்பட்டது. இன்னும் தேவைப்பட்டால், திறந்த பிறகு அவற்றை மீண்டும் அமையுங்கள். இதை நீங்கள் எதிர்பார்க்கவில்லை என்றால், செயலியில் அதன் கையொப்பமிடுபவர்களையும் முதன்மை வாலெட்டையும் சரிபாருங்கள்.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இன் பாதுகாக்கப்பட்ட பெட்டகத்திலிருந்து ஒரு பணம் செலுத்துதல் வரிசையில் சேர்க்கப்பட்டது: ${what}, ${to} க்கு, ${when} UTC க்கு முன் விடுவிக்கப்படாது. கோரிக்கைக் குறியீடு ${code}; இந்தப் பணம் செலுத்துதலுக்குச் செயலியும் அதே குறியீட்டைக் காட்டும். ${lockHint ? 'நீங்கள் இதைக் கோரவில்லை என்றால், செயலியில் ரத்து செய்யுங்கள் அல்லது LOCK அனுப்புங்கள்.' : 'நீங்கள் இதைக் கோரவில்லை என்றால், செயலியில் ரத்து செய்யுங்கள் அல்லது பெட்டகத்தைப் பூட்டுங்கள்.'}`,
    alertReplacement: (w, c, n, by) => `சங்கிலி ${c} இல் உள்ள முதன்மை வாலெட் ${w} ஐ ${n} ஆல் மாற்ற ${by} முன்மொழிந்துள்ளார். நீங்கள் இதைக் கோரவில்லை என்றால், செயலியில் ரத்து செய்யுங்கள். உங்கள் கையொப்பமிடுபவர்களில் ஒருவர் வால்ட்டில் பூட்டு வைத்திருக்கும் வரை, கையொப்பமிடுபவர் மட்டுமே இதை ரத்து செய்ய முடியும், எனவே அவர்களில் ஒருவரிடம் கேளுங்கள்.`,
    alertGather: (w, c, l, b, by, when) => `சங்கிலி ${c} இல் உள்ள வாலெட் ${w} இன் கடன் #${l} ஐ கடன் குழு #${b} இல் சேர்க்க ${by} வரிசையில் வைத்துள்ளார். இது ${when} UTC க்கு முன் சேர முடியாது, அதன் பிறகு அந்தக் கடன் குழுவின் வெளியேறும் அறிவுறுத்தல் இந்தக் கடனின் பிணையத்தை விற்கலாம். நீங்கள் இதைக் கோரவில்லை என்றால், அதற்கு முன் செயலியில் ரத்து செய்யுங்கள். வால்ட்டைப் பூட்டினாலும் இது ரத்தாகும்.`,
    pushTitle: 'Vaipakam பாதுகாக்கப்பட்ட பெட்டகம்',
  },
  ar: {
    lockDone: (w, c) => `تم القفل: الخزنة المحمية للمحفظة ${w} على السلسلة ${c} مقفلة الآن. أُلغيت كل المدفوعات وعمليات نقل المراكز في قائمة الانتظار، ولا يمكن إضافة شيء جديد إليها. وأُلغيت أيضًا كل القروض المنتظرة للانضمام إلى إحدى مجموعات الاقتراض، وكل تغيير في تعليمات الخروج لا يزال في الانتظار. إن كنت لا تزال تريدها، فأعد ضبطها بعد فتح القفل. يستغرق فتح القفل مهلتك كاملة ويُطلب من التطبيق.`,
    lockAlready: (w, c) => `المحفظة ${w} على السلسلة ${c} كانت مقفلة بالفعل. لم يتغير شيء.`,
    lockAgain: (w, c) => `المحفظة ${w} على السلسلة ${c} كانت مقفلة بالفعل. أُعيد تعيين القفل، وهذا يلغي أي فتح معلّق أو أي تغيير آخر يخفف الحماية.`,
    lockNotProtected: (w, c) => `الوضع المحمي غير مفعّل للمحفظة ${w} على السلسلة ${c}، لذا لا يوجد قفل خزنة لضبطه. لم يُقفل أي شيء.`,
    lockNotAllowed: (w, c) => `لم تُقفل المحفظة ${w} على السلسلة ${c}: لم تسمح للـ keeper بقفل خزنتك. امنح إذن القفل في التطبيق، أو أقفل الخزنة من التطبيق الآن.`,
    lockRefused: (w, c, r) => `لم تُقفل المحفظة ${w} على السلسلة ${c}: رفض البروتوكول الاستدعاء (${r}). أقفل الخزنة من التطبيق.`,
    lockExpired: (w, c) => `لم يُنفّذ طلب LOCK للمحفظة ${w} على السلسلة ${c} خلال ساعة، لذا أُسقط ولم يُقفل أي شيء. أرسل LOCK مرة أخرى إن كنت لا تزال تريد قفل الخزنة.`,
    alertLockedByOwner: (w, c) => `أقفل مالكُ المحفظة ${w} على السلسلة ${c} خزنتها المحمية (من التطبيق، أو عبر الـ keeper بناءً على طلب LOCK). أُلغيت كل المدفوعات وعمليات نقل المراكز في قائمة الانتظار. وأُلغيت أيضًا كل القروض المنتظرة للانضمام إلى إحدى مجموعات الاقتراض، وكل تغيير في تعليمات الخروج لا يزال في الانتظار. إن كنت لا تزال تريدها، فأعد ضبطها بعد فتح القفل.`,
    alertLockedBy: (w, c, by) => `أُقفلت الخزنة المحمية للمحفظة ${w} على السلسلة ${c} بواسطة ${by}، وهي محفظة مخوّلة بإقفالها (أحد موقّعيها، أو محفظتها الرئيسية بعد استبدال). أُلغيت كل المدفوعات وعمليات نقل المراكز في قائمة الانتظار. وأُلغيت أيضًا كل القروض المنتظرة للانضمام إلى إحدى مجموعات الاقتراض، وكل تغيير في تعليمات الخروج لا يزال في الانتظار. إن كنت لا تزال تريدها، فأعد ضبطها بعد فتح القفل. إن لم تكن تتوقع ذلك، فراجع موقّعيها ومحفظتها الرئيسية في التطبيق.`,
    alertPayout: (w, c, what, to, when, code, lockHint) => `أُضيفت دفعة من الخزنة المحمية للمحفظة ${w} على السلسلة ${c} إلى قائمة الانتظار: ${what} إلى ${to}، لا تُصرف قبل ${when} UTC. رمز الطلب ${code}؛ يعرض التطبيق الرمز نفسه لهذه الدفعة. ${lockHint ? 'إن لم تطلبها، فألغها في التطبيق أو أرسل LOCK.' : 'إن لم تطلبها، فألغها أو اقفل الخزنة في التطبيق.'}`,
    alertReplacement: (w, c, n, by) => `اقترح ${by} استبدال المحفظة الرئيسية ${w} على السلسلة ${c} بالمحفظة ${n}. إن لم تطلب ذلك، فألغه في التطبيق. ما دام أحد الموقّعين لديك يُبقي الخزنة مقفلة، فلا يستطيع إلغاءه إلا موقّع، فاطلب ذلك من أحدهم.`,
    alertGather: (w, c, l, b, by, when) => `وضع ${by} القرض رقم ${l} في الانتظار للانضمام إلى مجموعة الاقتراض رقم ${b} للمحفظة ${w} على السلسلة ${c}. لا يمكنه الانضمام قبل ${when} UTC، ومن ذلك الحين يمكن لتعليمات الخروج لتلك المجموعة بيع ضمان هذا القرض. إن لم تطلب ذلك، فألغه في التطبيق قبل ذلك الوقت. وقفل الخزنة يلغيه أيضًا.`,
    pushTitle: 'خزنة Vaipakam المحمية',
  },
};

/** The copy for `locale`, English when it is not one this catalogue has. */
export function protectedCopy(locale: string | null | undefined): Copy {
  return COPY[resolve(locale)];
}

/** A wallet as the messages show it. */
export const shortAddress = (a: string): string => `${a.slice(0, 8)}…${a.slice(-6)}`;
