/**
 * Worker-side i18n catalogue for user-visible Telegram and Push
 * notification copy. The frontend's react-i18next setup is rich and
 * runs in the browser; the watcher needs the same _strings_ but in a
 * tiny inline form because the worker has no i18next runtime and a
 * cold-start budget worth keeping low.
 *
 * Keep this catalogue narrow — only strings the watcher emits to
 * users. UI surfaces in the frontend stay sourced from the locale
 * JSON files. When a string is added here, also add the matching
 * frontend i18n key (or vice versa) so the two stay aligned for any
 * future cross-referencing.
 *
 * Lookup falls back to English when the user's stored locale isn't in
 * SUPPORTED_LOCALES — never throws, never blocks an alert.
 */

import { alertMarkerEmoji } from '@vaipakam/lib/alertsMessage';
import type { AlertSettingPart } from '@vaipakam/lib/alertSettingsWaiting';
import { networkName } from './networkNames';
import { markKeyOf, type AlertMark } from './telegramState/store';

export const SUPPORTED_LOCALES = [
  'en', 'es', 'fr', 'de', 'ja', 'zh', 'ko', 'hi', 'ta', 'ar',
] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

function resolveLocale(s: string | null | undefined): Locale {
  if (!s) return 'en';
  return (SUPPORTED_LOCALES as readonly string[]).includes(s)
    ? (s as Locale)
    : 'en';
}

/** All translatable strings the watcher emits, keyed by an internal
 *  short name. Kept in one object per locale so the table is easy to
 *  audit at a glance. */
type Catalogue = {
  /** Telegram handshake responses. */
  handshakeExpired: string;
  handshakeLinked: (walletShort: string, network: string) => string;
  /** UX-012 — the one-off message the Send-a-test-alert button triggers.
   *  It claims only what the platform knows (#4889). */
  testAlert: string;
};

const CAT: Record<Locale, Catalogue> = {
  en: {
    handshakeExpired:
      'That code is expired or unrecognised. Head back to Vaipakam → Alerts and request a new one.',
    handshakeLinked: (walletShort, network) =>
      `Linked — HF alerts for wallet ${walletShort} on ${network} will be sent to this chat.`,
    testAlert:
      '✅ Vaipakam test alert. This is the one message you asked for; the alert service accepted it. Real alerts are sent only when a loan needs your attention.',
  },
  es: {
    handshakeExpired:
      'Ese código ha caducado o no se reconoce. Vuelve a Vaipakam → Alertas y solicita uno nuevo.',
    handshakeLinked: (walletShort, network) =>
      `Vinculado — las alertas HF de la billetera ${walletShort} en ${network} se enviarán a este chat.`,
    testAlert:
      '✅ Alerta de prueba de Vaipakam. Este es el único mensaje que solicitaste; el servicio de alertas lo aceptó. Las alertas reales se envían solo cuando un préstamo necesita tu atención.',
  },
  fr: {
    handshakeExpired:
      "Ce code est expiré ou non reconnu. Retournez sur Vaipakam → Alertes et demandez-en un nouveau.",
    handshakeLinked: (walletShort, network) =>
      `Lié — les alertes HF du portefeuille ${walletShort} sur ${network} seront envoyées à ce chat.`,
    testAlert:
      '✅ Alerte de test Vaipakam. Ceci est le seul message demandé ; le service d’alertes l’a accepté. Les vraies alertes ne sont envoyées que lorsqu’un prêt requiert votre attention.',
  },
  de: {
    handshakeExpired:
      'Dieser Code ist abgelaufen oder unbekannt. Zurück zu Vaipakam → Alerts und einen neuen anfordern.',
    handshakeLinked: (walletShort, network) =>
      `Verknüpft — HF-Warnungen werden an Wallet ${walletShort} auf ${network} gesendet.`,
    testAlert:
      '✅ Vaipakam-Testwarnung. Dies ist die einzige angeforderte Nachricht; der Warndienst hat sie angenommen. Echte Warnungen werden nur gesendet, wenn ein Kredit deine Aufmerksamkeit braucht.',
  },
  ja: {
    handshakeExpired:
      'そのコードは期限切れか認識できません。Vaipakam → アラートに戻り、新しいコードをリクエストしてください。',
    handshakeLinked: (walletShort, network) =>
      `リンク完了 — ウォレット ${walletShort}(${network})宛にHFアラートを送信します。`,
    testAlert:
      '✅ Vaipakam テストアラート。これは依頼された唯一のメッセージで、アラートサービスが受け付けました。実際のアラートはローンに対応が必要なときだけ送信されます。',
  },
  zh: {
    handshakeExpired:
      '该验证码已过期或无法识别。请返回 Vaipakam → 警报页面重新申请。',
    handshakeLinked: (walletShort, network) =>
      `已关联 — 钱包 ${walletShort}(${network})的 HF 警报将发送到此聊天。`,
    testAlert:
      '✅ Vaipakam 测试警报。这是你请求的唯一一条消息,警报服务已接受。只有当贷款需要你关注时才会发送真实警报。',
  },
  ko: {
    handshakeExpired:
      '해당 코드는 만료되었거나 알 수 없는 코드입니다. Vaipakam → 알림 페이지로 돌아가 새 코드를 요청하세요.',
    handshakeLinked: (walletShort, network) =>
      `연결됨 — 지갑 ${walletShort}(${network})에 HF 알림이 발송됩니다.`,
    testAlert:
      '✅ Vaipakam 테스트 알림. 요청하신 유일한 메시지이며, 알림 서비스가 이를 접수했습니다. 실제 알림은 대출에 주의가 필요할 때만 전송됩니다.',
  },
  hi: {
    handshakeExpired:
      'वह कोड समाप्त हो गया है या पहचाना नहीं गया। Vaipakam → अलर्ट पर वापस जाकर नया कोड अनुरोध करें।',
    handshakeLinked: (walletShort, network) =>
      `लिंक हो गया — वॉलेट ${walletShort} (${network}) के HF अलर्ट इस चैट पर भेजे जाएंगे।`,
    testAlert:
      '✅ Vaipakam परीक्षण अलर्ट। यह आपके द्वारा मांगा गया एकमात्र संदेश है; अलर्ट सेवा ने इसे स्वीकार किया। असली अलर्ट तभी भेजे जाते हैं जब किसी लोन को आपके ध्यान की ज़रूरत हो।',
  },
  ta: {
    handshakeExpired:
      'அந்த குறியீடு காலாவதியானது அல்லது அறியப்படாதது. Vaipakam → Alerts க்குத் திரும்பி புதிய ஒன்றை கோருங்கள்.',
    handshakeLinked: (walletShort, network) =>
      `இணைக்கப்பட்டது — வாலெட் ${walletShort} (${network}) க்கான HF எச்சரிக்கைகள் இந்த அரட்டைக்கு அனுப்பப்படும்.`,
    testAlert:
      '✅ Vaipakam சோதனை எச்சரிக்கை. நீங்கள் கேட்ட ஒரே செய்தி இதுதான்; எச்சரிக்கை சேவை இதை ஏற்றுக்கொண்டது. ஒரு கடனுக்கு உங்கள் கவனம் தேவைப்படும்போது மட்டுமே உண்மையான எச்சரிக்கைகள் அனுப்பப்படும்.',
  },
  ar: {
    handshakeExpired:
      'انتهت صلاحية هذا الرمز أو لم يتم التعرف عليه. عُد إلى Vaipakam ← التنبيهات واطلب رمزًا جديدًا.',
    handshakeLinked: (walletShort, network) =>
      `تم الربط — سترسل تنبيهات HF الخاصة بالمحفظة ${walletShort} على ${network} إلى هذه المحادثة.`,
    testAlert:
      '✅ تنبيه اختباري من Vaipakam. هذه هي الرسالة الوحيدة التي طلبتها، وقد قبلتها خدمة التنبيهات. تُرسل التنبيهات الحقيقية فقط عندما يحتاج قرض إلى انتباهك.',
  },
};

export function handshakeExpired(locale: string | null | undefined): string {
  return CAT[resolveLocale(locale)].handshakeExpired;
}

export function handshakeLinked(
  locale: string | null | undefined,
  walletShort: string,
  chainId: number,
): string {
  return CAT[resolveLocale(locale)].handshakeLinked(walletShort, networkName(chainId));
}

/** UX-012 — the one-off test message. It says only that the alert service
 *  accepted it (#4889): the platform cannot know it reached anyone. */
export function testAlert(locale: string | null | undefined): string {
  return CAT[resolveLocale(locale)].testAlert;
}

// ─── #3088 — the Telegram LOCK command ───────────────────────────────────
//
// The agent only RECORDS a lock request; the keeper makes the call and
// answers with the outcome. So the reply here says that nothing is locked
// yet, never that it is.

type LockCatalogue = {
  /** One linked wallet and its network's name (`entryList`). */
  lockEntry: (walletShort: string, network: string) => string;
  /** The request was recorded for every entry in `list`. */
  lockRecorded: (list: string) => string;
  /** The chat is linked to no wallet. */
  lockNotLinked: string;
  /** LOCK arrived from a group or channel. */
  lockPrivateOnly: string;
  /** The request could not be stored. */
  lockNotRecorded: string;
  /** The LOCK was sent longer ago than the request age limit (or carries no
   *  send time), so it was not recorded. */
  lockStale: string;
  /** No keeper has shown, recently, that it works LOCK requests on the
   *  chains in `list`, so none was recorded for them. */
  lockNotRunning: (list: string) => string;
  /** #1722 — no keeper answer came for a recorded LOCK within an hour. */
  lockUnanswered: (entry: string) => string;
};

const LOCK_CAT: Record<Locale, LockCatalogue> = {
  en: {
    lockEntry: (w, n) => `wallet ${w} on ${n}`,
    lockRecorded: (list) =>
      `LOCK received for ${list}. Nothing is locked yet: the keeper locks each one that has protected mode on and that you have allowed it to lock, usually within two minutes, and tells you the result here.`,
    lockNotLinked:
      'This chat is not linked to any wallet, so there is nothing to lock. Lock the vault from the Vaipakam app instead.',
    lockPrivateOnly: 'LOCK works only in your private chat with this bot. Nothing was locked.',
    lockNotRecorded: 'Your LOCK could not be recorded just now, so nothing will be locked from this message. Send LOCK again, or lock the vault from the Vaipakam app.',
    lockStale: 'This LOCK was sent more than an hour ago and reached the bot only now, so it was not recorded and nothing will be locked from it. Send LOCK again, or lock the vault from the Vaipakam app.',
    lockNotRunning: (list) => `Locking from Telegram is not running right now for ${list}, so nothing was recorded for it and nothing will be locked from this message. Lock the vault from the Vaipakam app.`,
    lockUnanswered: (e) => `The keeper has not answered your LOCK for ${e} within an hour, so the vault may not be locked. Lock it from the Vaipakam app now.`,
  },
  es: {
    lockEntry: (w, n) => `la billetera ${w} en ${n}`,
    lockRecorded: (list) =>
      `LOCK recibido para ${list}. Todavía no se ha bloqueado nada: el keeper bloquea cada una que tenga el modo protegido activado y que le hayas permitido bloquear, normalmente en menos de dos minutos, y te informa aquí del resultado.`,
    lockNotLinked:
      'Este chat no está vinculado a ninguna billetera, así que no hay nada que bloquear. Bloquea la bóveda desde la app de Vaipakam.',
    lockPrivateOnly: 'LOCK solo funciona en tu chat privado con este bot. No se ha bloqueado nada.',
    lockNotRecorded: 'No se pudo registrar tu LOCK en este momento, así que este mensaje no bloqueará nada. Envía LOCK de nuevo o bloquea la bóveda desde la app de Vaipakam.',
    lockStale: 'Este LOCK se envió hace más de una hora y ha llegado al bot ahora, así que no se registró y no bloqueará nada. Envía LOCK de nuevo o bloquea la bóveda desde la app de Vaipakam.',
    lockNotRunning: (list) => `El bloqueo desde Telegram no está funcionando ahora para ${list}, así que no se registró nada y este mensaje no bloqueará nada. Bloquea la bóveda desde la app de Vaipakam.`,
    lockUnanswered: (e) => `El keeper no ha respondido a tu LOCK para ${e} en una hora, así que es posible que la bóveda no esté bloqueada. Bloquéala ahora desde la app de Vaipakam.`,
  },
  fr: {
    lockEntry: (w, n) => `le portefeuille ${w} sur ${n}`,
    lockRecorded: (list) =>
      `LOCK reçu pour ${list}. Rien n'est encore verrouillé : le keeper verrouille chacun de ceux dont le mode protégé est activé et que vous l'avez autorisé à verrouiller, en général en moins de deux minutes, et vous indique le résultat ici.`,
    lockNotLinked:
      "Ce chat n'est lié à aucun portefeuille, il n'y a donc rien à verrouiller. Verrouillez le coffre depuis l'application Vaipakam.",
    lockPrivateOnly: 'LOCK ne fonctionne que dans votre conversation privée avec ce bot. Rien n’a été verrouillé.',
    lockNotRecorded: "Votre LOCK n'a pas pu être enregistré pour l'instant, ce message ne verrouillera donc rien. Envoyez LOCK à nouveau ou verrouillez le coffre depuis l'application Vaipakam.",
    lockStale: 'Ce LOCK a été envoyé il y a plus d\'une heure et n\'a atteint le bot que maintenant : il n\'a pas été enregistré et ne verrouillera rien. Envoyez LOCK à nouveau, ou verrouillez le coffre depuis l\'application Vaipakam.',
    lockNotRunning: (list) => `Le verrouillage depuis Telegram ne fonctionne pas pour l'instant pour ${list} : rien n'a été enregistré et ce message ne verrouillera rien. Verrouillez le coffre depuis l'application Vaipakam.`,
    lockUnanswered: (e) => `Le keeper n'a pas répondu à votre LOCK pour ${e} en une heure : le coffre n'est peut-être pas verrouillé. Verrouillez-le maintenant depuis l'application Vaipakam.`,
  },
  de: {
    lockEntry: (w, n) => `Wallet ${w} auf ${n}`,
    lockRecorded: (list) =>
      `LOCK empfangen für ${list}. Noch ist nichts gesperrt: Der Keeper sperrt jede davon, bei der der geschützte Modus aktiv ist und der Sie das Sperren erlaubt haben, meist innerhalb von zwei Minuten, und meldet Ihnen das Ergebnis hier.`,
    lockNotLinked:
      'Dieser Chat ist mit keiner Wallet verknüpft, daher gibt es nichts zu sperren. Sperren Sie den Tresor stattdessen in der Vaipakam-App.',
    lockPrivateOnly: 'LOCK funktioniert nur in Ihrem privaten Chat mit diesem Bot. Es wurde nichts gesperrt.',
    lockNotRecorded: 'Ihr LOCK konnte gerade nicht erfasst werden, daher wird durch diese Nachricht nichts gesperrt. Senden Sie LOCK erneut oder sperren Sie den Tresor in der Vaipakam-App.',
    lockStale: 'Dieses LOCK wurde vor mehr als einer Stunde gesendet und hat den Bot erst jetzt erreicht. Es wurde daher nicht erfasst, und es wird dadurch nichts gesperrt. Sende LOCK erneut oder sperre den Tresor in der Vaipakam-App.',
    lockNotRunning: (list) => `Das Sperren über Telegram läuft gerade nicht für ${list}, daher wurde nichts erfasst und durch diese Nachricht wird nichts gesperrt. Sperren Sie den Tresor in der Vaipakam-App.`,
    lockUnanswered: (e) => `Der Keeper hat auf Ihr LOCK für ${e} seit einer Stunde nicht geantwortet, daher ist der Tresor möglicherweise nicht gesperrt. Sperren Sie ihn jetzt in der Vaipakam-App.`,
  },
  ja: {
    lockEntry: (w, n) => `${n} のウォレット ${w}`,
    lockRecorded: (list) =>
      `${list} の LOCK を受け付けました。まだ何もロックされていません。保護モードが有効で、ロックを許可しているものをキーパーが通常2分以内にロックし、結果をここでお知らせします。`,
    lockNotLinked:
      'このチャットはどのウォレットにも連携されていないため、ロックするものがありません。Vaipakam アプリからボールトをロックしてください。',
    lockPrivateOnly: 'LOCK はこのボットとのプライベートチャットでのみ使えます。何もロックされていません。',
    lockNotRecorded: '今は LOCK を記録できなかったため、このメッセージでは何もロックされません。もう一度 LOCK を送るか、Vaipakam アプリからボールトをロックしてください。',
    lockStale: 'この LOCK は 1 時間以上前に送信され、今になってボットに届いたため、記録されず、何もロックされません。もう一度 LOCK を送信するか、Vaipakam アプリからボールトをロックしてください。',
    lockNotRunning: (list) => `${list} では現在 Telegram からのロックが動作していないため、何も記録されず、このメッセージでは何もロックされません。Vaipakam アプリからボールトをロックしてください。`,
    lockUnanswered: (e) => `${e} の LOCK に 1 時間以内にキーパーから応答がないため、ボールトはロックされていない可能性があります。今すぐ Vaipakam アプリからロックしてください。`,
  },
  zh: {
    lockEntry: (w, n) => `${n} 上的钱包 ${w}`,
    lockRecorded: (list) =>
      `已收到 ${list} 的 LOCK 请求。目前尚未锁定任何内容：keeper 会锁定其中已开启保护模式且你已允许其锁定的每一个，通常在两分钟内完成，并在这里告诉你结果。`,
    lockNotLinked: '此聊天未关联任何钱包，因此没有可锁定的内容。请改在 Vaipakam 应用中锁定金库。',
    lockPrivateOnly: 'LOCK 只能在你与此机器人的私聊中使用。未锁定任何内容。',
    lockNotRecorded: '暂时无法记录你的 LOCK 请求，因此这条消息不会锁定任何内容。请再次发送 LOCK，或在 Vaipakam 应用中锁定金库。',
    lockStale: '此 LOCK 发送于一小时以前，现在才送达机器人，因此未被记录，也不会锁定任何内容。请重新发送 LOCK，或在 Vaipakam 应用中锁定金库。',
    lockNotRunning: (list) => `${list} 目前无法通过 Telegram 锁定，因此没有记录任何内容，这条消息也不会锁定任何内容。请在 Vaipakam 应用中锁定金库。`,
    lockUnanswered: (e) => `keeper 在一小时内没有回应您针对 ${e} 的 LOCK，因此金库可能尚未锁定。请立即在 Vaipakam 应用中锁定。`,
  },
  ko: {
    lockEntry: (w, n) => `${n}의 지갑 ${w}`,
    lockRecorded: (list) =>
      `${list}에 대한 LOCK을 받았습니다. 아직 잠긴 것은 없습니다. 보호 모드가 켜져 있고 잠금을 허용한 항목을 키퍼가 보통 2분 안에 잠그고, 결과를 여기에서 알려 드립니다.`,
    lockNotLinked:
      '이 채팅은 어떤 지갑과도 연결되어 있지 않아 잠글 것이 없습니다. 대신 Vaipakam 앱에서 볼트를 잠그세요.',
    lockPrivateOnly: 'LOCK은 이 봇과의 개인 채팅에서만 작동합니다. 아무것도 잠기지 않았습니다.',
    lockNotRecorded: '지금은 LOCK을 기록할 수 없어 이 메시지로는 아무것도 잠기지 않습니다. LOCK을 다시 보내거나 Vaipakam 앱에서 볼트를 잠그세요.',
    lockStale: '이 LOCK은 1시간 이상 전에 전송되어 이제야 봇에 도착했으므로 기록되지 않았고 아무것도 잠기지 않습니다. LOCK을 다시 보내거나 Vaipakam 앱에서 볼트를 잠그세요.',
    lockNotRunning: (list) => `${list}에 대해 지금은 Telegram 잠금이 작동하지 않아 아무것도 기록되지 않았고 이 메시지로는 아무것도 잠기지 않습니다. Vaipakam 앱에서 볼트를 잠그세요.`,
    lockUnanswered: (e) => `${e}에 대한 LOCK에 키퍼가 1시간 안에 응답하지 않아 볼트가 잠기지 않았을 수 있습니다. 지금 Vaipakam 앱에서 잠그세요.`,
  },
  hi: {
    lockEntry: (w, n) => `${n} पर वॉलेट ${w}`,
    lockRecorded: (list) =>
      `${list} के लिए LOCK मिला। अभी कुछ भी लॉक नहीं हुआ है: keeper उनमें से हर उस को लॉक करता है जिसमें सुरक्षित मोड चालू है और जिसे लॉक करने की आपने अनुमति दी है, आमतौर पर दो मिनट के भीतर, और परिणाम यहीं बताता है।`,
    lockNotLinked:
      'यह चैट किसी वॉलेट से जुड़ी नहीं है, इसलिए लॉक करने को कुछ नहीं है। इसके बजाय Vaipakam ऐप से वॉल्ट लॉक करें।',
    lockPrivateOnly: 'LOCK केवल इस बॉट के साथ आपकी निजी चैट में काम करता है। कुछ भी लॉक नहीं हुआ।',
    lockNotRecorded: 'आपका LOCK अभी दर्ज नहीं हो सका, इसलिए इस संदेश से कुछ भी लॉक नहीं होगा। फिर से LOCK भेजें, या Vaipakam ऐप से वॉल्ट लॉक करें।',
    lockStale: 'यह LOCK एक घंटे से भी पहले भेजा गया था और बॉट तक अभी पहुँचा है, इसलिए इसे दर्ज नहीं किया गया और इससे कुछ भी लॉक नहीं होगा। LOCK फिर से भेजें, या Vaipakam ऐप से वॉल्ट लॉक करें।',
    lockNotRunning: (list) => `${list} के लिए Telegram से लॉक करना अभी चालू नहीं है, इसलिए कुछ दर्ज नहीं हुआ और इस संदेश से कुछ भी लॉक नहीं होगा। Vaipakam ऐप से वॉल्ट लॉक करें।`,
    lockUnanswered: (e) => `${e} के लिए आपके LOCK का कीपर ने एक घंटे में जवाब नहीं दिया, इसलिए हो सकता है कि वॉल्ट लॉक न हुआ हो। अभी Vaipakam ऐप से इसे लॉक करें।`,
  },
  ta: {
    lockEntry: (w, n) => `${n} இல் உள்ள வாலெட் ${w}`,
    lockRecorded: (list) =>
      `${list} க்கான LOCK பெறப்பட்டது. இன்னும் எதுவும் பூட்டப்படவில்லை: பாதுகாப்பு முறை இயக்கத்தில் உள்ள, நீங்கள் பூட்ட அனுமதித்த ஒவ்வொன்றையும் keeper வழக்கமாக இரண்டு நிமிடங்களுக்குள் பூட்டி, முடிவை இங்கே தெரிவிக்கும்.`,
    lockNotLinked:
      'இந்த அரட்டை எந்த வாலெட்டுடனும் இணைக்கப்படவில்லை, எனவே பூட்ட எதுவும் இல்லை. அதற்குப் பதிலாக Vaipakam செயலியில் பெட்டகத்தைப் பூட்டுங்கள்.',
    lockPrivateOnly: 'LOCK இந்த பாட்டுடனான உங்கள் தனிப்பட்ட அரட்டையில் மட்டுமே வேலை செய்யும். எதுவும் பூட்டப்படவில்லை.',
    lockNotRecorded: 'உங்கள் LOCK ஐ இப்போது பதிவு செய்ய முடியவில்லை, எனவே இந்தச் செய்தியால் எதுவும் பூட்டப்படாது. மீண்டும் LOCK அனுப்புங்கள், அல்லது Vaipakam செயலியில் பெட்டகத்தைப் பூட்டுங்கள்.',
    lockStale: 'இந்த LOCK ஒரு மணி நேரத்துக்கு முன்பே அனுப்பப்பட்டு இப்போதுதான் பாட்டை அடைந்தது, எனவே இது பதிவு செய்யப்படவில்லை, இதனால் எதுவும் பூட்டப்படாது. LOCK-ஐ மீண்டும் அனுப்புங்கள், அல்லது Vaipakam செயலியில் வால்ட்டைப் பூட்டுங்கள்.',
    lockNotRunning: (list) => `${list} க்கு Telegram மூலம் பூட்டுவது இப்போது இயங்கவில்லை, எனவே எதுவும் பதிவு செய்யப்படவில்லை, இந்தச் செய்தியால் எதுவும் பூட்டப்படாது. Vaipakam செயலியிலிருந்து பெட்டகத்தைப் பூட்டுங்கள்.`,
    lockUnanswered: (e) => `${e} க்கான உங்கள் LOCK-க்கு ஒரு மணி நேரத்துக்குள் கீப்பர் பதில் அளிக்கவில்லை, எனவே வால்ட் பூட்டப்படாமல் இருக்கலாம். இப்போதே Vaipakam செயலியில் அதைப் பூட்டுங்கள்.`,
  },
  ar: {
    lockEntry: (w, n) => `المحفظة ${w} على ${n}`,
    lockRecorded: (list) =>
      `تم استلام LOCK لـ ${list}. لم يُقفل أي شيء بعد: يقفل الـ keeper كل واحدة فُعّل فيها الوضع المحمي وسمحت له بقفلها، عادةً خلال دقيقتين، ويخبرك بالنتيجة هنا.`,
    lockNotLinked: 'هذه المحادثة غير مرتبطة بأي محفظة، لذا لا يوجد ما يُقفل. أقفل الخزنة من تطبيق Vaipakam بدلاً من ذلك.',
    lockPrivateOnly: 'يعمل LOCK فقط في محادثتك الخاصة مع هذا البوت. لم يُقفل أي شيء.',
    lockNotRecorded: 'تعذّر تسجيل طلب LOCK الآن، لذا لن يُقفل أي شيء بهذه الرسالة. أرسل LOCK مرة أخرى، أو أقفل الخزنة من تطبيق Vaipakam.',
    lockStale: 'أُرسل أمر LOCK هذا قبل أكثر من ساعة ولم يصل إلى البوت إلا الآن، لذا لم يُسجَّل ولن يُقفل شيئًا. أرسل LOCK مرة أخرى، أو اقفل الخزنة من تطبيق Vaipakam.',
    lockNotRunning: (list) => `القفل عبر Telegram لا يعمل الآن لـ ${list}، لذا لم يُسجَّل شيء ولن يُقفل أي شيء بهذه الرسالة. أقفل الخزنة من تطبيق Vaipakam.`,
    lockUnanswered: (e) => `لم يردّ الـ keeper على أمر LOCK الخاص بك لـ ${e} خلال ساعة، لذا قد لا تكون الخزنة مقفلة. أقفلها الآن من تطبيق Vaipakam.`,
  },
};

type Entry = { walletShort: string; chainId: number };

/** The one way a reply names linked wallets: each with its network's name,
 *  never the network's number. */
function entryList(locale: string | null | undefined, entries: readonly Entry[]): string {
  const { lockEntry } = LOCK_CAT[resolveLocale(locale)];
  return entries.map((e) => lockEntry(e.walletShort, networkName(e.chainId))).join('; ');
}

/** #3088 — the reply to a LOCK the agent recorded for `entries`. */
export function lockRecorded(
  locale: string | null | undefined,
  entries: readonly Entry[],
): string {
  const c = LOCK_CAT[resolveLocale(locale)];
  return c.lockRecorded(entryList(locale, entries));
}

// ─── the answer to `start`, `help` and `stop` ────────────────────────────
//
// It says which wallets the chat is linked to, as the alert service holds
// them, and where that is changed. A link that could not be read is said to
// be unread, never shown as "not linked".

type ChatStatusCatalogue = { linked: (list: string) => string; notLinked: string; unread: string };

const CHAT_STATUS_CAT: Record<Locale, ChatStatusCatalogue> = {
  en: {
    linked: (list) => `This chat is linked to ${list}. Alerts for it are sent here. To change or stop them, open the alert settings in the Vaipakam app.`,
    notLinked: 'This chat is not linked to any wallet, so no alerts are sent here. To link it, open the alert settings in the Vaipakam app and link Telegram there.',
    unread: 'Whether this chat is linked could not be checked just now. Try again in a moment, or check it in the alert settings of the Vaipakam app.',
  },
  es: {
    linked: (list) => `Este chat está vinculado a ${list}. Sus alertas se envían aquí. Para cambiarlas o detenerlas, abre los ajustes de alertas en la app de Vaipakam.`,
    notLinked: 'Este chat no está vinculado a ninguna billetera, así que aquí no se envían alertas. Para vincularlo, abre los ajustes de alertas en la app de Vaipakam y vincula Telegram allí.',
    unread: 'Ahora mismo no se ha podido comprobar si este chat está vinculado. Inténtalo de nuevo en un momento o compruébalo en los ajustes de alertas de la app de Vaipakam.',
  },
  fr: {
    linked: (list) => `Ce chat est lié à ${list}. Ses alertes sont envoyées ici. Pour les modifier ou les arrêter, ouvrez les réglages des alertes dans l'application Vaipakam.`,
    notLinked: "Ce chat n'est lié à aucun portefeuille, aucune alerte n'est donc envoyée ici. Pour le lier, ouvrez les réglages des alertes dans l'application Vaipakam et liez-y Telegram.",
    unread: "Impossible de vérifier pour l'instant si ce chat est lié. Réessayez dans un instant ou vérifiez-le dans les réglages des alertes de l'application Vaipakam.",
  },
  de: {
    linked: (list) => `Dieser Chat ist verknüpft mit: ${list}. Die Benachrichtigungen dazu werden hierher gesendet. Um sie zu ändern oder zu beenden, öffnen Sie die Benachrichtigungseinstellungen in der Vaipakam-App.`,
    notLinked: 'Dieser Chat ist mit keiner Wallet verknüpft, daher werden hierher keine Benachrichtigungen gesendet. Um ihn zu verknüpfen, öffnen Sie die Benachrichtigungseinstellungen in der Vaipakam-App und verknüpfen Sie dort Telegram.',
    unread: 'Ob dieser Chat verknüpft ist, konnte gerade nicht geprüft werden. Versuchen Sie es gleich noch einmal oder prüfen Sie es in den Benachrichtigungseinstellungen der Vaipakam-App.',
  },
  ja: {
    linked: (list) => `このチャットは次と連携されています：${list}。そのアラートはここに送信されます。変更または停止するには、Vaipakam アプリのアラート設定を開いてください。`,
    notLinked: 'このチャットはどのウォレットにも連携されていないため、ここにアラートは送信されません。連携するには、Vaipakam アプリのアラート設定を開き、そこで Telegram を連携してください。',
    unread: 'このチャットが連携されているかどうかを今は確認できませんでした。少し待ってからもう一度試すか、Vaipakam アプリのアラート設定で確認してください。',
  },
  zh: {
    linked: (list) => `此聊天已关联：${list}。相关提醒会发送到这里。如需更改或停止，请在 Vaipakam 应用中打开提醒设置。`,
    notLinked: '此聊天未关联任何钱包，因此不会向这里发送提醒。如需关联，请在 Vaipakam 应用中打开提醒设置，并在那里关联 Telegram。',
    unread: '目前无法确认此聊天是否已关联。请稍后再试，或在 Vaipakam 应用的提醒设置中查看。',
  },
  ko: {
    linked: (list) => `이 채팅은 다음과 연결되어 있습니다: ${list}. 해당 알림은 여기로 전송됩니다. 변경하거나 중지하려면 Vaipakam 앱에서 알림 설정을 여세요.`,
    notLinked: '이 채팅은 어떤 지갑과도 연결되어 있지 않아 여기로 알림이 전송되지 않습니다. 연결하려면 Vaipakam 앱에서 알림 설정을 열고 그곳에서 Telegram을 연결하세요.',
    unread: '지금은 이 채팅이 연결되어 있는지 확인할 수 없었습니다. 잠시 후 다시 시도하거나 Vaipakam 앱의 알림 설정에서 확인하세요.',
  },
  hi: {
    linked: (list) => `यह चैट इनसे जुड़ी है: ${list}। इनके अलर्ट यहाँ भेजे जाते हैं। इन्हें बदलने या रोकने के लिए Vaipakam ऐप में अलर्ट सेटिंग्स खोलें।`,
    notLinked: 'यह चैट किसी वॉलेट से जुड़ी नहीं है, इसलिए यहाँ कोई अलर्ट नहीं भेजा जाता। इसे जोड़ने के लिए Vaipakam ऐप में अलर्ट सेटिंग्स खोलें और वहाँ Telegram जोड़ें।',
    unread: 'अभी यह जाँचा नहीं जा सका कि यह चैट जुड़ी है या नहीं। थोड़ी देर में फिर कोशिश करें, या Vaipakam ऐप की अलर्ट सेटिंग्स में देखें।',
  },
  ta: {
    linked: (list) => `இந்த அரட்டை இவற்றுடன் இணைக்கப்பட்டுள்ளது: ${list}. அவற்றின் எச்சரிக்கைகள் இங்கே அனுப்பப்படுகின்றன. அவற்றை மாற்ற அல்லது நிறுத்த, Vaipakam செயலியில் எச்சரிக்கை அமைப்புகளைத் திறக்கவும்.`,
    notLinked: 'இந்த அரட்டை எந்த வாலெட்டுடனும் இணைக்கப்படவில்லை, எனவே இங்கே எச்சரிக்கைகள் அனுப்பப்படுவதில்லை. இணைக்க, Vaipakam செயலியில் எச்சரிக்கை அமைப்புகளைத் திறந்து அங்கே Telegram-ஐ இணைக்கவும்.',
    unread: 'இந்த அரட்டை இணைக்கப்பட்டுள்ளதா என்பதை இப்போது சரிபார்க்க முடியவில்லை. சிறிது நேரம் கழித்து மீண்டும் முயலவும், அல்லது Vaipakam செயலியின் எச்சரிக்கை அமைப்புகளில் பார்க்கவும்.',
  },
  ar: {
    linked: (list) => `هذه المحادثة مرتبطة بـ: ${list}. تُرسل تنبيهاتها إلى هنا. لتغييرها أو إيقافها، افتح إعدادات التنبيهات في تطبيق Vaipakam.`,
    notLinked: 'هذه المحادثة غير مرتبطة بأي محفظة، لذا لا تُرسل تنبيهات إلى هنا. لربطها، افتح إعدادات التنبيهات في تطبيق Vaipakam واربط Telegram هناك.',
    unread: 'تعذر التحقق الآن مما إذا كانت هذه المحادثة مرتبطة. أعد المحاولة بعد قليل، أو تحقق من ذلك في إعدادات التنبيهات في تطبيق Vaipakam.',
  },
};

/** What a private chat is told about itself. `entries` null: the links could
 *  not be read. */
export function chatStatus(
  locale: string | null | undefined,
  entries: readonly Entry[] | null,
): string {
  const l = resolveLocale(locale);
  const c = CHAT_STATUS_CAT[l];
  if (entries === null) return c.unread;
  if (entries.length === 0) return c.notLinked;
  return c.linked(entryList(locale, entries));
}

/** #3088 — the reply to a LOCK from a chat linked to no wallet. */
export function lockNotLinked(locale: string | null | undefined): string {
  return LOCK_CAT[resolveLocale(locale)].lockNotLinked;
}

/** #3088 — the reply to a LOCK sent from a group or channel. */
export function lockPrivateOnly(locale: string | null | undefined): string {
  return LOCK_CAT[resolveLocale(locale)].lockPrivateOnly;
}

/** #3088 — the reply for the linked wallets on chains where no keeper is
 *  currently working LOCK requests: nothing was recorded for them. */
export function lockNotRunning(
  locale: string | null | undefined,
  entries: readonly Entry[],
): string {
  const c = LOCK_CAT[resolveLocale(locale)];
  return c.lockNotRunning(entryList(locale, entries));
}

/** #3088 — the reply to a LOCK the agent could not store. */
export function lockNotRecorded(locale: string | null | undefined): string {
  return LOCK_CAT[resolveLocale(locale)].lockNotRecorded;
}

/** #1722 — a recorded LOCK no keeper answered within an hour. */
export function lockUnanswered(locale: string | null | undefined, walletShort: string, chainId: number): string {
  const c = LOCK_CAT[resolveLocale(locale)];
  return c.lockUnanswered(entryList(locale, [{ walletShort, chainId }]));
}

/** A LOCK sent longer ago than the age limit, not recorded (#3088). */
export function lockStale(locale: string | null | undefined): string {
  return LOCK_CAT[resolveLocale(locale)].lockStale;
}

// ─── #3246 — removing an alert chat waits under protected mode ───────────
//
// While a wallet's account is protected on a chain, removing the Telegram
// chat linked for it (an unlink, or linking a different chat in its place)
// waits the account's delay. The chat linked now is told at once, keeps every
// alert until then, and may reply CANCEL. Lock advice names the app first,
// since Telegram LOCK works only where the owner allowed it and a keeper is
// running it (the bot's own LOCK reply says which). `list` names wallet-and-chain
// entries (the LOCK catalogue's `lockEntry`), `when` a UTC time.

type ChannelCatalogue = {
  /** To the chat linked now: an unlink of it is pending. */
  removalPending: (list: string, when: string) => string;
  /** To the chat linked now: a move of its alerts to another chat is pending. */
  movePending: (list: string, when: string) => string;
  /** To the new chat: it takes over at `when`. */
  moveIncoming: (list: string, when: string) => string;
  /** To the new chat: the move waits, but its wait has not started because
   *  the chat linked now has not received the notice yet. */
  moveWaitingForNotice: (list: string) => string;
  /** To the new chat: the protection status could not be read, nothing changed. */
  protectionUnknown: string;
  /** Reply to CANCEL that stopped the changes for `list`. */
  cancelDone: (list: string) => string;
  /** Reply to CANCEL with nothing pending for this chat. */
  cancelNone: string;
  /** Reply to CANCEL from a group or channel. */
  cancelPrivateOnly: string;
  /** CANCEL could not be processed: the change still stands. */
  cancelNotRecorded: string;
  /** To the old chat when an unlink took effect. */
  removalApplied: (list: string) => string;
  /** To the old chat when a move took effect. */
  moveApplied: (list: string) => string;
  /** #3346 — to the old chat when an unprotected account's unlink took
   *  effect at once (no wait, so no earlier notice reached it). */
  removalNow: (list: string) => string;
  /** #3346 — to the old chat when an unprotected account linked a different
   *  chat in its place, at once. */
  moveNow: (list: string) => string;
  /** #3346 — to a chat already linked for the wallet when another chat was
   *  linked for it on `list`'s network. */
  addedNow: (list: string) => string;
};

const CHANNEL_CAT: Record<Locale, ChannelCatalogue> = {
  en: {
    removalPending: (list, when) =>
      `Someone asked to stop sending alerts to this chat for ${list}. Protected mode is on, so this waits until ${when}, and this chat keeps getting every alert until then. If you did not ask for this, reply CANCEL to stop it, and lock the vault now in the Vaipakam app. Sending LOCK here works too if you allowed Telegram locking; the bot replies whether it was recorded.`,
    movePending: (list, when) =>
      `Someone asked to move the alerts for ${list} from this chat to a different Telegram chat. Protected mode is on, so this waits until ${when}, and this chat keeps getting every alert until then. If you did not ask for this, reply CANCEL to stop it, and lock the vault now in the Vaipakam app. Sending LOCK here works too if you allowed Telegram locking; the bot replies whether it was recorded.`,
    moveIncoming: (list, when) =>
      `This chat will start getting alerts for ${list} at ${when}. Protected mode is on, so moving alerts away from the chat linked now waits, and that chat has been told and can cancel the move.`,
    moveWaitingForNotice: (list) =>
      `A move of the alerts for ${list} to this chat is waiting: protected mode is on, and the wait starts once the chat linked now has received our notice about it. We will tell you here when it starts.`,
    protectionUnknown:
      'Nothing was changed: we could not check just now whether this wallet has protected mode on. Get a new link code from the Vaipakam app and try again later.',
    cancelDone: (list) =>
      `Cancelled. This chat keeps getting alerts for ${list}. If you did not ask for that change, someone may hold your wallet key: lock the vault now in the Vaipakam app (sending LOCK here works too if you allowed Telegram locking) and check it there.`,
    cancelNone: 'There is no pending change to cancel for this chat.',
    cancelPrivateOnly: 'CANCEL works only in your private chat with this bot. Nothing was cancelled.',
    cancelNotRecorded: 'CANCEL could not be recorded just now, so the pending change still stands. Send CANCEL again, and lock the vault in the Vaipakam app if you did not ask for this change.',
    removalApplied: (list) => `As requested, this chat no longer gets alerts for ${list}.`,
    moveApplied: (list) => `As requested, the alerts for ${list} now go to a different Telegram chat. This chat no longer gets them.`,
    removalNow: (list) => `This chat no longer gets alerts for ${list}: the wallet asked to stop them. If you did not ask for this, someone may hold your wallet key: check the wallet in the Vaipakam app now. With protected mode on, a change like this waits and this chat can cancel it.`,
    moveNow: (list) => `The alerts for ${list} now go to a different Telegram chat: the wallet linked another chat. This chat no longer gets them. If you did not ask for this, someone may hold your wallet key: check the wallet in the Vaipakam app now. With protected mode on, a change like this waits and this chat can cancel it.`,
    addedNow: (list) => `Another Telegram chat now also gets the alerts for ${list}. If you did not link it, someone may hold your wallet key: check the wallet in the Vaipakam app now.`,
  },
  es: {
    removalPending: (list, when) =>
      `Alguien pidió dejar de enviar alertas a este chat para ${list}. El modo protegido está activado, así que esto espera hasta ${when} y este chat sigue recibiendo todas las alertas hasta entonces. Si no lo pediste tú, responde CANCEL para detenerlo y bloquea la bóveda ahora en la app de Vaipakam. Enviar LOCK aquí también funciona si permitiste el bloqueo por Telegram; el bot responde si quedó registrado.`,
    movePending: (list, when) =>
      `Alguien pidió mover las alertas de ${list} de este chat a otro chat de Telegram. El modo protegido está activado, así que esto espera hasta ${when} y este chat sigue recibiendo todas las alertas hasta entonces. Si no lo pediste tú, responde CANCEL para detenerlo y bloquea la bóveda ahora en la app de Vaipakam. Enviar LOCK aquí también funciona si permitiste el bloqueo por Telegram; el bot responde si quedó registrado.`,
    moveIncoming: (list, when) =>
      `Este chat empezará a recibir alertas de ${list} a las ${when}. El modo protegido está activado, así que quitar las alertas del chat vinculado ahora espera, y ese chat ha sido avisado y puede cancelar el cambio.`,
    moveWaitingForNotice: (list) =>
      `Mover las alertas de ${list} a este chat está en espera: el modo protegido está activado y la espera empieza cuando el chat vinculado ahora reciba nuestro aviso. Te diremos aquí cuándo empieza.`,
    protectionUnknown:
      'No se cambió nada: ahora mismo no pudimos comprobar si esta billetera tiene el modo protegido activado. Obtén un nuevo código de vinculación en la app de Vaipakam e inténtalo más tarde.',
    cancelDone: (list) =>
      `Cancelado. Este chat sigue recibiendo alertas de ${list}. Si no pediste ese cambio, alguien podría tener la clave de tu billetera: bloquea la bóveda ahora en la app de Vaipakam (enviar LOCK aquí también funciona si permitiste el bloqueo por Telegram) y revísala allí.`,
    cancelNone: 'No hay ningún cambio pendiente que cancelar para este chat.',
    cancelPrivateOnly: 'CANCEL solo funciona en tu chat privado con este bot. No se canceló nada.',
    cancelNotRecorded: 'No se pudo registrar CANCEL en este momento, así que el cambio pendiente sigue en pie. Envía CANCEL de nuevo y bloquea la bóveda en la app de Vaipakam si no pediste este cambio.',
    removalApplied: (list) => `Como se pidió, este chat ya no recibe alertas de ${list}.`,
    moveApplied: (list) => `Como se pidió, las alertas de ${list} ahora van a otro chat de Telegram. Este chat ya no las recibe.`,
    removalNow: (list) => `Este chat ya no recibe alertas de ${list}: la billetera pidió detenerlas. Si no lo pediste tú, alguien podría tener la clave de tu billetera: revísala ahora en la app de Vaipakam. Con el modo protegido activado, un cambio así espera y este chat puede cancelarlo.`,
    moveNow: (list) => `Las alertas de ${list} ahora van a otro chat de Telegram: la billetera vinculó otro chat. Este chat ya no las recibe. Si no lo pediste tú, alguien podría tener la clave de tu billetera: revísala ahora en la app de Vaipakam. Con el modo protegido activado, un cambio así espera y este chat puede cancelarlo.`,
    addedNow: (list) => `Otro chat de Telegram ahora también recibe las alertas de ${list}. Si no lo vinculaste tú, alguien podría tener la clave de tu billetera: revísala ahora en la app de Vaipakam.`,
  },
  fr: {
    removalPending: (list, when) =>
      `Quelqu'un a demandé de ne plus envoyer d'alertes à ce chat pour ${list}. Le mode protégé est activé : cela attend jusqu'au ${when}, et ce chat reçoit toutes les alertes jusque-là. Si ce n'est pas vous, répondez CANCEL pour l'arrêter et verrouillez le coffre maintenant dans l'application Vaipakam. Envoyer LOCK ici fonctionne aussi si vous avez autorisé le verrouillage par Telegram ; le bot indique s'il a été enregistré.`,
    movePending: (list, when) =>
      `Quelqu'un a demandé de déplacer les alertes de ${list} de ce chat vers un autre chat Telegram. Le mode protégé est activé : cela attend jusqu'au ${when}, et ce chat reçoit toutes les alertes jusque-là. Si ce n'est pas vous, répondez CANCEL pour l'arrêter et verrouillez le coffre maintenant dans l'application Vaipakam. Envoyer LOCK ici fonctionne aussi si vous avez autorisé le verrouillage par Telegram ; le bot indique s'il a été enregistré.`,
    moveIncoming: (list, when) =>
      `Ce chat commencera à recevoir les alertes de ${list} le ${when}. Le mode protégé est activé : retirer les alertes du chat lié actuellement attend, et ce chat a été prévenu et peut annuler le changement.`,
    moveWaitingForNotice: (list) =>
      `Le déplacement des alertes de ${list} vers ce chat est en attente : le mode protégé est activé, et l'attente commence quand le chat lié actuellement aura reçu notre avis. Nous vous dirons ici quand elle commence.`,
    protectionUnknown:
      "Rien n'a été modifié : nous n'avons pas pu vérifier pour l'instant si ce portefeuille a le mode protégé activé. Obtenez un nouveau code de liaison dans l'application Vaipakam et réessayez plus tard.",
    cancelDone: (list) =>
      `Annulé. Ce chat continue de recevoir les alertes de ${list}. Si vous n'avez pas demandé ce changement, quelqu'un détient peut-être la clé de votre portefeuille : verrouillez le coffre maintenant dans l'application Vaipakam (envoyer LOCK ici fonctionne aussi si vous avez autorisé le verrouillage par Telegram) et vérifiez-le là-bas.`,
    cancelNone: "Aucun changement en attente à annuler pour ce chat.",
    cancelPrivateOnly: "CANCEL ne fonctionne que dans votre conversation privée avec ce bot. Rien n'a été annulé.",
    cancelNotRecorded: "CANCEL n'a pas pu être enregistré pour l'instant, le changement en attente est donc maintenu. Envoyez CANCEL à nouveau et verrouillez le coffre dans l'application Vaipakam si vous n'avez pas demandé ce changement.",
    removalApplied: (list) => `Comme demandé, ce chat ne reçoit plus les alertes de ${list}.`,
    moveApplied: (list) => `Comme demandé, les alertes de ${list} vont maintenant vers un autre chat Telegram. Ce chat ne les reçoit plus.`,
    removalNow: (list) => `Ce chat ne reçoit plus les alertes de ${list} : le portefeuille a demandé de les arrêter. Si ce n'est pas vous, quelqu'un détient peut-être la clé de votre portefeuille : vérifiez-le maintenant dans l'app Vaipakam. Avec le mode protégé activé, un tel changement attend et ce chat peut l'annuler.`,
    moveNow: (list) => `Les alertes de ${list} vont maintenant vers un autre chat Telegram : le portefeuille a lié un autre chat. Ce chat ne les reçoit plus. Si ce n'est pas vous, quelqu'un détient peut-être la clé de votre portefeuille : vérifiez-le maintenant dans l'app Vaipakam. Avec le mode protégé activé, un tel changement attend et ce chat peut l'annuler.`,
    addedNow: (list) => `Un autre chat Telegram reçoit désormais aussi les alertes de ${list}. Si ce n'est pas vous qui l'avez lié, quelqu'un détient peut-être la clé de votre portefeuille : vérifiez-le maintenant dans l'app Vaipakam.`,
  },
  de: {
    removalPending: (list, when) =>
      `Jemand hat verlangt, diesem Chat keine Warnungen mehr für ${list} zu senden. Der geschützte Modus ist aktiv, daher wartet dies bis ${when}, und dieser Chat erhält bis dahin jede Warnung. Wenn Sie das nicht verlangt haben, antworten Sie CANCEL, um es zu stoppen, und sperren Sie den Tresor jetzt in der Vaipakam-App. LOCK hier zu senden funktioniert auch, wenn Sie das Sperren über Telegram erlaubt haben; der Bot antwortet, ob es erfasst wurde.`,
    movePending: (list, when) =>
      `Jemand hat verlangt, die Warnungen für ${list} von diesem Chat in einen anderen Telegram-Chat zu verlegen. Der geschützte Modus ist aktiv, daher wartet dies bis ${when}, und dieser Chat erhält bis dahin jede Warnung. Wenn Sie das nicht verlangt haben, antworten Sie CANCEL, um es zu stoppen, und sperren Sie den Tresor jetzt in der Vaipakam-App. LOCK hier zu senden funktioniert auch, wenn Sie das Sperren über Telegram erlaubt haben; der Bot antwortet, ob es erfasst wurde.`,
    moveIncoming: (list, when) =>
      `Dieser Chat erhält ab ${when} Warnungen für ${list}. Der geschützte Modus ist aktiv, daher wartet das Entfernen der Warnungen aus dem jetzt verknüpften Chat, und dieser Chat wurde informiert und kann den Wechsel abbrechen.`,
    moveWaitingForNotice: (list) =>
      `Das Verlegen der Warnungen für ${list} in diesen Chat wartet: Der geschützte Modus ist aktiv, und die Wartezeit beginnt, sobald der jetzt verknüpfte Chat unsere Mitteilung erhalten hat. Wir sagen Ihnen hier, wann sie beginnt.`,
    protectionUnknown:
      'Es wurde nichts geändert: Wir konnten gerade nicht prüfen, ob für diese Wallet der geschützte Modus aktiv ist. Holen Sie sich in der Vaipakam-App einen neuen Verknüpfungscode und versuchen Sie es später erneut.',
    cancelDone: (list) =>
      `Abgebrochen. Dieser Chat erhält weiter Warnungen für ${list}. Wenn Sie diese Änderung nicht verlangt haben, hat vielleicht jemand Ihren Wallet-Schlüssel: Sperren Sie den Tresor jetzt in der Vaipakam-App (LOCK hier zu senden funktioniert auch, wenn Sie das Sperren über Telegram erlaubt haben) und prüfen Sie ihn dort.`,
    cancelNone: 'Für diesen Chat gibt es keine ausstehende Änderung zum Abbrechen.',
    cancelPrivateOnly: 'CANCEL funktioniert nur in Ihrem privaten Chat mit diesem Bot. Es wurde nichts abgebrochen.',
    cancelNotRecorded: 'CANCEL konnte gerade nicht erfasst werden, die ausstehende Änderung bleibt also bestehen. Senden Sie CANCEL erneut und sperren Sie den Tresor in der Vaipakam-App, wenn Sie diese Änderung nicht angefordert haben.',
    removalApplied: (list) => `Wie verlangt erhält dieser Chat keine Warnungen mehr für ${list}.`,
    moveApplied: (list) => `Wie verlangt gehen die Warnungen für ${list} jetzt an einen anderen Telegram-Chat. Dieser Chat erhält sie nicht mehr.`,
    removalNow: (list) => `Dieser Chat erhält keine Warnungen mehr für ${list}: Die Wallet hat verlangt, sie zu beenden. Wenn du das nicht warst, hat vielleicht jemand deinen Wallet-Schlüssel: Prüfe die Wallet jetzt in der Vaipakam-App. Mit aktivem Schutzmodus wartet eine solche Änderung, und dieser Chat kann sie abbrechen.`,
    moveNow: (list) => `Die Warnungen für ${list} gehen jetzt an einen anderen Telegram-Chat: Die Wallet hat einen anderen Chat verknüpft. Dieser Chat erhält sie nicht mehr. Wenn du das nicht warst, hat vielleicht jemand deinen Wallet-Schlüssel: Prüfe die Wallet jetzt in der Vaipakam-App. Mit aktivem Schutzmodus wartet eine solche Änderung, und dieser Chat kann sie abbrechen.`,
    addedNow: (list) => `Ein weiterer Telegram-Chat erhält jetzt auch die Warnungen für ${list}. Wenn du ihn nicht verknüpft hast, hat vielleicht jemand deinen Wallet-Schlüssel: Prüfe die Wallet jetzt in der Vaipakam-App.`,
  },
  ja: {
    removalPending: (list, when) =>
      `${list} のアラートをこのチャットに送るのをやめる依頼がありました。保護モードが有効なため、これは ${when} まで待機し、それまでこのチャットはすべてのアラートを受け取ります。心当たりがない場合は CANCEL と返信して止め、今すぐ Vaipakam アプリでボールトをロックしてください。Telegram からのロックを許可している場合は、ここで LOCK を送ることもでき、記録されたかどうかをボットが返信します。`,
    movePending: (list, when) =>
      `${list} のアラートをこのチャットから別の Telegram チャットに移す依頼がありました。保護モードが有効なため、これは ${when} まで待機し、それまでこのチャットはすべてのアラートを受け取ります。心当たりがない場合は CANCEL と返信して止め、今すぐ Vaipakam アプリでボールトをロックしてください。Telegram からのロックを許可している場合は、ここで LOCK を送ることもでき、記録されたかどうかをボットが返信します。`,
    moveIncoming: (list, when) =>
      `このチャットは ${when} から ${list} のアラートを受け取ります。保護モードが有効なため、現在連携しているチャットからアラートを外すには待機が必要で、そのチャットには通知済みで、変更を取り消せます。`,
    moveWaitingForNotice: (list) =>
      `${list} のアラートをこのチャットに移す変更は待機中です。保護モードが有効で、現在連携しているチャットが通知を受け取った時点から待機が始まります。開始したらここでお知らせします。`,
    protectionUnknown:
      '何も変更していません。このウォレットの保護モードが有効かどうかを今は確認できませんでした。Vaipakam アプリで新しい連携コードを取得し、後でもう一度お試しください。',
    cancelDone: (list) =>
      `取り消しました。このチャットは引き続き ${list} のアラートを受け取ります。その変更に心当たりがない場合、誰かがウォレットの鍵を持っている可能性があります。今すぐ Vaipakam アプリでボールトをロックし（Telegram からのロックを許可している場合はここで LOCK を送ることもできます）、そこで確認してください。`,
    cancelNone: 'このチャットには取り消せる保留中の変更はありません。',
    cancelPrivateOnly: 'CANCEL はこのボットとのプライベートチャットでのみ使えます。何も取り消されていません。',
    cancelNotRecorded: '現在 CANCEL を記録できなかったため、保留中の変更は有効なままです。もう一度 CANCEL を送信し、この変更に心当たりがなければ Vaipakam アプリで保管庫をロックしてください。',
    removalApplied: (list) => `ご依頼どおり、このチャットは ${list} のアラートを受け取らなくなりました。`,
    moveApplied: (list) => `ご依頼どおり、${list} のアラートは別の Telegram チャットに届くようになりました。このチャットにはもう届きません。`,
    removalNow: (list) => `このチャットは ${list} のアラートを受け取らなくなりました。ウォレットから停止の依頼がありました。心当たりがない場合、誰かがウォレットの鍵を持っている可能性があります。今すぐ Vaipakam アプリでウォレットを確認してください。保護モードがオンなら、このような変更は待機となり、このチャットから取り消せます。`,
    moveNow: (list) => `${list} のアラートは別の Telegram チャットに届くようになりました。ウォレットが別のチャットを連携しました。このチャットにはもう届きません。心当たりがない場合、誰かがウォレットの鍵を持っている可能性があります。今すぐ Vaipakam アプリでウォレットを確認してください。保護モードがオンなら、このような変更は待機となり、このチャットから取り消せます。`,
    addedNow: (list) => `別の Telegram チャットも ${list} のアラートを受け取るようになりました。心当たりがない場合、誰かがウォレットの鍵を持っている可能性があります。今すぐ Vaipakam アプリでウォレットを確認してください。`,
  },
  zh: {
    removalPending: (list, when) =>
      `有人请求停止向此聊天发送 ${list} 的提醒。保护模式已开启，因此这需要等到 ${when}，在此之前此聊天仍会收到所有提醒。如果不是你提出的，请回复 CANCEL 阻止它，并立即在 Vaipakam 应用中锁定金库。如果你允许通过 Telegram 锁定，也可以在这里发送 LOCK，机器人会回复是否已记录。`,
    movePending: (list, when) =>
      `有人请求把 ${list} 的提醒从此聊天移到另一个 Telegram 聊天。保护模式已开启，因此这需要等到 ${when}，在此之前此聊天仍会收到所有提醒。如果不是你提出的，请回复 CANCEL 阻止它，并立即在 Vaipakam 应用中锁定金库。如果你允许通过 Telegram 锁定，也可以在这里发送 LOCK，机器人会回复是否已记录。`,
    moveIncoming: (list, when) =>
      `此聊天将从 ${when} 起收到 ${list} 的提醒。保护模式已开启，因此从当前关联的聊天移走提醒需要等待，该聊天已收到通知并可以取消此更改。`,
    moveWaitingForNotice: (list) =>
      `把 ${list} 的提醒移到此聊天的更改正在等待：保护模式已开启，等待期从当前关联的聊天收到我们的通知时开始。开始时我们会在这里告诉你。`,
    protectionUnknown: '未做任何更改：目前无法确认此钱包是否开启了保护模式。请在 Vaipakam 应用中获取新的关联码，稍后再试。',
    cancelDone: (list) =>
      `已取消。此聊天继续收到 ${list} 的提醒。如果你没有提出该更改，可能有人掌握了你的钱包密钥：请立即在 Vaipakam 应用中锁定金库（如果你允许通过 Telegram 锁定，也可以在这里发送 LOCK），并在那里检查。`,
    cancelNone: '此聊天没有可取消的待处理更改。',
    cancelPrivateOnly: 'CANCEL 只能在你与此机器人的私聊中使用。未取消任何内容。',
    cancelNotRecorded: '目前无法记录 CANCEL，因此待处理的更改仍然有效。请再次发送 CANCEL；如果你没有请求此更改，请在 Vaipakam 应用中锁定保管库。',
    removalApplied: (list) => `按你的请求，此聊天不再收到 ${list} 的提醒。`,
    moveApplied: (list) => `按你的请求，${list} 的提醒现在发送到另一个 Telegram 聊天。此聊天不再收到。`,
    removalNow: (list) => `此聊天不再收到 ${list} 的提醒：该钱包请求停止发送。如果不是你本人操作，可能有人持有你的钱包密钥：请立即在 Vaipakam 应用中检查该钱包。开启保护模式后，此类更改需要等待，且此聊天可以取消。`,
    moveNow: (list) => `${list} 的提醒现在发送到另一个 Telegram 聊天：该钱包关联了另一个聊天。此聊天不再收到。如果不是你本人操作，可能有人持有你的钱包密钥：请立即在 Vaipakam 应用中检查该钱包。开启保护模式后，此类更改需要等待，且此聊天可以取消。`,
    addedNow: (list) => `另一个 Telegram 聊天现在也会收到 ${list} 的提醒。如果不是你关联的，可能有人持有你的钱包密钥：请立即在 Vaipakam 应用中检查该钱包。`,
  },
  ko: {
    removalPending: (list, when) =>
      `${list}의 알림을 이 채팅으로 보내지 않도록 요청이 있었습니다. 보호 모드가 켜져 있어 ${when}까지 기다리며, 그때까지 이 채팅은 모든 알림을 계속 받습니다. 직접 요청하지 않았다면 CANCEL로 답장해 중지하고, 지금 Vaipakam 앱에서 볼트를 잠그세요. Telegram 잠금을 허용했다면 여기서 LOCK을 보내도 되며, 봇이 기록 여부를 답장합니다.`,
    movePending: (list, when) =>
      `${list}의 알림을 이 채팅에서 다른 Telegram 채팅으로 옮기도록 요청이 있었습니다. 보호 모드가 켜져 있어 ${when}까지 기다리며, 그때까지 이 채팅은 모든 알림을 계속 받습니다. 직접 요청하지 않았다면 CANCEL로 답장해 중지하고, 지금 Vaipakam 앱에서 볼트를 잠그세요. Telegram 잠금을 허용했다면 여기서 LOCK을 보내도 되며, 봇이 기록 여부를 답장합니다.`,
    moveIncoming: (list, when) =>
      `이 채팅은 ${when}부터 ${list}의 알림을 받습니다. 보호 모드가 켜져 있어 지금 연결된 채팅에서 알림을 옮기려면 기다려야 하며, 그 채팅에는 알림이 갔고 변경을 취소할 수 있습니다.`,
    moveWaitingForNotice: (list) =>
      `${list}의 알림을 이 채팅으로 옮기는 변경이 대기 중입니다. 보호 모드가 켜져 있으며, 지금 연결된 채팅이 알림을 받은 때부터 대기가 시작됩니다. 시작되면 여기서 알려 드립니다.`,
    protectionUnknown:
      '아무것도 바뀌지 않았습니다. 지금은 이 지갑에 보호 모드가 켜져 있는지 확인할 수 없었습니다. Vaipakam 앱에서 새 연결 코드를 받아 나중에 다시 시도하세요.',
    cancelDone: (list) =>
      `취소했습니다. 이 채팅은 계속 ${list}의 알림을 받습니다. 그 변경을 요청하지 않았다면 누군가 지갑 키를 가지고 있을 수 있습니다. 지금 Vaipakam 앱에서 볼트를 잠그고(Telegram 잠금을 허용했다면 여기서 LOCK을 보내도 됩니다) 거기서 확인하세요.`,
    cancelNone: '이 채팅에는 취소할 대기 중인 변경이 없습니다.',
    cancelPrivateOnly: 'CANCEL은 이 봇과의 개인 채팅에서만 작동합니다. 아무것도 취소되지 않았습니다.',
    cancelNotRecorded: '지금은 CANCEL을 기록할 수 없어 대기 중인 변경이 그대로 유지됩니다. CANCEL을 다시 보내고, 이 변경을 요청하지 않았다면 Vaipakam 앱에서 금고를 잠그세요.',
    removalApplied: (list) => `요청하신 대로 이 채팅은 더 이상 ${list}의 알림을 받지 않습니다.`,
    moveApplied: (list) => `요청하신 대로 ${list}의 알림은 이제 다른 Telegram 채팅으로 갑니다. 이 채팅은 더 이상 받지 않습니다.`,
    removalNow: (list) => `이 채팅은 더 이상 ${list}의 알림을 받지 않습니다. 지갑에서 중지를 요청했습니다. 직접 요청하지 않았다면 누군가 지갑 키를 가지고 있을 수 있습니다. 지금 Vaipakam 앱에서 지갑을 확인하세요. 보호 모드가 켜져 있으면 이런 변경은 대기하며 이 채팅에서 취소할 수 있습니다.`,
    moveNow: (list) => `${list}의 알림은 이제 다른 Telegram 채팅으로 갑니다. 지갑이 다른 채팅을 연결했습니다. 이 채팅은 더 이상 받지 않습니다. 직접 요청하지 않았다면 누군가 지갑 키를 가지고 있을 수 있습니다. 지금 Vaipakam 앱에서 지갑을 확인하세요. 보호 모드가 켜져 있으면 이런 변경은 대기하며 이 채팅에서 취소할 수 있습니다.`,
    addedNow: (list) => `다른 Telegram 채팅도 이제 ${list}의 알림을 받습니다. 직접 연결하지 않았다면 누군가 지갑 키를 가지고 있을 수 있습니다. 지금 Vaipakam 앱에서 지갑을 확인하세요.`,
  },
  hi: {
    removalPending: (list, when) =>
      `किसी ने ${list} के अलर्ट इस चैट पर भेजना बंद करने को कहा है। सुरक्षित मोड चालू है, इसलिए यह ${when} तक रुका रहेगा, और तब तक इस चैट को हर अलर्ट मिलता रहेगा। अगर यह आपने नहीं माँगा, तो रोकने के लिए CANCEL लिखकर जवाब दें, और अभी Vaipakam ऐप में वॉल्ट लॉक करें। अगर आपने Telegram से लॉक करने की अनुमति दी है तो यहाँ LOCK भेजना भी काम करता है; बॉट बताता है कि वह दर्ज हुआ या नहीं।`,
    movePending: (list, when) =>
      `किसी ने ${list} के अलर्ट इस चैट से किसी दूसरे Telegram चैट पर ले जाने को कहा है। सुरक्षित मोड चालू है, इसलिए यह ${when} तक रुका रहेगा, और तब तक इस चैट को हर अलर्ट मिलता रहेगा। अगर यह आपने नहीं माँगा, तो रोकने के लिए CANCEL लिखकर जवाब दें, और अभी Vaipakam ऐप में वॉल्ट लॉक करें। अगर आपने Telegram से लॉक करने की अनुमति दी है तो यहाँ LOCK भेजना भी काम करता है; बॉट बताता है कि वह दर्ज हुआ या नहीं।`,
    moveIncoming: (list, when) =>
      `इस चैट को ${when} से ${list} के अलर्ट मिलने लगेंगे। सुरक्षित मोड चालू है, इसलिए अभी जुड़े चैट से अलर्ट हटाने में प्रतीक्षा होती है, और उस चैट को बता दिया गया है और वह बदलाव रद्द कर सकता है।`,
    moveWaitingForNotice: (list) =>
      `${list} के अलर्ट इस चैट पर लाने का बदलाव प्रतीक्षा में है: सुरक्षित मोड चालू है, और प्रतीक्षा तब शुरू होती है जब अभी जुड़ी चैट को हमारी सूचना मिल जाए। शुरू होने पर हम यहीं बताएँगे।`,
    protectionUnknown:
      'कुछ नहीं बदला गया: हम अभी जाँच नहीं पाए कि इस वॉलेट में सुरक्षित मोड चालू है या नहीं। Vaipakam ऐप से नया लिंक कोड लें और बाद में फिर कोशिश करें।',
    cancelDone: (list) =>
      `रद्द कर दिया गया। इस चैट को ${list} के अलर्ट मिलते रहेंगे। अगर वह बदलाव आपने नहीं माँगा था, तो हो सकता है किसी के पास आपकी वॉलेट कुंजी हो: अभी Vaipakam ऐप में वॉल्ट लॉक करें (अगर आपने Telegram से लॉक करने की अनुमति दी है तो यहाँ LOCK भेजना भी काम करता है) और वहीं जाँचें।`,
    cancelNone: 'इस चैट के लिए रद्द करने को कोई लंबित बदलाव नहीं है।',
    cancelPrivateOnly: 'CANCEL केवल इस बॉट के साथ आपकी निजी चैट में काम करता है। कुछ भी रद्द नहीं हुआ।',
    cancelNotRecorded: 'CANCEL अभी दर्ज नहीं हो सका, इसलिए लंबित बदलाव अब भी बना हुआ है। CANCEL फिर से भेजें, और अगर आपने यह बदलाव नहीं माँगा था तो Vaipakam ऐप में वॉल्ट लॉक करें।',
    removalApplied: (list) => `आपके अनुरोध के अनुसार, इस चैट को अब ${list} के अलर्ट नहीं मिलेंगे।`,
    moveApplied: (list) => `आपके अनुरोध के अनुसार, ${list} के अलर्ट अब किसी दूसरे Telegram चैट पर जाते हैं। इस चैट को अब वे नहीं मिलेंगे।`,
    removalNow: (list) => `इस चैट को अब ${list} के अलर्ट नहीं मिलेंगे: वॉलेट ने उन्हें रोकने को कहा। अगर यह आपने नहीं किया, तो किसी के पास आपकी वॉलेट की कुंजी हो सकती है: अभी Vaipakam ऐप में वॉलेट जांचें। संरक्षित मोड चालू होने पर ऐसा बदलाव प्रतीक्षा करता है और यह चैट उसे रद्द कर सकती है।`,
    moveNow: (list) => `${list} के अलर्ट अब किसी दूसरे Telegram चैट पर जाते हैं: वॉलेट ने दूसरी चैट जोड़ी। इस चैट को अब वे नहीं मिलेंगे। अगर यह आपने नहीं किया, तो किसी के पास आपकी वॉलेट की कुंजी हो सकती है: अभी Vaipakam ऐप में वॉलेट जांचें। संरक्षित मोड चालू होने पर ऐसा बदलाव प्रतीक्षा करता है और यह चैट उसे रद्द कर सकती है।`,
    addedNow: (list) => `अब एक और Telegram चैट को भी ${list} के अलर्ट मिलते हैं। अगर आपने इसे नहीं जोड़ा, तो किसी के पास आपकी वॉलेट की कुंजी हो सकती है: अभी Vaipakam ऐप में वॉलेट जांचें।`,
  },
  ta: {
    removalPending: (list, when) =>
      `${list} க்கான எச்சரிக்கைகளை இந்த அரட்டைக்கு அனுப்புவதை நிறுத்தும்படி யாரோ கேட்டுள்ளனர். பாதுகாப்பு முறை இயக்கத்தில் உள்ளதால், இது ${when} வரை காத்திருக்கும், அதுவரை இந்த அரட்டை எல்லா எச்சரிக்கைகளையும் பெறும். இதை நீங்கள் கேட்கவில்லை என்றால், நிறுத்த CANCEL என்று பதிலளியுங்கள், இப்போதே Vaipakam செயலியில் பெட்டகத்தைப் பூட்டுங்கள். Telegram மூலம் பூட்ட நீங்கள் அனுமதித்திருந்தால் இங்கே LOCK அனுப்புவதும் வேலை செய்யும்; அது பதிவானதா என்று பாட் பதிலளிக்கும்.`,
    movePending: (list, when) =>
      `${list} க்கான எச்சரிக்கைகளை இந்த அரட்டையிலிருந்து வேறு Telegram அரட்டைக்கு மாற்றும்படி யாரோ கேட்டுள்ளனர். பாதுகாப்பு முறை இயக்கத்தில் உள்ளதால், இது ${when} வரை காத்திருக்கும், அதுவரை இந்த அரட்டை எல்லா எச்சரிக்கைகளையும் பெறும். இதை நீங்கள் கேட்கவில்லை என்றால், நிறுத்த CANCEL என்று பதிலளியுங்கள், இப்போதே Vaipakam செயலியில் பெட்டகத்தைப் பூட்டுங்கள். Telegram மூலம் பூட்ட நீங்கள் அனுமதித்திருந்தால் இங்கே LOCK அனுப்புவதும் வேலை செய்யும்; அது பதிவானதா என்று பாட் பதிலளிக்கும்.`,
    moveIncoming: (list, when) =>
      `இந்த அரட்டை ${when} முதல் ${list} க்கான எச்சரிக்கைகளைப் பெறும். பாதுகாப்பு முறை இயக்கத்தில் உள்ளதால், இப்போது இணைக்கப்பட்ட அரட்டையிலிருந்து எச்சரிக்கைகளை மாற்றுவது காத்திருக்கும்; அந்த அரட்டைக்குத் தெரிவிக்கப்பட்டுள்ளது, அது இந்த மாற்றத்தை ரத்து செய்யலாம்.`,
    moveWaitingForNotice: (list) =>
      `${list} க்கான எச்சரிக்கைகளை இந்த அரட்டைக்கு மாற்றுவது காத்திருப்பில் உள்ளது: பாதுகாப்பு முறை இயக்கத்தில் உள்ளது, இப்போது இணைக்கப்பட்ட அரட்டை எங்கள் அறிவிப்பைப் பெற்றதும் காத்திருப்பு தொடங்கும். அது தொடங்கும்போது இங்கே சொல்வோம்.`,
    protectionUnknown:
      'எதுவும் மாற்றப்படவில்லை: இந்த வாலெட்டில் பாதுகாப்பு முறை இயக்கத்தில் உள்ளதா என்பதை இப்போது சரிபார்க்க முடியவில்லை. Vaipakam செயலியில் புதிய இணைப்புக் குறியீட்டைப் பெற்று பிறகு மீண்டும் முயலுங்கள்.',
    cancelDone: (list) =>
      `ரத்து செய்யப்பட்டது. இந்த அரட்டை ${list} க்கான எச்சரிக்கைகளைத் தொடர்ந்து பெறும். அந்த மாற்றத்தை நீங்கள் கேட்கவில்லை என்றால், உங்கள் வாலெட் சாவி வேறொருவரிடம் இருக்கலாம்: இப்போதே Vaipakam செயலியில் பெட்டகத்தைப் பூட்டி (Telegram மூலம் பூட்ட அனுமதித்திருந்தால் இங்கே LOCK அனுப்புவதும் வேலை செய்யும்) அங்கே சரிபாருங்கள்.`,
    cancelNone: 'இந்த அரட்டைக்கு ரத்து செய்ய நிலுவையில் உள்ள மாற்றம் எதுவும் இல்லை.',
    cancelPrivateOnly: 'CANCEL இந்த பாட்டுடனான உங்கள் தனிப்பட்ட அரட்டையில் மட்டுமே வேலை செய்யும். எதுவும் ரத்து செய்யப்படவில்லை.',
    cancelNotRecorded: 'இப்போது CANCEL ஐப் பதிவு செய்ய முடியவில்லை, எனவே நிலுவையில் உள்ள மாற்றம் தொடர்கிறது. CANCEL ஐ மீண்டும் அனுப்புங்கள்; இந்த மாற்றத்தை நீங்கள் கேட்கவில்லை என்றால் Vaipakam செயலியில் பெட்டகத்தைப் பூட்டுங்கள்.',
    removalApplied: (list) => `கேட்டபடி, இந்த அரட்டை இனி ${list} க்கான எச்சரிக்கைகளைப் பெறாது.`,
    moveApplied: (list) => `கேட்டபடி, ${list} க்கான எச்சரிக்கைகள் இப்போது வேறு Telegram அரட்டைக்குச் செல்கின்றன. இந்த அரட்டை இனி அவற்றைப் பெறாது.`,
    removalNow: (list) => `இந்த அரட்டை இனி ${list} க்கான எச்சரிக்கைகளைப் பெறாது: வாலட் அவற்றை நிறுத்தக் கேட்டது. இதை நீங்கள் கேட்கவில்லை என்றால், யாரோ உங்கள் வாலட் சாவியை வைத்திருக்கலாம்: இப்போதே Vaipakam செயலியில் வாலட்டைச் சரிபார்க்கவும். பாதுகாப்பு முறை இயக்கத்தில் இருந்தால், இதுபோன்ற மாற்றம் காத்திருக்கும், இந்த அரட்டை அதை ரத்து செய்யலாம்.`,
    moveNow: (list) => `${list} க்கான எச்சரிக்கைகள் இப்போது வேறு Telegram அரட்டைக்குச் செல்கின்றன: வாலட் வேறு அரட்டையை இணைத்தது. இந்த அரட்டை இனி அவற்றைப் பெறாது. இதை நீங்கள் கேட்கவில்லை என்றால், யாரோ உங்கள் வாலட் சாவியை வைத்திருக்கலாம்: இப்போதே Vaipakam செயலியில் வாலட்டைச் சரிபார்க்கவும். பாதுகாப்பு முறை இயக்கத்தில் இருந்தால், இதுபோன்ற மாற்றம் காத்திருக்கும், இந்த அரட்டை அதை ரத்து செய்யலாம்.`,
    addedNow: (list) => `இப்போது மற்றொரு Telegram அரட்டையும் ${list} க்கான எச்சரிக்கைகளைப் பெறுகிறது. இதை நீங்கள் இணைக்கவில்லை என்றால், யாரோ உங்கள் வாலட் சாவியை வைத்திருக்கலாம்: இப்போதே Vaipakam செயலியில் வாலட்டைச் சரிபார்க்கவும்.`,
  },
  ar: {
    removalPending: (list, when) =>
      `طلب أحدهم إيقاف إرسال التنبيهات إلى هذه المحادثة لـ ${list}. الوضع المحمي مفعّل، لذا ينتظر ذلك حتى ${when}، وتستمر هذه المحادثة في تلقي كل التنبيهات حتى ذلك الحين. إن لم تطلب ذلك، فأرسل CANCEL لإيقافه، واقفل الخزنة الآن من تطبيق Vaipakam. يعمل إرسال LOCK هنا أيضًا إن سمحت بالقفل عبر Telegram؛ ويرد البوت بما إذا سُجّل الطلب.`,
    movePending: (list, when) =>
      `طلب أحدهم نقل تنبيهات ${list} من هذه المحادثة إلى محادثة Telegram أخرى. الوضع المحمي مفعّل، لذا ينتظر ذلك حتى ${when}، وتستمر هذه المحادثة في تلقي كل التنبيهات حتى ذلك الحين. إن لم تطلب ذلك، فأرسل CANCEL لإيقافه، واقفل الخزنة الآن من تطبيق Vaipakam. يعمل إرسال LOCK هنا أيضًا إن سمحت بالقفل عبر Telegram؛ ويرد البوت بما إذا سُجّل الطلب.`,
    moveIncoming: (list, when) =>
      `ستبدأ هذه المحادثة بتلقي تنبيهات ${list} في ${when}. الوضع المحمي مفعّل، لذا ينتظر نقل التنبيهات من المحادثة المرتبطة الآن، وقد أُبلغت تلك المحادثة ويمكنها إلغاء النقل.`,
    moveWaitingForNotice: (list) =>
      `نقل تنبيهات ${list} إلى هذه المحادثة قيد الانتظار: الوضع المحمي مفعّل، وتبدأ مدة الانتظار عندما تتلقى المحادثة المرتبطة الآن إشعارنا. سنخبرك هنا عندما تبدأ.`,
    protectionUnknown:
      'لم يتغير شيء: تعذّر علينا الآن التحقق مما إذا كان الوضع المحمي مفعّلاً لهذه المحفظة. احصل على رمز ربط جديد من تطبيق Vaipakam وحاول مرة أخرى لاحقًا.',
    cancelDone: (list) =>
      `تم الإلغاء. تستمر هذه المحادثة في تلقي تنبيهات ${list}. إن لم تطلب ذلك التغيير، فقد يملك أحدهم مفتاح محفظتك: اقفل الخزنة الآن من تطبيق Vaipakam (يعمل إرسال LOCK هنا أيضًا إن سمحت بالقفل عبر Telegram) وتحقق منها هناك.`,
    cancelNone: 'لا يوجد تغيير معلّق لإلغائه لهذه المحادثة.',
    cancelPrivateOnly: 'يعمل CANCEL فقط في محادثتك الخاصة مع هذا البوت. لم يُلغَ أي شيء.',
    cancelNotRecorded: 'تعذّر تسجيل CANCEL الآن، لذا ما زال التغيير المعلّق قائمًا. أرسل CANCEL مرة أخرى، وأقفل الخزنة في تطبيق Vaipakam إن لم تكن قد طلبت هذا التغيير.',
    removalApplied: (list) => `كما طُلب، لم تعد هذه المحادثة تتلقى تنبيهات ${list}.`,
    moveApplied: (list) => `كما طُلب، تذهب تنبيهات ${list} الآن إلى محادثة Telegram أخرى. لم تعد هذه المحادثة تتلقاها.`,
    removalNow: (list) => `لم تعد هذه المحادثة تتلقى تنبيهات ${list}: طلبت المحفظة إيقافها. إن لم تطلب ذلك، فقد يملك أحدهم مفتاح محفظتك: تحقق من المحفظة الآن في تطبيق Vaipakam. عند تفعيل الوضع المحمي ينتظر تغيير كهذا ويمكن لهذه المحادثة إلغاؤه.`,
    moveNow: (list) => `تذهب تنبيهات ${list} الآن إلى محادثة Telegram أخرى: ربطت المحفظة محادثة أخرى. لم تعد هذه المحادثة تتلقاها. إن لم تطلب ذلك، فقد يملك أحدهم مفتاح محفظتك: تحقق من المحفظة الآن في تطبيق Vaipakam. عند تفعيل الوضع المحمي ينتظر تغيير كهذا ويمكن لهذه المحادثة إلغاؤه.`,
    addedNow: (list) => `أصبحت محادثة Telegram أخرى تتلقى أيضًا تنبيهات ${list}. إن لم تربطها أنت، فقد يملك أحدهم مفتاح محفظتك: تحقق من المحفظة الآن في تطبيق Vaipakam.`,
  },
};


/** #3246 — notices about a pending or applied removal of an alert chat. */
export const channelCopy = {
  removalPending: (locale: string | null | undefined, entries: readonly Entry[], when: string) =>
    CHANNEL_CAT[resolveLocale(locale)].removalPending(entryList(locale, entries), when),
  movePending: (locale: string | null | undefined, entries: readonly Entry[], when: string) =>
    CHANNEL_CAT[resolveLocale(locale)].movePending(entryList(locale, entries), when),
  moveIncoming: (locale: string | null | undefined, entries: readonly Entry[], when: string) =>
    CHANNEL_CAT[resolveLocale(locale)].moveIncoming(entryList(locale, entries), when),
  moveWaitingForNotice: (locale: string | null | undefined, entries: readonly Entry[]) =>
    CHANNEL_CAT[resolveLocale(locale)].moveWaitingForNotice(entryList(locale, entries)),
  protectionUnknown: (locale: string | null | undefined) => CHANNEL_CAT[resolveLocale(locale)].protectionUnknown,
  cancelDone: (locale: string | null | undefined, entries: readonly Entry[]) =>
    CHANNEL_CAT[resolveLocale(locale)].cancelDone(entryList(locale, entries)),
  cancelNone: (locale: string | null | undefined) => CHANNEL_CAT[resolveLocale(locale)].cancelNone,
  cancelPrivateOnly: (locale: string | null | undefined) => CHANNEL_CAT[resolveLocale(locale)].cancelPrivateOnly,
  cancelNotRecorded: (locale: string | null | undefined) => CHANNEL_CAT[resolveLocale(locale)].cancelNotRecorded,
  removalApplied: (locale: string | null | undefined, entries: readonly Entry[]) =>
    CHANNEL_CAT[resolveLocale(locale)].removalApplied(entryList(locale, entries)),
  moveApplied: (locale: string | null | undefined, entries: readonly Entry[]) =>
    CHANNEL_CAT[resolveLocale(locale)].moveApplied(entryList(locale, entries)),
  removalNow: (locale: string | null | undefined, entries: readonly Entry[]) =>
    CHANNEL_CAT[resolveLocale(locale)].removalNow(entryList(locale, entries)),
  moveNow: (locale: string | null | undefined, entries: readonly Entry[]) =>
    CHANNEL_CAT[resolveLocale(locale)].moveNow(entryList(locale, entries)),
  addedNow: (locale: string | null | undefined, entries: readonly Entry[]) =>
    CHANNEL_CAT[resolveLocale(locale)].addedNow(entryList(locale, entries)),
};

// ─── #3346 — the alert phrase ─────────────────────────────────────────────
//
// The phrase the owner chose leads every message the bot sends about the
// wallet, so a message without it is not ours. `list` names wallet-and-chain
// entries, as the channel notices do.

type PhraseCatalogue = {
  /** The first line of a message: the phrase (or phrases, when one chat
   *  gets alerts for wallets with different phrases), already quoted. */
  phraseLine: (quoted: string) => string;
  /** To each private chat linked for `list`: the phrase now in force. */
  phraseSet: (list: string, quoted: string) => string;
  /** To each private chat linked for `list`: the phrase was removed. */
  phraseRemoved: (list: string) => string;
};

/** What to do if the owner did not make the change; the second form for a
 *  protected account, which can be locked. */
const CHECK: Record<Locale, readonly [string, string]> = {
  en: [
    'If you did not do this, someone may hold your wallet key: check the wallet in the Vaipakam app now.',
    'If you did not do this, someone may hold your wallet key: lock the vault now in the Vaipakam app, then check it there.',
  ],
  es: [
    'Si no lo hiciste tú, alguien podría tener la clave de tu billetera: revísala ahora en la app de Vaipakam.',
    'Si no lo hiciste tú, alguien podría tener la clave de tu billetera: bloquea la bóveda ahora en la app de Vaipakam y revísala allí.',
  ],
  fr: [
    "Si ce n'est pas vous, quelqu'un détient peut-être la clé de votre portefeuille : vérifiez-le maintenant dans l'app Vaipakam.",
    "Si ce n'est pas vous, quelqu'un détient peut-être la clé de votre portefeuille : verrouillez le coffre maintenant dans l'app Vaipakam, puis vérifiez-le.",
  ],
  de: [
    'Wenn du das nicht warst, hat vielleicht jemand deinen Wallet-Schlüssel: Prüfe die Wallet jetzt in der Vaipakam-App.',
    'Wenn du das nicht warst, hat vielleicht jemand deinen Wallet-Schlüssel: Sperre den Tresor jetzt in der Vaipakam-App und prüfe ihn dort.',
  ],
  ja: [
    '心当たりがない場合、誰かがウォレットの鍵を持っている可能性があります。今すぐ Vaipakam アプリでウォレットを確認してください。',
    '心当たりがない場合、誰かがウォレットの鍵を持っている可能性があります。今すぐ Vaipakam アプリでボールトをロックし、そこで確認してください。',
  ],
  zh: [
    '如果不是你本人操作，可能有人持有你的钱包密钥：请立即在 Vaipakam 应用中检查该钱包。',
    '如果不是你本人操作，可能有人持有你的钱包密钥：请立即在 Vaipakam 应用中锁定金库，然后在那里检查。',
  ],
  ko: [
    '직접 하지 않았다면 누군가 지갑 키를 가지고 있을 수 있습니다. 지금 Vaipakam 앱에서 지갑을 확인하세요.',
    '직접 하지 않았다면 누군가 지갑 키를 가지고 있을 수 있습니다. 지금 Vaipakam 앱에서 볼트를 잠그고 그곳에서 확인하세요.',
  ],
  hi: [
    'अगर यह आपने नहीं किया, तो किसी के पास आपकी वॉलेट की कुंजी हो सकती है: अभी Vaipakam ऐप में वॉलेट जांचें।',
    'अगर यह आपने नहीं किया, तो किसी के पास आपकी वॉलेट की कुंजी हो सकती है: अभी Vaipakam ऐप में वॉल्ट लॉक करें, फिर वहीं जांचें।',
  ],
  ta: [
    'இதை நீங்கள் செய்யவில்லை என்றால், யாரோ உங்கள் வாலட் சாவியை வைத்திருக்கலாம்: இப்போதே Vaipakam செயலியில் வாலட்டைச் சரிபார்க்கவும்.',
    'இதை நீங்கள் செய்யவில்லை என்றால், யாரோ உங்கள் வாலட் சாவியை வைத்திருக்கலாம்: இப்போதே Vaipakam செயலியில் பெட்டகத்தைப் பூட்டி, அங்கே சரிபார்க்கவும்.',
  ],
  ar: [
    'إن لم تفعل ذلك، فقد يملك أحدهم مفتاح محفظتك: تحقق من المحفظة الآن في تطبيق Vaipakam.',
    'إن لم تفعل ذلك، فقد يملك أحدهم مفتاح محفظتك: اقفل الخزنة الآن في تطبيق Vaipakam، ثم تحقق منها هناك.',
  ],
};

const PHRASE_CAT: Record<Locale, PhraseCatalogue> = {
  en: {
    phraseLine: (q) => `Your alert phrase: ${q}`,
    phraseSet: (list, q) => `The alert phrase for ${list} is now ${q}. Our alerts for it lead with it from now on.`,
    phraseRemoved: (list) => `The alert phrase for ${list} was removed, so our alerts for it no longer lead with a phrase.`,
  },
  es: {
    phraseLine: (q) => `Tu frase de alerta: ${q}`,
    phraseSet: (list, q) => `La frase de alerta de ${list} ahora es ${q}. Desde ahora nuestras alertas empiezan con ella.`,
    phraseRemoved: (list) => `Se quitó la frase de alerta de ${list}, así que nuestras alertas ya no empiezan con una frase.`,
  },
  fr: {
    phraseLine: (q) => `Votre phrase d'alerte : ${q}`,
    phraseSet: (list, q) => `La phrase d'alerte de ${list} est désormais ${q}. Nos alertes commencent par elle à partir de maintenant.`,
    phraseRemoved: (list) => `La phrase d'alerte de ${list} a été supprimée : nos alertes ne commencent plus par une phrase.`,
  },
  de: {
    phraseLine: (q) => `Deine Warnphrase: ${q}`,
    phraseSet: (list, q) => `Die Warnphrase für ${list} ist jetzt ${q}. Unsere Warnungen dafür beginnen ab jetzt damit.`,
    phraseRemoved: (list) => `Die Warnphrase für ${list} wurde entfernt, unsere Warnungen dafür beginnen also nicht mehr mit einer Phrase.`,
  },
  ja: {
    phraseLine: (q) => `あなたのアラートフレーズ: ${q}`,
    phraseSet: (list, q) => `${list} のアラートフレーズは ${q} になりました。今後、当社のアラートはこのフレーズで始まります。`,
    phraseRemoved: (list) => `${list} のアラートフレーズが削除されました。当社のアラートはフレーズで始まらなくなります。`,
  },
  zh: {
    phraseLine: (q) => `你的提醒短语：${q}`,
    phraseSet: (list, q) => `${list} 的提醒短语现在是 ${q}。今后我们的提醒将以它开头。`,
    phraseRemoved: (list) => `${list} 的提醒短语已移除，我们的提醒将不再以短语开头。`,
  },
  ko: {
    phraseLine: (q) => `내 알림 문구: ${q}`,
    phraseSet: (list, q) => `${list}의 알림 문구는 이제 ${q}입니다. 이제부터 저희 알림은 이 문구로 시작합니다.`,
    phraseRemoved: (list) => `${list}의 알림 문구가 삭제되어 저희 알림은 더 이상 문구로 시작하지 않습니다.`,
  },
  hi: {
    phraseLine: (q) => `आपका अलर्ट वाक्यांश: ${q}`,
    phraseSet: (list, q) => `${list} का अलर्ट वाक्यांश अब ${q} है। अब से हमारे अलर्ट इसी से शुरू होंगे।`,
    phraseRemoved: (list) => `${list} का अलर्ट वाक्यांश हटा दिया गया, इसलिए हमारे अलर्ट अब किसी वाक्यांश से शुरू नहीं होंगे।`,
  },
  ta: {
    phraseLine: (q) => `உங்கள் எச்சரிக்கை சொற்றொடர்: ${q}`,
    phraseSet: (list, q) => `${list} க்கான எச்சரிக்கை சொற்றொடர் இப்போது ${q}. இனி எங்கள் எச்சரிக்கைகள் இதனுடன் தொடங்கும்.`,
    phraseRemoved: (list) => `${list} க்கான எச்சரிக்கை சொற்றொடர் நீக்கப்பட்டது, எனவே எங்கள் எச்சரிக்கைகள் இனி சொற்றொடருடன் தொடங்காது.`,
  },
  ar: {
    phraseLine: (q) => `عبارة التنبيه الخاصة بك: ${q}`,
    phraseSet: (list, q) => `عبارة التنبيه لـ ${list} الآن هي ${q}. من الآن تبدأ تنبيهاتنا بها.`,
    phraseRemoved: (list) => `أُزيلت عبارة التنبيه لـ ${list}، لذا لم تعد تنبيهاتنا تبدأ بعبارة.`,
  },
};

/** A mark as it appears in a message: the marker (#4888), when one was
 *  picked, then the phrase in guillemets, so where the phrase starts and
 *  ends is plain. */
const quote = (m: AlertMark): string => {
  const emoji = alertMarkerEmoji(m.marker);
  return emoji === null ? `«${m.phrase}»` : `${emoji} «${m.phrase}»`;
};

/** #3346 — the phrase line and the phrase notices. */
export const phraseCopy = {
  /** `text` led by the phrase line, in its one fixed place: the first line.
   *  `marks` are what the chat was told for each wallet the message is for
   *  (the phrase and its marker); unchanged when none. */
  mark: (locale: string | null | undefined, marks: readonly (AlertMark | null)[], text: string): string => {
    const distinct = [...new Map(marks.filter((m): m is AlertMark => m !== null).map((m) => [markKeyOf(m), m])).values()];
    if (distinct.length === 0) return text;
    return `${PHRASE_CAT[resolveLocale(locale)].phraseLine(distinct.map(quote).join(' · '))}\n\n${text}`;
  },
  /** The notice of a change: `mark` now in force (null: removed), with
   *  what to do if the owner did not make it (`protectedAccount`: lock). */
  changed: (locale: string | null | undefined, entries: readonly Entry[], mark: AlertMark | null, protectedAccount: boolean): string => {
    const l = resolveLocale(locale);
    const list = entryList(locale, entries);
    const body = mark === null ? PHRASE_CAT[l].phraseRemoved(list) : PHRASE_CAT[l].phraseSet(list, quote(mark));
    return `${body} ${CHECK[l][protectedAccount ? 1 : 0]}`;
  },
};

/**
 * #3346 — the Push notice when a wallet's Telegram alert chat changes. It
 * names the network and nothing else: no phrase, no chat, and the only link
 * the notification carries is the app's own origin.
 */
const CHAT_CHANGED_PUSH: Record<Locale, { title: string; body: (network: string) => string }> = {
  en: { title: 'Telegram alert chat changed', body: (n) => `The Telegram chat that gets this wallet's alerts on ${n} changed. If you did not do this, check the wallet in the Vaipakam app now.` },
  es: { title: 'Cambió el chat de alertas de Telegram', body: (n) => `Cambió el chat de Telegram que recibe las alertas de esta billetera en ${n}. Si no fuiste tú, revisa la billetera ahora en la app de Vaipakam.` },
  fr: { title: 'Chat d’alertes Telegram modifié', body: (n) => `Le chat Telegram qui reçoit les alertes de ce portefeuille sur ${n} a changé. Si ce n'est pas vous, vérifiez le portefeuille maintenant dans l'app Vaipakam.` },
  de: { title: 'Telegram-Warnchat geändert', body: (n) => `Der Telegram-Chat, der die Warnungen dieser Wallet auf ${n} erhält, hat sich geändert. Wenn du das nicht warst, prüfe die Wallet jetzt in der Vaipakam-App.` },
  ja: { title: 'Telegram のアラート先チャットが変更されました', body: (n) => `${n} でこのウォレットのアラートを受け取る Telegram チャットが変更されました。心当たりがない場合は、今すぐ Vaipakam アプリでウォレットを確認してください。` },
  zh: { title: 'Telegram 提醒聊天已更改', body: (n) => `在 ${n} 上接收此钱包提醒的 Telegram 聊天已更改。如果不是你操作的，请立即在 Vaipakam 应用中检查该钱包。` },
  ko: { title: 'Telegram 알림 채팅이 변경됨', body: (n) => `${n}에서 이 지갑의 알림을 받는 Telegram 채팅이 변경되었습니다. 직접 하지 않았다면 지금 Vaipakam 앱에서 지갑을 확인하세요.` },
  hi: { title: 'Telegram अलर्ट चैट बदली', body: (n) => `${n} पर इस वॉलेट के अलर्ट पाने वाली Telegram चैट बदल गई है। अगर यह आपने नहीं किया, तो अभी Vaipakam ऐप में वॉलेट जांचें।` },
  ta: { title: 'Telegram எச்சரிக்கை அரட்டை மாறியது', body: (n) => `${n} இல் இந்த வாலட்டின் எச்சரிக்கைகளைப் பெறும் Telegram அரட்டை மாறியுள்ளது. இதை நீங்கள் செய்யவில்லை என்றால், இப்போதே Vaipakam செயலியில் வாலட்டைச் சரிபார்க்கவும்.` },
  ar: { title: 'تغيّرت محادثة تنبيهات Telegram', body: (n) => `تغيّرت محادثة Telegram التي تتلقى تنبيهات هذه المحفظة على ${n}. إن لم تفعل ذلك أنت، فتحقق من المحفظة الآن في تطبيق Vaipakam.` },
};

/** The Push title and body for a changed Telegram alert chat on `network`. */
export function chatChangedPush(locale: string | null | undefined, network: string): { title: string; body: string } {
  const c = CHAT_CHANGED_PUSH[resolveLocale(locale)];
  return { title: c.title, body: c.body(network) };
}

// ─── Alert-settings changes ─────────────────────────────────────────

interface SettingsCatalogue {
  /** Each part of the settings, as something the owner gets less of. */
  parts: Record<AlertSettingPart, string>;
  /** To the chat: `changes` wait until `when`. */
  pending: (list: string, changes: string, when: string) => string;
  /** To the chat: the wait is over and `changes` are in force. */
  applied: (list: string, changes: string) => string;
  /** To the chat of an account without protected mode: in force at once. */
  now: (list: string, changes: string) => string;
  /** Reply to CANCEL that stopped the changes for `list`. */
  cancelDone: (list: string) => string;
  pushPendingTitle: string;
  pushPending: (network: string, changes: string, when: string) => string;
  pushAppliedTitle: string;
  pushApplied: (network: string, changes: string) => string;
}

const SETTINGS_CAT: Record<Locale, SettingsCatalogue> = {
  en: {
    parts: {
      'health-levels': 'health warnings only at lower levels',
      'due-date-reminders': 'due-date reminders off',
      'vault-outflow': 'alerts when something leaves the vault off',
      'vault-outflow-default': 'alerts when something leaves the vault only while protected mode is on',
      push: 'Push alerts off',
    },
    pending: (list, changes, when) =>
      `Someone asked for fewer alerts for ${list}: ${changes}. Protected mode is on, so this waits until ${when}, and every alert keeps coming until then. If you did not ask for this, reply CANCEL to stop it, and lock the vault now in the Vaipakam app. Sending LOCK here works too if you allowed Telegram locking; the bot replies whether it was recorded.`,
    applied: (list, changes) => `As requested, the alerts for ${list} have changed: ${changes}.`,
    now: (list, changes) =>
      `The alerts for ${list} have changed: ${changes}. If you did not ask for this, someone may hold your wallet key: check the wallet in the Vaipakam app now. With protected mode on, a change like this waits and this chat can cancel it.`,
    cancelDone: (list) =>
      `Cancelled. The alert settings for ${list} stay as they were. If you did not ask for that change, someone may hold your wallet key: lock the vault now in the Vaipakam app (sending LOCK here works too if you allowed Telegram locking) and check it there.`,
    pushPendingTitle: 'Fewer alerts requested',
    pushPending: (n, changes, when) =>
      `Someone asked for fewer alerts for this wallet on ${n}: ${changes}. Protected mode is on, so this waits until ${when}. If you did not ask for this, lock the vault now in the Vaipakam app and save your alert settings again there.`,
    pushAppliedTitle: 'Alert settings changed',
    pushApplied: (n, changes) =>
      `As requested, the alerts for this wallet on ${n} have changed: ${changes}. If you did not ask for this, check the wallet in the Vaipakam app now.`,
  },
  es: {
    parts: {
      'health-levels': 'avisos de salud solo a niveles más bajos',
      'due-date-reminders': 'recordatorios de vencimiento desactivados',
      'vault-outflow': 'alertas cuando algo sale de la bóveda desactivadas',
      'vault-outflow-default': 'alertas cuando algo sale de la bóveda solo mientras el modo protegido esté activado',
      push: 'alertas Push desactivadas',
    },
    pending: (list, changes, when) =>
      `Alguien pidió menos alertas para ${list}: ${changes}. El modo protegido está activado, así que esto espera hasta ${when} y todas las alertas siguen llegando hasta entonces. Si no lo pediste tú, responde CANCEL para detenerlo y bloquea la bóveda ahora en la app de Vaipakam. Enviar LOCK aquí también funciona si permitiste el bloqueo por Telegram; el bot responde si quedó registrado.`,
    applied: (list, changes) => `Como se pidió, las alertas de ${list} han cambiado: ${changes}.`,
    now: (list, changes) =>
      `Las alertas de ${list} han cambiado: ${changes}. Si no lo pediste tú, alguien podría tener la clave de tu billetera: revísala ahora en la app de Vaipakam. Con el modo protegido activado, un cambio así espera y este chat puede cancelarlo.`,
    cancelDone: (list) =>
      `Cancelado. Los ajustes de alertas de ${list} se quedan como estaban. Si no pediste ese cambio, alguien podría tener la clave de tu billetera: bloquea la bóveda ahora en la app de Vaipakam (enviar LOCK aquí también funciona si permitiste el bloqueo por Telegram) y revísala allí.`,
    pushPendingTitle: 'Se pidieron menos alertas',
    pushPending: (n, changes, when) =>
      `Alguien pidió menos alertas para esta billetera en ${n}: ${changes}. El modo protegido está activado, así que esto espera hasta ${when}. Si no lo pediste tú, bloquea la bóveda ahora en la app de Vaipakam y guarda allí de nuevo tus ajustes de alertas.`,
    pushAppliedTitle: 'Ajustes de alertas cambiados',
    pushApplied: (n, changes) =>
      `Como se pidió, las alertas de esta billetera en ${n} han cambiado: ${changes}. Si no lo pediste tú, revisa la billetera ahora en la app de Vaipakam.`,
  },
  fr: {
    parts: {
      'health-levels': 'avertissements de santé seulement à des niveaux plus bas',
      'due-date-reminders': "rappels d'échéance désactivés",
      'vault-outflow': 'alertes de sortie du coffre désactivées',
      'vault-outflow-default': 'alertes de sortie du coffre seulement quand le mode protégé est activé',
      push: 'alertes Push désactivées',
    },
    pending: (list, changes, when) =>
      `Quelqu'un a demandé moins d'alertes pour ${list} : ${changes}. Le mode protégé est activé : cela attend jusqu'au ${when}, et toutes les alertes continuent d'arriver jusque-là. Si ce n'est pas vous, répondez CANCEL pour l'arrêter et verrouillez le coffre maintenant dans l'application Vaipakam. Envoyer LOCK ici fonctionne aussi si vous avez autorisé le verrouillage par Telegram ; le bot indique s'il a été enregistré.`,
    applied: (list, changes) => `Comme demandé, les alertes de ${list} ont changé : ${changes}.`,
    now: (list, changes) =>
      `Les alertes de ${list} ont changé : ${changes}. Si ce n'est pas vous, quelqu'un détient peut-être la clé de votre portefeuille : vérifiez-le maintenant dans l'app Vaipakam. Avec le mode protégé activé, un tel changement attend et ce chat peut l'annuler.`,
    cancelDone: (list) =>
      `Annulé. Les réglages d'alertes de ${list} restent comme avant. Si vous n'avez pas demandé ce changement, quelqu'un détient peut-être la clé de votre portefeuille : verrouillez le coffre maintenant dans l'application Vaipakam (envoyer LOCK ici fonctionne aussi si vous avez autorisé le verrouillage par Telegram) et vérifiez-le là-bas.`,
    pushPendingTitle: "Moins d'alertes demandées",
    pushPending: (n, changes, when) =>
      `Quelqu'un a demandé moins d'alertes pour ce portefeuille sur ${n} : ${changes}. Le mode protégé est activé : cela attend jusqu'au ${when}. Si ce n'est pas vous, verrouillez le coffre maintenant dans l'app Vaipakam et enregistrez-y à nouveau vos réglages d'alertes.`,
    pushAppliedTitle: "Réglages d'alertes modifiés",
    pushApplied: (n, changes) =>
      `Comme demandé, les alertes de ce portefeuille sur ${n} ont changé : ${changes}. Si ce n'est pas vous, vérifiez le portefeuille maintenant dans l'app Vaipakam.`,
  },
  de: {
    parts: {
      'health-levels': 'Gesundheitswarnungen erst bei niedrigeren Werten',
      'due-date-reminders': 'Fälligkeitserinnerungen aus',
      'vault-outflow': 'Warnungen bei Abgängen aus dem Tresor aus',
      'vault-outflow-default': 'Warnungen bei Abgängen aus dem Tresor nur bei aktivem Schutzmodus',
      push: 'Push-Warnungen aus',
    },
    pending: (list, changes, when) =>
      `Jemand hat weniger Warnungen für ${list} verlangt: ${changes}. Der Schutzmodus ist aktiv, daher wartet das bis ${when}, und bis dahin kommen alle Warnungen weiter. Wenn du das nicht warst, antworte CANCEL, um es zu stoppen, und sperre den Tresor jetzt in der Vaipakam-App. LOCK hier zu senden funktioniert auch, wenn du das Sperren über Telegram erlaubt hast; der Bot antwortet, ob es aufgezeichnet wurde.`,
    applied: (list, changes) => `Wie verlangt haben sich die Warnungen für ${list} geändert: ${changes}.`,
    now: (list, changes) =>
      `Die Warnungen für ${list} haben sich geändert: ${changes}. Wenn du das nicht warst, hat vielleicht jemand deinen Wallet-Schlüssel: Prüfe die Wallet jetzt in der Vaipakam-App. Mit aktivem Schutzmodus wartet eine solche Änderung, und dieser Chat kann sie abbrechen.`,
    cancelDone: (list) =>
      `Abgebrochen. Die Warneinstellungen für ${list} bleiben, wie sie waren. Wenn du diese Änderung nicht verlangt hast, hat vielleicht jemand deinen Wallet-Schlüssel: Sperre den Tresor jetzt in der Vaipakam-App (LOCK hier zu senden funktioniert auch, wenn du das Sperren über Telegram erlaubt hast) und prüfe ihn dort.`,
    pushPendingTitle: 'Weniger Warnungen verlangt',
    pushPending: (n, changes, when) =>
      `Jemand hat weniger Warnungen für diese Wallet auf ${n} verlangt: ${changes}. Der Schutzmodus ist aktiv, daher wartet das bis ${when}. Wenn du das nicht warst, sperre den Tresor jetzt in der Vaipakam-App und speichere dort deine Warneinstellungen erneut.`,
    pushAppliedTitle: 'Warneinstellungen geändert',
    pushApplied: (n, changes) =>
      `Wie verlangt haben sich die Warnungen für diese Wallet auf ${n} geändert: ${changes}. Wenn du das nicht warst, prüfe die Wallet jetzt in der Vaipakam-App.`,
  },
  ja: {
    parts: {
      'health-levels': '健全性の警告はより低い水準でのみ',
      'due-date-reminders': '期日のリマインダーはオフ',
      'vault-outflow': 'ボールトからの出庫アラートはオフ',
      'vault-outflow-default': 'ボールトからの出庫アラートは保護モードがオンの間のみ',
      push: 'Push アラートはオフ',
    },
    pending: (list, changes, when) =>
      `${list} のアラートを減らす依頼がありました: ${changes}。保護モードがオンのため、これは ${when} まで待機し、それまですべてのアラートが届きます。心当たりがない場合は、CANCEL と返信して止め、今すぐ Vaipakam アプリでボールトをロックしてください。Telegram でのロックを許可している場合は、ここに LOCK と送ることもできます。記録されたかどうかはボットが返信します。`,
    applied: (list, changes) => `ご依頼どおり、${list} のアラートが変更されました: ${changes}。`,
    now: (list, changes) =>
      `${list} のアラートが変更されました: ${changes}。心当たりがない場合、誰かがウォレットの鍵を持っている可能性があります。今すぐ Vaipakam アプリでウォレットを確認してください。保護モードがオンなら、このような変更は待機となり、このチャットから取り消せます。`,
    cancelDone: (list) =>
      `取り消しました。${list} のアラート設定は元のままです。この変更に心当たりがない場合、誰かがウォレットの鍵を持っている可能性があります。今すぐ Vaipakam アプリでボールトをロックし (Telegram でのロックを許可している場合は、ここに LOCK と送ることもできます)、アプリで確認してください。`,
    pushPendingTitle: 'アラートを減らす依頼がありました',
    pushPending: (n, changes, when) =>
      `${n} でこのウォレットのアラートを減らす依頼がありました: ${changes}。保護モードがオンのため、${when} まで待機します。心当たりがない場合は、今すぐ Vaipakam アプリでボールトをロックし、アラート設定をもう一度保存してください。`,
    pushAppliedTitle: 'アラート設定が変更されました',
    pushApplied: (n, changes) =>
      `ご依頼どおり、${n} でこのウォレットのアラートが変更されました: ${changes}。心当たりがない場合は、今すぐ Vaipakam アプリでウォレットを確認してください。`,
  },
  zh: {
    parts: {
      'health-levels': '仅在更低的水平发出健康度警告',
      'due-date-reminders': '关闭到期提醒',
      'vault-outflow': '关闭金库转出提醒',
      'vault-outflow-default': '仅在保护模式开启时发出金库转出提醒',
      push: '关闭 Push 提醒',
    },
    pending: (list, changes, when) =>
      `有人请求减少 ${list} 的提醒：${changes}。保护模式已开启，因此这要等到 ${when}，在此之前所有提醒照常发送。如果不是你本人操作，请回复 CANCEL 停止，并立即在 Vaipakam 应用中锁定金库。如果你允许通过 Telegram 锁定，也可以在此发送 LOCK；机器人会回复是否已记录。`,
    applied: (list, changes) => `按你的请求，${list} 的提醒已更改：${changes}。`,
    now: (list, changes) =>
      `${list} 的提醒已更改：${changes}。如果不是你本人操作，可能有人持有你的钱包密钥：请立即在 Vaipakam 应用中检查该钱包。开启保护模式后，此类更改需要等待，且此聊天可以取消。`,
    cancelDone: (list) =>
      `已取消。${list} 的提醒设置保持不变。如果不是你请求的更改，可能有人持有你的钱包密钥：请立即在 Vaipakam 应用中锁定金库（如果你允许通过 Telegram 锁定，也可以在此发送 LOCK），并在应用中检查。`,
    pushPendingTitle: '有人请求减少提醒',
    pushPending: (n, changes, when) =>
      `有人请求减少此钱包在 ${n} 上的提醒：${changes}。保护模式已开启，因此这要等到 ${when}。如果不是你本人操作，请立即在 Vaipakam 应用中锁定金库，并在应用中重新保存提醒设置。`,
    pushAppliedTitle: '提醒设置已更改',
    pushApplied: (n, changes) =>
      `按你的请求，此钱包在 ${n} 上的提醒已更改：${changes}。如果不是你本人操作，请立即在 Vaipakam 应用中检查该钱包。`,
  },
  ko: {
    parts: {
      'health-levels': '건전성 경고는 더 낮은 수준에서만',
      'due-date-reminders': '만기 알림 꺼짐',
      'vault-outflow': '볼트 출금 알림 꺼짐',
      'vault-outflow-default': '볼트 출금 알림은 보호 모드가 켜져 있을 때만',
      push: 'Push 알림 꺼짐',
    },
    pending: (list, changes, when) =>
      `누군가 ${list}의 알림을 줄이도록 요청했습니다: ${changes}. 보호 모드가 켜져 있어 ${when}까지 대기하며, 그때까지 모든 알림이 계속 전송됩니다. 직접 요청하지 않았다면 CANCEL이라고 답장해 중지하고 지금 Vaipakam 앱에서 볼트를 잠그세요. Telegram 잠금을 허용했다면 여기에 LOCK을 보내도 됩니다. 기록되었는지 봇이 답장합니다.`,
    applied: (list, changes) => `요청하신 대로 ${list}의 알림이 변경되었습니다: ${changes}.`,
    now: (list, changes) =>
      `${list}의 알림이 변경되었습니다: ${changes}. 직접 요청하지 않았다면 누군가 지갑 키를 가지고 있을 수 있습니다. 지금 Vaipakam 앱에서 지갑을 확인하세요. 보호 모드가 켜져 있으면 이런 변경은 대기하며 이 채팅에서 취소할 수 있습니다.`,
    cancelDone: (list) =>
      `취소했습니다. ${list}의 알림 설정은 그대로 유지됩니다. 이 변경을 요청하지 않았다면 누군가 지갑 키를 가지고 있을 수 있습니다. 지금 Vaipakam 앱에서 볼트를 잠그고(Telegram 잠금을 허용했다면 여기에 LOCK을 보내도 됩니다) 앱에서 확인하세요.`,
    pushPendingTitle: '알림을 줄이는 요청이 있습니다',
    pushPending: (n, changes, when) =>
      `누군가 ${n}에서 이 지갑의 알림을 줄이도록 요청했습니다: ${changes}. 보호 모드가 켜져 있어 ${when}까지 대기합니다. 직접 요청하지 않았다면 지금 Vaipakam 앱에서 볼트를 잠그고 알림 설정을 다시 저장하세요.`,
    pushAppliedTitle: '알림 설정이 변경됨',
    pushApplied: (n, changes) =>
      `요청하신 대로 ${n}에서 이 지갑의 알림이 변경되었습니다: ${changes}. 직접 요청하지 않았다면 지금 Vaipakam 앱에서 지갑을 확인하세요.`,
  },
  hi: {
    parts: {
      'health-levels': 'हेल्थ चेतावनियाँ सिर्फ़ निचले स्तरों पर',
      'due-date-reminders': 'नियत तारीख के रिमाइंडर बंद',
      'vault-outflow': 'वॉल्ट से कुछ बाहर जाने के अलर्ट बंद',
      'vault-outflow-default': 'वॉल्ट से कुछ बाहर जाने के अलर्ट सिर्फ़ संरक्षित मोड चालू रहने पर',
      push: 'Push अलर्ट बंद',
    },
    pending: (list, changes, when) =>
      `किसी ने ${list} के अलर्ट कम करने को कहा: ${changes}। संरक्षित मोड चालू है, इसलिए यह ${when} तक प्रतीक्षा करेगा और तब तक सभी अलर्ट आते रहेंगे। अगर यह आपने नहीं किया, तो इसे रोकने के लिए CANCEL लिखकर जवाब दें और अभी Vaipakam ऐप में वॉल्ट लॉक करें। अगर आपने Telegram से लॉक करने की अनुमति दी है, तो यहाँ LOCK भेजना भी काम करता है; बॉट बताएगा कि वह दर्ज हुआ या नहीं।`,
    applied: (list, changes) => `आपके अनुरोध के अनुसार, ${list} के अलर्ट बदल गए हैं: ${changes}।`,
    now: (list, changes) =>
      `${list} के अलर्ट बदल गए हैं: ${changes}। अगर यह आपने नहीं किया, तो किसी के पास आपकी वॉलेट की कुंजी हो सकती है: अभी Vaipakam ऐप में वॉलेट जांचें। संरक्षित मोड चालू होने पर ऐसा बदलाव प्रतीक्षा करता है और यह चैट उसे रद्द कर सकती है।`,
    cancelDone: (list) =>
      `रद्द किया गया। ${list} की अलर्ट सेटिंग पहले जैसी ही रहेंगी। अगर आपने यह बदलाव नहीं मांगा, तो किसी के पास आपकी वॉलेट की कुंजी हो सकती है: अभी Vaipakam ऐप में वॉल्ट लॉक करें (अगर आपने Telegram से लॉक करने की अनुमति दी है, तो यहाँ LOCK भेजना भी काम करता है) और वहाँ जांचें।`,
    pushPendingTitle: 'कम अलर्ट मांगे गए',
    pushPending: (n, changes, when) =>
      `किसी ने ${n} पर इस वॉलेट के अलर्ट कम करने को कहा: ${changes}। संरक्षित मोड चालू है, इसलिए यह ${when} तक प्रतीक्षा करेगा। अगर यह आपने नहीं किया, तो अभी Vaipakam ऐप में वॉल्ट लॉक करें और वहाँ अपनी अलर्ट सेटिंग फिर से सहेजें।`,
    pushAppliedTitle: 'अलर्ट सेटिंग बदलीं',
    pushApplied: (n, changes) =>
      `आपके अनुरोध के अनुसार, ${n} पर इस वॉलेट के अलर्ट बदल गए हैं: ${changes}। अगर यह आपने नहीं किया, तो अभी Vaipakam ऐप में वॉलेट जांचें।`,
  },
  ta: {
    parts: {
      'health-levels': 'ஆரோக்கிய எச்சரிக்கைகள் குறைந்த அளவுகளில் மட்டும்',
      'due-date-reminders': 'தவணைத் தேதி நினைவூட்டல்கள் நிறுத்தம்',
      'vault-outflow': 'பெட்டகத்திலிருந்து ஏதேனும் வெளியேறும்போது வரும் எச்சரிக்கைகள் நிறுத்தம்',
      'vault-outflow-default': 'பெட்டகத்திலிருந்து ஏதேனும் வெளியேறும்போது வரும் எச்சரிக்கைகள் பாதுகாப்பு முறை இயக்கத்தில் இருக்கும்போது மட்டும்',
      push: 'Push எச்சரிக்கைகள் நிறுத்தம்',
    },
    pending: (list, changes, when) =>
      `${list} க்கான எச்சரிக்கைகளைக் குறைக்க யாரோ கேட்டுள்ளனர்: ${changes}. பாதுகாப்பு முறை இயக்கத்தில் உள்ளது, எனவே இது ${when} வரை காத்திருக்கும்; அதுவரை எல்லா எச்சரிக்கைகளும் தொடர்ந்து வரும். இதை நீங்கள் கேட்கவில்லை என்றால், நிறுத்த CANCEL என்று பதிலளித்து, இப்போதே Vaipakam செயலியில் பெட்டகத்தைப் பூட்டவும். Telegram மூலம் பூட்ட அனுமதித்திருந்தால், இங்கே LOCK அனுப்புவதும் வேலை செய்யும்; அது பதிவானதா என்று பாட் பதிலளிக்கும்.`,
    applied: (list, changes) => `கேட்டபடி, ${list} க்கான எச்சரிக்கைகள் மாறியுள்ளன: ${changes}.`,
    now: (list, changes) =>
      `${list} க்கான எச்சரிக்கைகள் மாறியுள்ளன: ${changes}. இதை நீங்கள் கேட்கவில்லை என்றால், யாரோ உங்கள் வாலட் சாவியை வைத்திருக்கலாம்: இப்போதே Vaipakam செயலியில் வாலட்டைச் சரிபார்க்கவும். பாதுகாப்பு முறை இயக்கத்தில் இருந்தால், இதுபோன்ற மாற்றம் காத்திருக்கும், இந்த அரட்டை அதை ரத்து செய்யலாம்.`,
    cancelDone: (list) =>
      `ரத்து செய்யப்பட்டது. ${list} க்கான எச்சரிக்கை அமைப்புகள் முன்பு இருந்தபடியே இருக்கும். அந்த மாற்றத்தை நீங்கள் கேட்கவில்லை என்றால், யாரோ உங்கள் வாலட் சாவியை வைத்திருக்கலாம்: இப்போதே Vaipakam செயலியில் பெட்டகத்தைப் பூட்டி (Telegram மூலம் பூட்ட அனுமதித்திருந்தால், இங்கே LOCK அனுப்புவதும் வேலை செய்யும்), அங்கே சரிபார்க்கவும்.`,
    pushPendingTitle: 'குறைவான எச்சரிக்கைகள் கேட்கப்பட்டன',
    pushPending: (n, changes, when) =>
      `${n} இல் இந்த வாலட்டின் எச்சரிக்கைகளைக் குறைக்க யாரோ கேட்டுள்ளனர்: ${changes}. பாதுகாப்பு முறை இயக்கத்தில் உள்ளது, எனவே இது ${when} வரை காத்திருக்கும். இதை நீங்கள் கேட்கவில்லை என்றால், இப்போதே Vaipakam செயலியில் பெட்டகத்தைப் பூட்டி, அங்கே உங்கள் எச்சரிக்கை அமைப்புகளை மீண்டும் சேமிக்கவும்.`,
    pushAppliedTitle: 'எச்சரிக்கை அமைப்புகள் மாறின',
    pushApplied: (n, changes) =>
      `கேட்டபடி, ${n} இல் இந்த வாலட்டின் எச்சரிக்கைகள் மாறியுள்ளன: ${changes}. இதை நீங்கள் கேட்கவில்லை என்றால், இப்போதே Vaipakam செயலியில் வாலட்டைச் சரிபார்க்கவும்.`,
  },
  ar: {
    parts: {
      'health-levels': 'تحذيرات السلامة عند مستويات أدنى فقط',
      'due-date-reminders': 'إيقاف تذكيرات تاريخ الاستحقاق',
      'vault-outflow': 'إيقاف التنبيهات عند خروج شيء من الخزنة',
      'vault-outflow-default': 'التنبيهات عند خروج شيء من الخزنة فقط أثناء تفعيل الوضع المحمي',
      push: 'إيقاف تنبيهات Push',
    },
    pending: (list, changes, when) =>
      `طلب أحدهم تنبيهات أقل لـ ${list}: ${changes}. الوضع المحمي مفعّل، لذا ينتظر هذا حتى ${when}، وتستمر كل التنبيهات حتى ذلك الحين. إن لم تطلب ذلك، فأرسل CANCEL لإيقافه وأقفل الخزنة الآن في تطبيق Vaipakam. إرسال LOCK هنا يعمل أيضًا إن سمحت بالقفل عبر Telegram، ويردّ البوت بما إذا كان قد سُجّل.`,
    applied: (list, changes) => `كما طُلب، تغيّرت تنبيهات ${list}: ${changes}.`,
    now: (list, changes) =>
      `تغيّرت تنبيهات ${list}: ${changes}. إن لم تطلب ذلك، فقد يملك أحدهم مفتاح محفظتك: تحقق من المحفظة الآن في تطبيق Vaipakam. عند تفعيل الوضع المحمي ينتظر تغيير كهذا ويمكن لهذه المحادثة إلغاؤه.`,
    cancelDone: (list) =>
      `أُلغي. تبقى إعدادات تنبيهات ${list} كما كانت. إن لم تطلب هذا التغيير، فقد يملك أحدهم مفتاح محفظتك: أقفل الخزنة الآن في تطبيق Vaipakam (إرسال LOCK هنا يعمل أيضًا إن سمحت بالقفل عبر Telegram) وتحقق منها هناك.`,
    pushPendingTitle: 'طُلبت تنبيهات أقل',
    pushPending: (n, changes, when) =>
      `طلب أحدهم تنبيهات أقل لهذه المحفظة على ${n}: ${changes}. الوضع المحمي مفعّل، لذا ينتظر هذا حتى ${when}. إن لم تطلب ذلك، فأقفل الخزنة الآن في تطبيق Vaipakam واحفظ إعدادات التنبيه هناك من جديد.`,
    pushAppliedTitle: 'تغيّرت إعدادات التنبيه',
    pushApplied: (n, changes) =>
      `كما طُلب، تغيّرت تنبيهات هذه المحفظة على ${n}: ${changes}. إن لم تطلب ذلك، فتحقق من المحفظة الآن في تطبيق Vaipakam.`,
  },
};

const changesText = (locale: string | null | undefined, parts: readonly AlertSettingPart[]): string => {
  const l = resolveLocale(locale);
  return new Intl.ListFormat(l, { type: 'conjunction' }).format(parts.map((p) => SETTINGS_CAT[l].parts[p]));
};

/** The notices about an alert-settings change (`alertSettingsFlow.ts`). The
 *  Push ones name the network and the settings, never the wallet's chat. */
export const settingsCopy = {
  pending: (locale: string | null | undefined, entry: Entry, parts: readonly AlertSettingPart[], when: string) =>
    SETTINGS_CAT[resolveLocale(locale)].pending(entryList(locale, [entry]), changesText(locale, parts), when),
  applied: (locale: string | null | undefined, entry: Entry, parts: readonly AlertSettingPart[]) =>
    SETTINGS_CAT[resolveLocale(locale)].applied(entryList(locale, [entry]), changesText(locale, parts)),
  now: (locale: string | null | undefined, entry: Entry, parts: readonly AlertSettingPart[]) =>
    SETTINGS_CAT[resolveLocale(locale)].now(entryList(locale, [entry]), changesText(locale, parts)),
  cancelDone: (locale: string | null | undefined, entries: readonly Entry[]) =>
    SETTINGS_CAT[resolveLocale(locale)].cancelDone(entryList(locale, entries)),
  pushPending: (locale: string | null | undefined, chainId: number, parts: readonly AlertSettingPart[], when: string) => {
    const c = SETTINGS_CAT[resolveLocale(locale)];
    return { title: c.pushPendingTitle, body: c.pushPending(networkName(chainId), changesText(locale, parts), when) };
  },
  pushApplied: (locale: string | null | undefined, chainId: number, parts: readonly AlertSettingPart[]) => {
    const c = SETTINGS_CAT[resolveLocale(locale)];
    return { title: c.pushAppliedTitle, body: c.pushApplied(networkName(chainId), changesText(locale, parts)) };
  },
};
