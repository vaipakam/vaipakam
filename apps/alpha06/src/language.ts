import { termsLabels } from './termsLabels.ts'
import { walletLabels } from './walletLabels.ts'
import { controlLabels } from './controlLabels.ts'
import { readCookie, writeCookie, LANG_COOKIE } from '../../../packages/lib/src/crossDomainPref.ts'
import { LOCALE_NATIVE_LABELS } from '../../../packages/i18n/src/localeDisplay.ts'
import { applyDocumentDirection } from '../../../packages/i18n/src/rtl.ts'
const phrases = {
  en: 'Skip to content|Main navigation|Home|Markets|Orders|Portfolio|Activity|What would you like to do?|Lend|Borrow|Rent|Offer tokens at a fixed annual rate.|Use collateral to borrow tokens.|Explore NFT usage rights.|Explore markets|All markets|All networks|Protocol overview|Connect wallet|Language|Some transaction details and signing requests remain in English.|User guide|Insights',
  es: 'Saltar al contenido|Navegación principal|Inicio|Mercados|Órdenes|Portafolio|Actividad|¿Qué quieres hacer?|Prestar|Pedir prestado|Alquilar|Presta tokens a una tasa anual fija.|Usa una garantía para obtener un préstamo.|Explora los derechos de uso de NFT.|Explorar mercados|Todos los mercados|Todas las redes|Resumen del protocolo|Conectar billetera|Idioma|Algunos detalles de las transacciones y solicitudes de firma siguen en inglés.|Guía de usuario|Estadísticas',
  fr: 'Aller au contenu|Navigation principale|Accueil|Marchés|Ordres|Portefeuille|Activité|Que souhaitez-vous faire ?|Prêter|Emprunter|Louer|Prêtez des jetons à taux annuel fixe.|Empruntez avec une garantie.|Explorez les droits d’usage des NFT.|Explorer les marchés|Tous les marchés|Tous les réseaux|Aperçu du protocole|Connecter le portefeuille|Langue|Certains détails des transactions et demandes de signature restent en anglais.|Guide|Statistiques',
  de: 'Zum Inhalt|Hauptnavigation|Start|Märkte|Aufträge|Portfolio|Aktivität|Was möchten Sie tun?|Verleihen|Ausleihen|Mieten|Token zum festen Jahreszins anbieten.|Hinterlegen Sie Sicherheiten für einen Kredit.|Nutzungsrechte für NFTs entdecken.|Märkte entdecken|Alle Märkte|Alle Netzwerke|Protokollübersicht|Wallet verbinden|Sprache|Einige Transaktionsdetails und Signaturanfragen bleiben auf Englisch.|Anleitung|Statistiken',
  ta: 'உள்ளடக்கத்திற்குச் செல்|முதன்மை வழிசெலுத்தல்|முகப்பு|சந்தைகள்|ஆணைகள்|என் கணக்கு|செயல்பாடு|என்ன செய்ய விரும்புகிறீர்கள்?|கடன் கொடுக்க|கடன் வாங்க|வாடகைக்கு எடுக்க|நிலையான ஆண்டு வட்டியில் டோக்கன்களைக் கடனாகக் கொடுக்கலாம்.|பிணையம் வைத்து கடன் வாங்குங்கள்.|NFT பயன்பாட்டு உரிமைகளைக் காணுங்கள்.|சந்தைகளைப் பார்க்க|அனைத்து சந்தைகள்|எல்லா நெட்வொர்க்குகளும்|நெறிமுறை கண்ணோட்டம்|வாலெட்டை இணைக்க|மொழி|சில பரிவர்த்தனை விவரங்களும் கையொப்பக் கோரிக்கைகளும் ஆங்கிலத்தில் உள்ளன.|பயனர் வழிகாட்டி|புள்ளிவிவரங்கள்',
  hi: 'सामग्री पर जाएँ|मुख्य नेविगेशन|होम|बाज़ार|ऑर्डर|पोर्टफ़ोलियो|गतिविधि|आप क्या करना चाहेंगे?|उधार दें|उधार लें|किराए पर लें|निश्चित वार्षिक ब्याज दर पर टोकन उधार दें।|गिरवी रखकर टोकन उधार लें।|NFT के उपयोग अधिकार देखें।|बाज़ार देखें|सभी बाज़ार|सभी नेटवर्क|प्रोटोकॉल का सारांश|वॉलेट जोड़ें|भाषा|कुछ लेनदेन विवरण और हस्ताक्षर अनुरोध अंग्रेज़ी में हैं।|उपयोगकर्ता गाइड|आँकड़े',
  zh: '跳至内容|主导航|首页|市场|订单|资产|动态|您想做什么？|借出|借入|租赁|以固定年利率出借代币。|抵押资产借入代币。|了解 NFT 使用权。|探索市场|全部市场|全部网络|协议概览|连接钱包|语言|部分交易详情和签名请求仍为英文。|使用指南|统计',
  ja: '本文へ移動|メインナビゲーション|ホーム|市場|注文|ポートフォリオ|履歴|何をしますか？|貸す|借りる|レンタル|固定年利でトークンを貸し出す。|担保を使ってトークンを借りる。|NFT の利用権を見る。|市場を見る|すべての市場|全ネットワーク|プロトコル概要|ウォレット接続|言語|取引の一部詳細と署名要求は英語で表示されます。|利用ガイド|統計',
  ko: '본문으로 이동|기본 탐색|홈|시장|주문|포트폴리오|활동|무엇을 하시겠어요?|빌려주기|빌리기|대여|고정 연이율로 토큰을 빌려주세요.|담보로 토큰을 빌리세요.|NFT 사용권을 살펴보세요.|시장 탐색|모든 시장|모든 네트워크|프로토콜 개요|지갑 연결|언어|일부 거래 세부 정보와 서명 요청은 영어로 표시됩니다.|사용 안내|통계',
  ar: 'انتقل إلى المحتوى|التنقل الرئيسي|الرئيسية|الأسواق|الطلبات|محفظتي المالية|النشاط|ماذا تود أن تفعل؟|إقراض|اقتراض|استئجار|أقرض الرموز بمعدل سنوي ثابت.|اقترض رموزًا مقابل ضمان.|استكشف حقوق استخدام NFT.|استكشف الأسواق|كل الأسواق|كل الشبكات|نظرة عامة على البروتوكول|ربط المحفظة|اللغة|بعض تفاصيل المعاملات وطلبات التوقيع تبقى بالإنجليزية.|دليل المستخدم|الإحصاءات',
}
const discovery = {
  en: 'Fixed-rate markets|Search markets|All pairs|Watchlist|Open orders|Recent loans|NFT collateral|Rental market|NFT rentals|Borrow against an NFT|Rent out my NFT|Request a loan|Browse orders|Test collection|Token ID|Quantity|Daily rent|Loan amount|Annual rate|Term in days|Review terms|Check terms|View activity|Needs attention',
  es: 'Mercados a tipo fijo|Buscar mercados|Todos los pares|Favoritos|Órdenes abiertas|Préstamos recientes|Garantía NFT|Mercado de alquiler|Alquiler de NFT|Obtener un préstamo con un NFT|Poner mi NFT en alquiler|Solicitar préstamo|Ver órdenes|Colección de prueba|ID del token|Cantidad|Alquiler diario|Importe|Tasa anual|Plazo en días|Revisar condiciones|Ver condiciones|Ver actividad|Requiere atención',
  fr: 'Marchés à taux fixe|Rechercher|Toutes les paires|Favoris|Ordres ouverts|Prêts récents|Garantie NFT|Locations|Location de NFT|Emprunter avec un NFT|Louer mon NFT à un tiers|Demander un prêt|Voir les ordres|Collection de test|Identifiant du jeton|Quantité|Loyer quotidien|Montant du prêt|Taux annuel|Durée en jours|Vérifier les conditions|Voir les conditions|Voir l’activité|À vérifier',
  de: 'Festzinsmärkte|Märkte suchen|Alle Paare|Merkliste|Offene Aufträge|Letzte Kredite|NFT als Sicherheit|Mietmarkt|NFT-Miete|Kredit mit NFT als Sicherheit|Mein NFT vermieten|Kredit anfragen|Aufträge ansehen|Testsammlung|Token-ID|Menge|Tagesmiete|Kreditbetrag|Jahreszins|Laufzeit in Tagen|Bedingungen prüfen|Details prüfen|Aktivität ansehen|Handlungsbedarf',
  ta: 'நிலையான வட்டிச் சந்தைகள்|சந்தைகளைத் தேடு|எல்லா ஜோடிகளும்|விருப்பங்கள்|திறந்த ஆணைகள்|சமீபத்திய கடன்கள்|NFT பிணையம்|வாடகைச் சந்தை|NFT வாடகை|NFT பிணையத்தில் கடன் வாங்க|என் NFT-ஐ வாடகைக்கு விட|கடன் கோர|ஆணைகளைப் பார்க்க|சோதனைத் தொகுப்பு|டோக்கன் எண்|எண்ணிக்கை|தினசரி வாடகை|கடன் தொகை|ஆண்டு வட்டி|காலம் நாட்களில்|விதிகளைச் சரிபார்க்க|விதிகளைக் காண|செயல்பாட்டைக் காண|கவனம் தேவை',
  hi: 'निश्चित दर के बाज़ार|बाज़ार खोजें|सभी जोड़े|निगरानी सूची|खुले ऑर्डर|हाल के ऋण|NFT गिरवी|किराया बाज़ार|NFT किराया|NFT गिरवी रखकर ऋण लें|NFT किराए पर दें|ऋण का अनुरोध|ऑर्डर देखें|परीक्षण संग्रह|टोकन आईडी|मात्रा|दैनिक किराया|ऋण राशि|वार्षिक दर|अवधि दिनों में|शर्तें जाँचें|शर्तें देखें|गतिविधि देखें|ध्यान दें',
  zh: '固定利率市场|搜索市场|所有代币对|自选|未成交订单|近期贷款|NFT 抵押|租赁市场|NFT 租赁|抵押 NFT 借款|出租我的 NFT|申请贷款|浏览订单|测试系列|代币编号|数量|日租金|贷款金额|年利率|期限（天）|审核条款|查看条款|查看动态|待处理',
  ja: '固定金利市場|市場を検索|全ペア|お気に入り|未約定注文|最近のローン|NFT担保|レンタル市場|NFTレンタル|NFTを担保に借りる|NFTを貸し出す|借入を申し込む|注文を見る|テストコレクション|トークンID|数量|日額料金|借入額|年利|期間（日）|条件を確認|条件を見る|履歴を見る|要確認',
  ko: '고정금리 시장|시장 검색|모든 토큰 쌍|관심 목록|미체결 주문|최근 대출|NFT 담보|대여 시장|NFT 대여|NFT 담보 대출|내 NFT 빌려주기|대출 신청|주문 보기|테스트 컬렉션|토큰 ID|수량|일일 대여료|대출 금액|연이율|기간(일)|조건 검토|조건 확인|활동 보기|확인 필요',
  ar: 'أسواق الفائدة الثابتة|البحث في الأسواق|كل الأزواج|المفضلة|الطلبات المفتوحة|القروض الأخيرة|ضمان NFT|سوق التأجير|تأجير NFT|اقترض بضمان NFT|تأجير NFT الخاص بي|طلب قرض|تصفح الطلبات|مجموعة اختبار|معرّف الرمز|الكمية|الإيجار اليومي|مبلغ القرض|المعدل السنوي|المدة بالأيام|مراجعة الشروط|عرض الشروط|عرض النشاط|يتطلب الانتباه',
}
export type Language = keyof typeof phrases
export const languages = Object.keys(phrases) as Language[]
export const label = (l: Language) => LOCALE_NATIVE_LABELS[l]
export function detect(value: string): Language {
  const l = value.toLowerCase().split('-')[0] as Language
  return languages.includes(l) ? l : 'en'
}
export function translate(lang: Language, key: string) {
  if (lang !== 'en' && Object.hasOwn(displayLabels, key)) {
    return displayLabels[key as keyof typeof displayLabels][locales.indexOf(lang)] || key
  }
  const index = phrases.en.split('|').indexOf(key)
  const i = discovery.en.split('|').indexOf(key)
  return phrases[lang].split('|')[index] || discovery[lang].split('|')[i] || key
}
export function initial() {
  let lang = detect(navigator.language)
  try {
    lang = detect(localStorage.getItem('alpha06.language') || lang)
  } catch {}
  try {
    const shared = readCookie(LANG_COOKIE)
    if (shared && languages.includes(shared as Language)) lang = shared as Language
    if (!shared || languages.includes(shared as Language)) remember(lang)
  } catch {}
  applyDocumentDirection(lang)
  return lang
}
export function remember(lang: Language) {
  try {
    writeCookie(LANG_COOKIE, lang)
  } catch {}
  try {
    localStorage.setItem('alpha06.language', lang)
  } catch {}
  applyDocumentDirection(lang)
}

// Display labels only. Stable English keys keep filter values independent of locale.
export const displayLabels = {
  ...controlLabels,
  ...walletLabels,
  ...termsLabels,
  "Could not verify wallet terms.": ["No se pudieron verificar las condiciones de la cartera.", "Impossible de vérifier les conditions du portefeuille.", "Die Wallet-Bedingungen konnten nicht geprüft werden.", "வாலட்டின் விதிமுறைகளைச் சரிபார்க்க முடியவில்லை.", "वॉलेट की शर्तें सत्यापित नहीं हो सकीं।", "无法验证钱包条款。", "ウォレットの規約を確認できませんでした。", "지갑 약관을 확인할 수 없습니다.", "تعذّر التحقق من شروط المحفظة."],
  "Checking wallet terms\u2026": ["Verificando las condiciones de la cartera…", "Vérification des conditions du portefeuille…", "Wallet-Bedingungen werden geprüft…", "வாலட்டின் விதிமுறைகள் சரிபார்க்கப்படுகின்றன…", "वॉलेट की शर्तें जाँची जा रही हैं…", "正在验证钱包条款…", "ウォレットの規約を確認中…", "지갑 약관 확인 중…", "جارٍ التحقق من شروط المحفظة…"],
  "Check again": ["Volver a comprobar", "Revérifier", "Erneut prüfen", "மீண்டும் சரிபார்க்க", "फिर जाँचें", "重新检查", "再確認", "다시 확인", "تحقق مجددًا"],
  "Review risks and terms": ["Revisar riesgos y condiciones", "Consulter les risques et conditions", "Risiken und Bedingungen prüfen", "அபாயங்களையும் விதிமுறைகளையும் பார்க்க", "जोखिम और शर्तें देखें", "查看风险和条款", "リスクと規約を確認", "위험 및 약관 확인", "مراجعة المخاطر والشروط"],
  "Market data could not refresh. The index may be catching up with this deployment.": ["No se pudieron actualizar los datos del mercado. El índice podría estar sincronizándose con esta versión.", "Actualisation du marché impossible. L’index est peut-être en cours de synchronisation avec ce déploiement.", "Die Marktdaten konnten nicht aktualisiert werden. Der Index wird möglicherweise noch mit dieser Bereitstellung synchronisiert.", "சந்தைத் தரவைப் புதுப்பிக்க முடியவில்லை. இந்தப் பதிப்புடன் குறியீடு இன்னும் ஒத்திசைந்து கொண்டிருக்கலாம்.", "बाज़ार का डेटा अपडेट नहीं हो सका। इंडेक्स इस डिप्लॉयमेंट के साथ अभी सिंक हो रहा हो सकता है।", "市场数据刷新失败。索引可能仍在同步此部署。", "市場データを更新できませんでした。このデプロイのインデックスを同期中の可能性があります。", "시장 데이터를 새로 고칠 수 없습니다. 이 배포에 맞춰 색인을 동기화하는 중일 수 있습니다.", "تعذّر تحديث بيانات السوق. قد لا تزال مزامنة الفهرس مع هذا الإصدار جارية."],
  "Showing an older snapshot. Verify orders before signing.": ["Se muestran datos anteriores. Comprueba las órdenes antes de firmar.", "Données antérieures affichées. Vérifiez les ordres avant de signer.", "Älterer Datenstand. Aufträge vor dem Signieren prüfen.", "முந்தைய தரவு காட்டப்படுகிறது. கையொப்பமிடும் முன் ஆர்டர்களைச் சரிபார்க்கவும்.", "पुराना डेटा दिख रहा है। हस्ताक्षर से पहले ऑर्डर जाँचें।", "正在显示旧快照。签名前请核实订单。", "以前のデータを表示しています。署名前に注文を確認してください。", "이전 데이터를 표시합니다. 서명 전에 주문을 확인하세요.", "تُعرض بيانات أقدم. تحقّق من الطلبات قبل التوقيع."],
  "Account changes": ["Cambios en la cuenta", "Modifications du compte", "Kontoänderungen", "கணக்கு மாற்றங்கள்", "खाते में बदलाव", "账户变更", "アカウントの変更", "계정 변경 사항", "تغييرات الحساب"],
  "Refresh account changes": ["Actualizar cambios de la cuenta", "Actualiser les modifications du compte", "Kontoänderungen aktualisieren", "கணக்கு மாற்றங்களைப் புதுப்பிக்க", "खाते के बदलाव रीफ़्रेश करें", "刷新账户变更", "アカウントの変更を更新", "계정 변경 사항 새로 고침", "تحديث تغييرات الحساب"],
  "Up to 50 latest notifications checked for access changes.": ["Se revisan hasta 50 notificaciones recientes para detectar cambios de acceso.", "Jusqu’à 50 notifications récentes sont examinées pour détecter les changements d’accès.", "Bis zu 50 aktuelle Benachrichtigungen werden auf Zugriffsänderungen geprüft.", "அணுகல் மாற்றங்களுக்காகச் சமீபத்திய 50 அறிவிப்புகள் வரை சரிபார்க்கப்படும்.", "पहुँच में बदलाव के लिए हाल की अधिकतम 50 सूचनाएँ जाँची जाती हैं।", "最多检查最近 50 条通知中的访问权限变更。", "最新の通知を最大50件まで調べてアクセス権の変更を確認します。", "최근 알림 최대 50건에서 접근 권한 변경을 확인합니다.", "يشمل التحقق من تغييرات الوصول ما يصل إلى 50 من أحدث الإشعارات."],
  "Account updates unavailable.": ["No hay datos sobre cambios en la cuenta.", "Mises à jour du compte indisponibles.", "Kontoaktualisierungen nicht verfügbar.", "கணக்கின் புதுப்பிப்புகள் கிடைக்கவில்லை.", "खाते के अपडेट उपलब्ध नहीं हैं।", "无法获取账户更新。", "アカウントの更新を取得できません。", "계정 업데이트를 불러올 수 없습니다.", "تحديثات الحساب غير متاحة."],
  "Showing the previous snapshot.": ["Se muestran los datos anteriores.", "Affichage des données précédentes.", "Vorheriger Stand wird angezeigt.", "முந்தைய தரவு காட்டப்படுகிறது.", "पिछला डेटा दिख रहा है।", "正在显示上次的快照。", "前回のデータを表示しています。", "이전 데이터를 표시합니다.", "تُعرض البيانات السابقة."],
  "Checking account changes\u2026": ["Consultando cambios en la cuenta…", "Vérification des modifications du compte…", "Kontoänderungen werden geprüft…", "கணக்கு மாற்றங்கள் சரிபார்க்கப்படுகின்றன…", "खाते के बदलाव जाँचे जा रहे हैं…", "正在检查账户变更…", "アカウントの変更を確認中…", "계정 변경 사항 확인 중…", "جارٍ التحقق من تغييرات الحساب…"],
  "No account changes in this sample.": ["No hay cambios en la cuenta en esta muestra.", "Aucune modification du compte dans cet échantillon.", "Keine Kontoänderungen in dieser Stichprobe.", "இந்தத் தொகுப்பில் கணக்கு மாற்றங்கள் இல்லை.", "इस नमूने में खाते के कोई बदलाव नहीं हैं।", "此样本中没有账户变更。", "確認した範囲にアカウントの変更はありません。", "확인한 범위에 계정 변경 사항이 없습니다.", "لا توجد تغييرات في الحساب ضمن هذه العينة."],
  "Open actions for": ["Acciones pendientes", "Actions en attente", "Offene Aktionen", "நிலுவைச் செயல்கள்", "लंबित कार्रवाइयाँ", "待处理操作", "未完了の操作", "대기 중인 작업", "الإجراءات المعلّقة"],
  "Each clears when the underlying condition resolves.": ["Cada una desaparece cuando se resuelve su causa.", "Chaque action disparaît une fois sa cause résolue.", "Jede Aktion verschwindet, sobald der Anlass entfällt.", "காரணம் நீங்கும்போது அந்தச் செயல் மறையும்.", "कारण दूर होने पर संबंधित कार्रवाई हट जाती है।", "对应情况解除后，该操作会自动消失。", "該当する状況が解消されると各項目は消えます。", "원인이 해소되면 해당 항목이 사라집니다.", "يختفي كل إجراء عند زوال سببه."],
  "Loading alert preferences\u2026": ["Cargando preferencias de alertas…", "Chargement des préférences d’alerte…", "Benachrichtigungseinstellungen werden geladen…", "விழிப்பூட்டல் விருப்பங்கள் ஏற்றப்படுகின்றன…", "अलर्ट की प्राथमिकताएँ लोड हो रही हैं…", "正在加载提醒偏好设置…", "通知設定を読み込んでいます…", "알림 설정을 불러오는 중…", "جارٍ تحميل تفضيلات التنبيهات…"],
  "Cannot check wallet actions.": ["No se pueden consultar las acciones de la cartera.", "Impossible de vérifier les actions du portefeuille.", "Wallet-Aktionen konnten nicht geprüft werden.", "வாலட் செயல்களைச் சரிபார்க்க முடியவில்லை.", "वॉलेट की कार्रवाइयाँ जाँची नहीं जा सकीं।", "无法检查钱包操作。", "ウォレットの操作を確認できません。", "지갑 작업을 확인할 수 없습니다.", "تعذّر التحقق من إجراءات المحفظة."],
  "Wallet alerts unavailable": ["Alertas de la cartera no disponibles", "Alertes du portefeuille indisponibles", "Wallet-Benachrichtigungen nicht verfügbar", "வாலட் விழிப்பூட்டல்கள் கிடைக்கவில்லை", "वॉलेट अलर्ट उपलब्ध नहीं हैं", "钱包提醒不可用", "ウォレットの通知を取得できません", "지갑 알림을 사용할 수 없습니다", "تنبيهات المحفظة غير متاحة"],
  "Refresh failed": ["No se pudo actualizar","Échec de l’actualisation","Aktualisierung fehlgeschlagen","புதுப்பிக்க முடியவில்லை","अपडेट विफल","刷新失败","更新失敗","새로고침 실패","تعذر التحديث"],
  "Fetched": ["Actualizado","Données reçues","Abgerufen","பெறப்பட்டது","प्राप्त","获取时间","取得時刻","수신 시각","وقت الجلب"],
  "The wallet menu could not load. Reloading clears unsaved edits.": ["No se pudo cargar el menú de la cartera. Al recargar se pierden los cambios sin guardar.", "Le menu du portefeuille n’a pas pu se charger. Actualiser la page efface les modifications non enregistrées.", "Das Wallet-Menü konnte nicht geladen werden. Beim Neuladen gehen ungespeicherte Änderungen verloren.", "பணப்பை மெனுவை ஏற்ற முடியவில்லை. பக்கத்தை மீண்டும் ஏற்றினால் சேமிக்காத மாற்றங்கள் நீங்கும்.", "वॉलेट का मेन्यू लोड नहीं हो सका। पेज फिर से लोड करने पर बिना सहेजे बदलाव मिट जाएँगे।", "无法加载钱包菜单。重新加载页面会清除未保存的更改。", "ウォレットメニューを読み込めませんでした。ページを再読み込みすると、未保存の変更は失われます。", "지갑 메뉴를 불러오지 못했습니다. 페이지를 새로 고치면 저장하지 않은 변경 사항이 사라집니다.", "تعذّر تحميل قائمة المحفظة. تؤدي إعادة تحميل الصفحة إلى فقدان التغييرات غير المحفوظة."],
  "Loading…": ["Cargando…","Chargement…","Wird geladen…","ஏற்றப்படுகிறது…","लोड हो रहा है…","加载中…","読み込み中…","로딩 중…","جارٍ التحميل…"],
  "Retry": ["Reintentar", "Réessayer", "Erneut versuchen", "மீண்டும் முயல்க", "फिर कोशिश करें", "重试", "再試行", "다시 시도", "إعادة المحاولة"],
  "Indexed deadlines": ["Fechas límite indexadas", "Échéances indexées", "Indexierte Fristen", "குறியீட்டில் உள்ள காலக்கெடுகள்", "इंडेक्स में दर्ज समय सीमाएँ", "已索引的截止时间", "インデックスに記録された期限", "색인된 기한", "المواعيد النهائية المفهرسة"],
  "Positions and orders": ["Posiciones y órdenes", "Positions et ordres", "Positionen und Aufträge", "கடன் நிலைகளும் ஆர்டர்களும்", "पोज़िशन और ऑर्डर", "仓位和订单", "ポジションと注文", "포지션 및 주문", "المراكز والطلبات"],
  "Positions unavailable": ["Posiciones no disponibles", "Positions indisponibles", "Positionen nicht verfügbar", "கடன் நிலைகள் கிடைக்கவில்லை", "पोज़िशन उपलब्ध नहीं हैं", "无法获取仓位", "ポジションを取得できません", "포지션을 불러올 수 없습니다", "المراكز غير متاحة"],
  "Orders unavailable": ["Órdenes no disponibles", "Ordres indisponibles", "Aufträge nicht verfügbar", "ஆர்டர்கள் கிடைக்கவில்லை", "ऑर्डर उपलब्ध नहीं हैं", "无法获取订单", "注文を取得できません", "주문을 불러올 수 없습니다", "الطلبات غير متاحة"],
  "Checking positions\u2026": ["Consultando posiciones…", "Vérification des positions…", "Positionen werden geprüft…", "கடன் நிலைகள் சரிபார்க்கப்படுகின்றன…", "पोज़िशन जाँची जा रही हैं…", "正在检查仓位…", "ポジションを確認中…", "포지션 확인 중…", "جارٍ التحقق من المراكز…"],
  "Checking orders\u2026": ["Consultando órdenes…", "Vérification des ordres…", "Aufträge werden geprüft…", "ஆர்டர்கள் சரிபார்க்கப்படுகின்றன…", "ऑर्डर जाँचे जा रहे हैं…", "正在检查订单…", "注文を確認中…", "주문 확인 중…", "جارٍ التحقق من الطلبات…"],
  "Open": ["Abrir", "Ouvrir", "Öffnen", "திறக்க", "खोलें", "打开", "開く", "열기", "فتح"],
  "Selected": ["Seleccionada", "Sélectionné", "Ausgewählt", "தேர்வு செய்யப்பட்டது", "चुना गया", "已选择", "選択中", "선택됨", "محددة"],
  "The indexer checks your public wallet address on the selected networks. Open a network to verify your current positions and claims. Deadlines below are estimates. Extensions and transfers may still be indexing.": ["El indexador consulta la dirección pública de tu cartera en las redes seleccionadas. Abre una red para consultar tus posiciones y los importes que puedes reclamar. Las fechas son estimaciones. Puede que aún no figuren las prórrogas y transferencias.", "L’indexeur consulte l’adresse publique de votre portefeuille sur les réseaux sélectionnés. Ouvrez un réseau pour vérifier vos positions et les montants à réclamer. Les échéances sont estimées. Les prolongations et les transferts peuvent ne pas encore apparaître.", "Der Indexer prüft die öffentliche Wallet-Adresse in den ausgewählten Netzwerken. Öffne ein Netzwerk, um aktuelle Positionen und Ansprüche zu prüfen. Die Fristen sind Schätzungen. Verlängerungen und Übertragungen sind eventuell noch nicht erfasst.", "தேர்ந்தெடுத்த நெட்வொர்க்குகளில் உங்கள் வாலட்டின் பொது முகவரியைச் சுட்டியாக்கி சரிபார்க்கிறது. தற்போதைய கடன் நிலைகளையும் பெறக்கூடிய தொகைகளையும் சரிபார்க்க நெட்வொர்க்கைத் திறக்கவும். கீழுள்ள காலக்கெடுகள் மதிப்பீடுகள். நீட்டிப்புகளும் பரிமாற்றங்களும் இன்னும் பதிவாகாமல் இருக்கலாம்.", "इंडेक्सर चुने गए नेटवर्क पर आपके वॉलेट का सार्वजनिक पता जाँचता है। मौजूदा पोज़िशन और दावे जाँचने के लिए नेटवर्क खोलें। नीचे दी गई समय सीमाएँ अनुमानित हैं। अवधि में बढ़ोतरी और ट्रांसफ़र शायद अभी दर्ज न हुए हों।", "索引器会在所选网络上查询您的公开钱包地址。打开网络可核对当前仓位和可领取款项。下列截止时间为估算值，延期和转让可能尚未计入。", "インデクサーが選択したネットワークでウォレットの公開アドレスを照会します。各ネットワークを開くと現在のポジションと請求可能額を確認できます。以下の期限は目安です。延長や譲渡が未反映の場合があります。", "인덱서가 선택한 네트워크에서 공개 지갑 주소를 조회합니다. 각 네트워크를 열어 현재 포지션과 청구 가능 금액을 확인하세요. 아래 기한은 추정치입니다. 연장 및 이전 내역이 아직 반영되지 않았을 수 있습니다.", "يتحقق المفهرس من عنوان محفظتك العام على الشبكات المحددة. افتح شبكة للتحقق من مراكزك الحالية والمبالغ القابلة للمطالبة. المواعيد أدناه تقديرية، وقد لا تظهر التمديدات والتحويلات بعد."],
  "Recent updates unavailable.": ["No hay actualizaciones recientes disponibles.", "Mises à jour récentes indisponibles.", "Aktuelle Daten nicht verfügbar.", "சமீபத்திய தகவல்கள் கிடைக்கவில்லை.", "नए अपडेट उपलब्ध नहीं हैं।", "暂无最新数据。", "最新情報を取得できません。", "최신 정보를 불러올 수 없습니다.", "التحديثات الأخيرة غير متاحة."],
  "Recent updates are incomplete.": ["Las actualizaciones recientes están incompletas.", "Mises à jour récentes incomplètes.", "Aktuelle Daten sind unvollständig.", "சமீபத்திய தகவல்கள் முழுமையாக இல்லை.", "नए अपडेट अधूरे हैं।", "最新数据不完整。", "最新情報の一部を取得できません。", "최신 정보가 일부 누락되었습니다.", "التحديثات الأخيرة غير مكتملة."],
  "Indexed orders can lag. Verify terms before signing.": ["Las órdenes pueden tardar en actualizarse. Verifica las condiciones antes de firmar.", "L’affichage des ordres peut avoir du retard. Vérifiez les conditions avant de signer.", "Aufträge können verzögert angezeigt werden. Prüfen Sie die Bedingungen vor der Signatur.", "ஆணைகள் தாமதமாகத் தோன்றலாம். கையொப்பமிடும் முன் நிபந்தனைகளைச் சரிபார்க்கவும்.", "ऑर्डर दिखने में देरी हो सकती है। हस्ताक्षर से पहले शर्तें जाँचें।", "订单数据可能延迟。签名前请核对条款。", "注文の反映が遅れる場合があります。署名前に条件をご確認ください。", "주문 반영이 지연될 수 있습니다. 서명 전에 조건을 확인하세요.", "قد يتأخر عرض الطلبات. تحقق من الشروط قبل التوقيع."],
  "Snapshots loaded": ["Datos cargados", "Données chargées", "Geladene Datenstände", "ஏற்றப்பட்ட பதிவுகள்", "लोड किए गए स्नैपशॉट", "已加载快照", "取得済みデータ", "불러온 데이터", "اللقطات المحمّلة"],
  "Indexing can lag": ["El índice puede tardar en actualizarse", "L’index peut avoir du retard", "Index kann verzögert sein", "தரவு புதுப்பிப்பில் தாமதம் ஏற்படலாம்", "इंडेक्स में देरी हो सकती है", "索引可能延迟", "反映に遅れが生じる場合があります", "반영이 지연될 수 있음", "قد تتأخر الفهرسة"],
  "Positions": ["Posiciones", "Positions", "Positionen", "கடன் நிலைகள்", "पोज़िशन", "仓位", "ポジション", "포지션", "المراكز"],
  "Vault": ["Bóveda", "Coffre", "Tresor", "பெட்டகம்", "वॉल्ट", "金库", "保管庫", "보관함", "الخزنة"],
  "History": ["Historial", "Historique", "Verlauf", "வரலாறு", "इतिहास", "历史记录", "履歴", "내역", "السجل"],
  "Networks": ["Redes", "Réseaux", "Netzwerke", "நெட்வொர்க்குகள்", "नेटवर्क", "网络", "ネットワーク", "네트워크", "الشبكات"],
  "Private offers and contacts": ["Ofertas privadas y contactos", "Offres privées et contacts", "Private Angebote und Kontakte", "தனிப்பட்ட சலுகைகளும் தொடர்புகளும்", "निजी प्रस्ताव और संपर्क", "私密报价和联系人", "限定オファーと連絡先", "비공개 제안 및 연락처", "العروض الخاصة وجهات الاتصال"],
  "Notification settings": ["Configuración de notificaciones", "Paramètres des notifications", "Benachrichtigungen", "அறிவிப்பு அமைப்புகள்", "सूचना सेटिंग", "通知设置", "通知設定", "알림 설정", "إعدادات الإشعارات"],
  "Both": ["Ambos", "Les deux", "Beide", "இரண்டும்", "दोनों", "全部", "両方", "전체", "كلاهما"],
  "Lend offers": ["Ofertas de préstamo", "Offres de prêt", "Kreditangebote", "கடன் சலுகைகள்", "ऋण प्रस्ताव", "出借报价", "貸出オファー", "대여 제안", "عروض الإقراض"],
  "Borrow requests": ["Solicitudes de préstamo", "Demandes d’emprunt", "Kreditanfragen", "கடன் கோரிக்கைகள்", "ऋण अनुरोध", "借款请求", "借入申込", "차입 요청", "طلبات الاقتراض"],
  "Group APR": ["Agrupar por tasa", "Grouper par taux", "Zinsstufen", "வட்டி இடைவெளி", "APR अंतराल", "年利率分组", "年利の刻み幅", "연이율 구간", "تجميع حسب المعدل"],
  "View order book": ["Ver libro de órdenes", "Voir le carnet d’ordres", "Auftragsbuch öffnen", "ஆணைப் பட்டியலைக் காண்க", "ऑर्डर बुक देखें", "查看订单簿", "注文一覧を見る", "주문장 보기", "عرض سجل الطلبات"],
  "Post lending offer": ["Publicar oferta de préstamo", "Publier une offre de prêt", "Kreditangebot erstellen", "கடன் சலுகையை வெளியிடு", "ऋण प्रस्ताव प्रकाशित करें", "发布出借报价", "貸出条件を公開", "대여 제안 게시", "نشر عرض إقراض"],
  "Post borrowing request": ["Publicar solicitud de préstamo", "Publier une demande d’emprunt", "Kreditanfrage erstellen", "கடன் கோரிக்கையை வெளியிடு", "ऋण अनुरोध प्रकाशित करें", "发布借款请求", "借入申込を公開", "차입 요청 게시", "نشر طلب اقتراض"],
  "No open direct orders in this snapshot": ["No hay órdenes directas abiertas en estos datos", "Aucun ordre direct ouvert dans ces données", "Keine offenen Direktaufträge in diesem Datenstand", "இந்தத் தரவில் நேரடி ஆணைகள் ஏதும் நிலுவையில் இல்லை", "इस स्नैपशॉट में कोई खुला प्रत्यक्ष ऑर्डर नहीं है", "此快照中没有未完成的直接订单", "この時点で公開中の直接注文はありません", "현재 데이터에 미체결 직접 주문 없음", "لا توجد طلبات مباشرة مفتوحة في هذه اللقطة"],
  "Compare this pair across networks": ["Comparar este par entre redes", "Comparer cette paire entre réseaux", "Dieses Paar in mehreren Netzwerken vergleichen", "இந்த ஜோடியை நெட்வொர்க்குகளுக்கு இடையே ஒப்பிடுக", "अलग-अलग नेटवर्क पर इस जोड़ी की तुलना करें", "跨网络比较该代币对", "ネットワーク間でこのペアを比較", "네트워크별로 이 페어 비교", "مقارنة هذا الزوج عبر الشبكات"],

  "Create order": ["Crear orden", "Créer un ordre", "Auftrag erstellen", "ஆணை உருவாக்க", "ऑर्डर बनाएँ", "创建订单", "注文を作成", "주문 생성", "إنشاء طلب"],
  "Test networks": ["Redes de prueba", "Réseaux de test", "Testnetzwerke", "சோதனை நெட்வொர்க்குகள்", "टेस्ट नेटवर्क", "测试网络", "テストネット", "테스트 네트워크", "شبكات الاختبار"],
  "No open orders": ["No hay órdenes abiertas", "Aucun ordre ouvert", "Keine offenen Aufträge", "நிலுவையில் ஆணைகள் இல்லை", "कोई खुला ऑर्डर नहीं", "暂无未完成订单", "未約定の注文はありません", "미체결 주문 없음", "لا توجد طلبات مفتوحة"],
  "Waiting for market data": ["Esperando datos del mercado", "En attente des données du marché", "Marktdaten werden geladen", "சந்தைத் தரவுக்காகக் காத்திருக்கிறது", "बाज़ार के डेटा की प्रतीक्षा है", "正在等待市场数据", "市場データを待っています", "시장 데이터 대기 중", "في انتظار بيانات السوق"],
  "Lowest offer": ["Tasa más baja ofrecida", "Taux proposé le plus bas", "Niedrigster Angebotszins", "குறைந்தபட்ச சலுகை வட்டி", "न्यूनतम प्रस्तावित दर", "最低出借利率", "最低提示金利", "최저 제시 금리", "أدنى معدل معروض"],
  "Borrow requests only": ["Solo solicitudes de préstamo", "Demandes d’emprunt uniquement", "Nur Kreditanfragen", "கடன் கோரிக்கைகள் மட்டும்", "केवल ऋण अनुरोध", "仅有借款请求", "借入申込のみ", "대출 요청만 있음", "طلبات اقتراض فقط"],
  "Indicative posted rates. Availability can change before signing.": ["Las tasas publicadas son orientativas. La disponibilidad puede cambiar antes de firmar.", "Les taux affichés sont indicatifs. La disponibilité peut changer avant la signature.", "Die angezeigten Zinssätze sind unverbindlich. Die Verfügbarkeit kann sich bis zur Signatur ändern.", "காட்டப்பட்ட வட்டி விகிதங்கள் குறிப்புக்காக மட்டுமே. கையொப்பமிடும் முன் கிடைக்கும் தொகை மாறலாம்.", "दिखाई गई दरें सांकेतिक हैं। हस्ताक्षर से पहले उपलब्धता बदल सकती है।", "所示利率仅供参考。签名前可用额度可能变化。", "表示金利は目安です。署名までに利用可能額が変わる場合があります。", "표시된 금리는 참고용입니다. 서명 전에 이용 가능 금액이 바뀔 수 있습니다.", "المعدلات المعروضة إرشادية. قد يتغير المبلغ المتاح قبل التوقيع."],
  "Choose a token pair to lend or borrow at a fixed annual rate.": ["Elige un par de tokens para prestar o pedir prestado a una tasa anual fija.", "Choisissez une paire de jetons pour prêter ou emprunter à taux annuel fixe.", "Wählen Sie ein Token-Paar für einen Kredit zum festen Jahreszins.", "நிலையான ஆண்டு வட்டி விகிதத்தில் கடன் கொடுக்க அல்லது வாங்க ஒரு டோக்கன் ஜோடியைத் தேர்ந்தெடுக்கவும்.", "निश्चित वार्षिक ब्याज दर पर उधार देने या लेने के लिए टोकन की जोड़ी चुनें।", "选择代币对，按固定年利率借出或借入。", "固定年利で貸し借りするトークンペアを選択してください。", "고정 연이율로 빌려주거나 빌릴 토큰 페어를 선택하세요.", "اختر زوج رموز للإقراض أو الاقتراض بمعدل سنوي ثابت."],
  "Market activity": ["Actividad del mercado", "Activité du marché", "Marktaktivität", "சந்தைச் செயல்பாடு", "बाज़ार की गतिविधि", "市场动态", "市場の動き", "시장 활동", "نشاط السوق"],
  "My activity": ["Mi actividad", "Mon activité", "Meine Aktivitäten", "எனது செயல்பாடு", "मेरी गतिविधि", "我的动态", "自分の履歴", "내 활동", "نشاطي"],
  "See your activity": ["Ver mi actividad", "Voir mon activité", "Aktivitäten ansehen", "எனது செயல்பாட்டைக் காண்க", "अपनी गतिविधि देखें", "查看我的动态", "履歴を確認", "내 활동 보기", "عرض نشاطك"],
  "Check your wallet": ["Consulta tu billetera", "Consulter le portefeuille", "Wallet prüfen", "உங்கள் வாலெட்டைப் பார்க்கவும்", "अपना वॉलेट देखें", "查看钱包", "ウォレットを確認", "지갑 확인", "تحقق من محفظتك"],
  "See your orders and loans": ["Ver mis órdenes y préstamos", "Voir mes ordres et mes prêts", "Aufträge und Kredite ansehen", "ஆணைகளையும் கடன்களையும் காண்க", "अपने ऑर्डर और ऋण देखें", "查看订单和借贷记录", "注文とローンを確認", "주문 및 대출 보기", "عرض طلباتك وقروضك"],
  "Connect your wallet to see your transaction history.": ["Conecta tu billetera para ver tu historial de transacciones.", "Connectez votre portefeuille pour voir l’historique des transactions.", "Verbinden Sie Ihre Wallet, um den Transaktionsverlauf zu sehen.", "பரிவர்த்தனை வரலாற்றைக் காண உங்கள் வாலெட்டை இணைக்கவும்.", "लेनदेन का इतिहास देखने के लिए अपना वॉलेट जोड़ें।", "连接钱包查看交易记录。", "取引履歴を見るにはウォレットを接続してください。", "거래 내역을 보려면 지갑을 연결하세요.", "اربط محفظتك لعرض سجل معاملاتك."],
  "Connect your wallet to see loan reminders, expired orders and available claims.": ["Conecta tu billetera para ver recordatorios de préstamos, órdenes vencidas y fondos por reclamar.", "Connectez votre portefeuille pour voir les rappels de prêt, les ordres expirés et les fonds à réclamer.", "Verbinden Sie Ihre Wallet für Krediterinnerungen, abgelaufene Aufträge und abrufbare Beträge.", "கடன் நினைவூட்டல்கள், காலாவதியான ஆணைகள் மற்றும் பெறக்கூடிய தொகைகளைக் காண உங்கள் வாலெட்டை இணைக்கவும்.", "ऋण के अनुस्मारक, समाप्त ऑर्डर और दावे के लिए उपलब्ध राशि देखने के लिए वॉलेट जोड़ें।", "连接钱包查看贷款提醒、已过期订单和可领取的资金。", "ウォレットを接続すると、ローンの通知、期限切れの注文、受け取れる資金を確認できます。", "지갑을 연결하면 대출 알림, 만료된 주문, 수령 가능한 금액을 볼 수 있습니다.", "اربط محفظتك لعرض تذكيرات القروض والطلبات المنتهية والمبالغ المتاحة للمطالبة."],
  "How it works": ["Cómo funciona", "Fonctionnement", "So funktioniert es", "எப்படிச் செயல்படுகிறது", "यह कैसे काम करता है", "运作方式", "仕組み", "이용 방법", "كيف يعمل"],
  "Glossary": ["Glosario", "Glossaire", "Glossar", "சொற்களஞ்சியம்", "शब्दावली", "术语表", "用語集", "용어집", "مسرد المصطلحات"],
  "Terms and risks": ["Condiciones y riesgos", "Conditions et risques", "Bedingungen und Risiken", "விதிமுறைகளும் அபாயங்களும்", "शर्तें और जोखिम", "条款与风险", "規約とリスク", "약관 및 위험", "الشروط والمخاطر"],
  "Token markets": ["Mercados de tokens", "Marchés de jetons", "Token-Märkte", "டோக்கன் சந்தைகள்", "टोकन बाज़ार", "代币市场", "トークン市場", "토큰 시장", "أسواق الرموز"],
  "Request a rental": ["Solicitar alquiler", "Demander une location", "Miete anfragen", "வாடகைக்குக் கோரவும்", "किराए का अनुरोध करें", "申请租用", "レンタルを申し込む", "대여 요청", "طلب استئجار"],
  "Lend against an NFT": ["Prestar con un NFT en garantía", "Prêter contre un NFT en garantie", "Kredit gegen NFT vergeben", "NFT பிணையத்தில் கடன் கொடுக்க", "NFT की ज़मानत पर उधार दें", "接受 NFT 抵押并出借", "NFTを担保に貸す", "NFT를 담보로 빌려주기", "الإقراض بضمان NFT"],
  "Lenders": ["Prestamistas", "Prêteurs", "Kreditgeber", "கடன் கொடுப்போர்", "ऋणदाता", "出借方", "貸し手", "대여자", "المقرضون"],
  "Borrowers": ["Prestatarios", "Emprunteurs", "Kreditnehmer", "கடன் வாங்குவோர்", "उधारकर्ता", "借款方", "借り手", "차입자", "المقترضون"],
  "All terms": ["Todos los plazos", "Toutes les durées", "Alle Laufzeiten", "அனைத்து கால அளவுகளும்", "सभी अवधियाँ", "所有期限", "すべての期間", "모든 기간", "جميع المدد"],
  "APR by side": ["Tasa anual por tipo de orden", "Taux annuel par côté", "Jahreszins je Seite", "ஆணை வகை வாரியாக ஆண்டு வட்டி", "ऑर्डर प्रकार के अनुसार APR", "按借贷方向排列年利率", "貸借別の年利", "대여·차입별 연이율", "المعدل السنوي حسب نوع الطلب"],
  "Newest": ["Más recientes", "Plus récents", "Neueste zuerst", "புதியவை முதலில்", "सबसे नए पहले", "最新优先", "新しい順", "최신순", "الأحدث أولًا"],
  "Shortest term": ["Plazo más corto", "Durée la plus courte", "Kürzeste Laufzeit", "குறுகிய காலம் முதலில்", "सबसे छोटी अवधि", "最短期限", "期間が短い順", "기간이 짧은 순", "أقصر مدة"],
  "No matching posted orders.": ["No hay órdenes publicadas que coincidan.", "Aucun ordre publié ne correspond.", "Keine passenden veröffentlichten Aufträge.", "பொருந்தும் ஆணைகள் ஏதும் வெளியிடப்படவில்லை.", "कोई मेल खाता प्रकाशित ऑर्डर नहीं है।", "暂无匹配的已发布订单。", "該当する公開注文はありません。", "일치하는 공개 주문이 없습니다.", "لا توجد طلبات منشورة مطابقة."],
  "No matching loans in recent history.": ["No hay préstamos recientes que coincidan.", "Aucun prêt récent ne correspond.", "Keine passenden aktuellen Kredite.", "சமீபத்திய கடன்களில் பொருத்தம் இல்லை.", "हाल के ऋणों में कोई मेल नहीं मिला।", "近期无匹配的贷款。", "最近の履歴に該当するローンはありません。", "최근 내역에 일치하는 대출이 없습니다.", "لا توجد قروض مطابقة في السجل الأخير."],
  "Refresh selected networks": ["Actualizar redes seleccionadas", "Actualiser les réseaux sélectionnés", "Ausgewählte Netzwerke aktualisieren", "தேர்ந்த நெட்வொர்க்குகளைப் புதுப்பி", "चुने गए नेटवर्क रीफ़्रेश करें", "刷新所选网络", "選択したネットワークを更新", "선택한 네트워크 새로고침", "تحديث الشبكات المحددة"],
  "Index snapshot fetched": ["Datos del índice obtenidos a las", "Données de l’index reçues à", "Indexdaten abgerufen um", "குறியீட்டுத் தரவு பெறப்பட்ட நேரம்", "इंडेक्स डेटा प्राप्त हुआ", "索引数据获取时间", "インデックス取得時刻", "인덱스 조회 시간", "وقت جلب بيانات الفهرس"],
  "Four test tokens \u00b7 Indexing can lag": ["Cuatro tokens de prueba · El índice puede tardar en actualizarse", "Quatre jetons de test · L’index peut avoir du retard", "Vier Test-Token · Index kann verzögert sein", "நான்கு சோதனை டோக்கன்கள் · தரவு புதுப்பிப்பில் தாமதம் ஏற்படலாம்", "चार टेस्ट टोकन · इंडेक्स में देरी हो सकती है", "四种测试代币 · 索引可能延迟", "テストトークン4種 · 反映に遅れが生じる場合があります", "테스트 토큰 4종 · 반영이 지연될 수 있음", "أربعة رموز اختبار · قد تتأخر الفهرسة"],
  "Connect your wallet to view your activity.": ["Conecta tu billetera para ver tu actividad.", "Connectez votre portefeuille pour voir votre activité.", "Verbinden Sie Ihre Wallet, um Ihre Aktivitäten zu sehen.", "உங்கள் செயல்பாட்டைக் காண வாலெட்டை இணைக்கவும்.", "अपनी गतिविधि देखने के लिए वॉलेट जोड़ें।", "连接钱包查看动态。", "履歴を見るにはウォレットを接続してください。", "활동을 보려면 지갑을 연결하세요.", "اربط محفظتك لعرض نشاطك."],
  "Compare posted offers and requests across token pairs.": ["Compara ofertas y solicitudes publicadas para distintos pares de tokens.", "Comparez les offres et les demandes publiées par paire de jetons.", "Vergleichen Sie Angebote und Anfragen für verschiedene Token-Paare.", "டோக்கன் ஜோடிகளுக்கான சலுகைகளையும் கோரிக்கைகளையும் ஒப்பிடவும்.", "अलग-अलग टोकन जोड़ियों के प्रकाशित प्रस्तावों और अनुरोधों की तुलना करें।", "比较不同代币对的出借报价和借款请求。", "トークンペアごとに貸出条件と借入申込を比較できます。", "토큰 페어별로 게시된 제안과 요청을 비교하세요.", "قارن عروض الإقراض وطلبات الاقتراض المنشورة لأزواج الرموز."],
  "Newest first \u00b7 Selected networks": ["Más recientes primero · Redes seleccionadas", "Plus récents en premier · Réseaux sélectionnés", "Neueste zuerst · Ausgewählte Netzwerke", "புதியவை முதலில் · தேர்ந்தெடுத்த நெட்வொர்க்குகள்", "सबसे नए पहले · चुने गए नेटवर्क", "最新优先 · 所选网络", "新しい順 · 選択したネットワーク", "최신순 · 선택한 네트워크", "الأحدث أولًا · الشبكات المحددة"],
  "No matching public orders in the loaded markets.": ["No hay órdenes públicas coincidentes en los mercados cargados.", "Aucun ordre public correspondant sur les marchés chargés.", "Keine passenden öffentlichen Aufträge in den geladenen Märkten.", "ஏற்றப்பட்ட சந்தைகளில் பொருந்தும் பொது ஆணைகள் இல்லை.", "लोड किए गए बाज़ारों में कोई मेल खाता सार्वजनिक ऑर्डर नहीं है।", "已加载的市场中没有匹配的公开订单。", "読み込んだ市場に該当する公開注文はありません。", "불러온 시장에 일치하는 공개 주문이 없습니다.", "لا توجد طلبات عامة مطابقة في الأسواق المحمّلة."],
  "Counts unavailable": ["Cifras no disponibles", "Chiffres indisponibles", "Zahlen nicht verfügbar", "எண்ணிக்கை கிடைக்கவில்லை", "आँकड़े उपलब्ध नहीं हैं", "暂无统计数据", "件数を取得できません", "통계 없음", "الأعداد غير متاحة"],
  "Search the guide": ["Buscar en la guía", "Rechercher dans le guide", "Anleitung durchsuchen", "வழிகாட்டியில் தேடுக", "गाइड में खोजें", "搜索指南", "ガイドを検索", "가이드 검색", "البحث في الدليل"],
  "All topics": ["Todos los temas", "Tous les sujets", "Alle Themen", "அனைத்து தலைப்புகள்", "सभी विषय", "全部主题", "すべての項目", "모든 주제", "كل المواضيع"],
  "Order book": ["Libro de órdenes", "Carnet d’ordres", "Auftragsbuch", "ஆணைப் பட்டியல்", "ऑर्डर बुक", "订单簿", "注文一覧", "주문장", "سجل الطلبات"],
  "Rates": ["Tasas", "Taux", "Zinsen", "வட்டி விகிதங்கள்", "ब्याज दरें", "利率", "金利", "금리", "المعدلات"],
  "Loan history": ["Historial de préstamos", "Historique des prêts", "Kreditverlauf", "கடன் வரலாறு", "ऋण इतिहास", "借贷记录", "ローン履歴", "대출 내역", "سجل القروض"],
  "Risk": ["Riesgo", "Risque", "Risiko", "அபாயம்", "जोखिम", "风险", "リスク", "위험", "المخاطر"],

  'Filters and recent markets': ['Filtros y mercados recientes','Filtres et marchés récents','Filter und zuletzt besuchte Märkte','வடிகட்டிகளும் சமீபத்திய சந்தைகளும்','फ़िल्टर और हाल के बाज़ार','筛选与最近访问的市场','絞り込みと最近の市場','필터 및 최근 시장','عوامل التصفية والأسواق الأخيرة'],
  'Loan asset': ['Activo del préstamo','Actif du prêt','Darlehenswert','கடன் சொத்து','ऋण की संपत्ति','借贷资产','貸借資産','대출 자산','أصل القرض'],
  'Collateral asset': ['Activo en garantía','Actif en garantie','Sicherheit','பிணையச் சொத்து','गिरवी की संपत्ति','抵押资产','担保資産','담보 자산','أصل الضمان'],
  All: ['Todos','Tous','Alle','அனைத்தும்','सभी','全部','すべて','전체','الكل'],
  'Clear asset filters and search': ['Borrar filtros y búsqueda','Effacer les filtres et la recherche','Filter und Suche löschen','வடிகட்டிகளையும் தேடலையும் அழி','फ़िल्टर और खोज साफ़ करें','清除筛选和搜索','絞り込みと検索をクリア','필터 및 검색 지우기','مسح عوامل التصفية والبحث'],
  'Recent markets · this tab and selected networks': ['Mercados recientes · esta pestaña y redes seleccionadas','Marchés récents · cet onglet et les réseaux sélectionnés','Zuletzt besucht · dieser Tab und ausgewählte Netzwerke','சமீபத்திய சந்தைகள் · இந்தத் தாவல் மற்றும் தேர்ந்தெடுத்த வலைகள்','हाल के बाज़ार · इस टैब और चुने हुए नेटवर्क पर','最近的市场 · 当前标签页和所选网络','最近の市場 · このタブと選択したネットワーク','최근 시장 · 현재 탭과 선택한 네트워크','الأسواق الأخيرة · علامة التبويب هذه والشبكات المحددة'],
  'No recent markets here.': ['No hay mercados recientes.','Aucun marché récent.','Keine zuletzt besuchten Märkte.','சமீபத்திய சந்தைகள் இல்லை.','कोई हाल का बाज़ार नहीं है।','暂无最近访问的市场。','最近の市場はありません。','최근 시장이 없습니다.','لا توجد أسواق حديثة هنا.'],
  'No matching markets.': ['No hay mercados coincidentes.','Aucun marché correspondant.','Keine passenden Märkte.','பொருந்தும் சந்தைகள் இல்லை.','कोई मेल खाता बाज़ार नहीं है।','没有匹配的市场。','該当する市場はありません。','일치하는 시장이 없습니다.','لا توجد أسواق مطابقة.'],
  Settings: ['Configuración','Réglages','Einstellungen','அமைப்புகள்','सेटिंग्स','设置','設定','설정','الإعدادات'],
  Appearance: ['Apariencia','Apparence','Darstellung','தோற்றம்','दिखावट','外观','外観','화면','المظهر'],
  System: ['Sistema','Système','System','சாதனம்','सिस्टम','系统','システム','시스템','النظام'],
  Light: ['Claro','Clair','Hell','வெளிர்','हल्का','浅色','ライト','밝게','فاتح'],
  Dark: ['Oscuro','Sombre','Dunkel','அடர்','गहरा','深色','ダーク','어둡게','داكن'],
  'Account controls': ['Controles de cuenta','Contrôles du compte','Kontoeinstellungen','கணக்கு அமைப்புகள்','खाता नियंत्रण','账户控制','アカウント管理','계정 관리','إعدادات الحساب'],
  'Market access': ['Acceso al mercado','Accès au marché','Marktzugang','சந்தை அணுகல்','बाज़ार की पहुँच','市场访问','市場へのアクセス','시장 접근','الوصول إلى السوق'],
  Active: ['Activos','Actifs','Aktiv','செயலில்','सक्रिय','活跃','アクティブ','활성','نشطة'],
  Name: ['Nombre','Nom','Name','பெயர்','नाम','名称','名前','이름','الاسم'],
  'Sort markets': ['Ordenar mercados','Trier les marchés','Märkte sortieren','சந்தைகளை வரிசைப்படுத்து','बाज़ार क्रम','市场排序','市場の並べ替え','시장 정렬','ترتيب الأسواق'],
  'Pairs with orders': ['Pares con órdenes','Paires avec ordres','Paare mit Aufträgen','ஆணைகள் உள்ள ஜோடிகள்','ऑर्डर वाले जोड़े','有订单的交易对','注文のあるペア','주문이 있는 쌍','أزواج لها طلبات'],
  'Include empty pairs': ['Incluir pares vacíos','Inclure les paires vides','Leere Paare anzeigen','காலி ஜோடிகளையும் காட்டு','खाली जोड़े दिखाएँ','显示空交易对','空のペアも表示','빈 쌍 포함','عرض الأزواج الفارغة'],
  Offered: ['Ofrecido','Offre','Angeboten','வழங்குவது','प्रस्तावित','供应量','提供額','제공액','المعروض'],
  Requested: ['Solicitado','Demandé','Angefragt','கோரியது','अनुरोधित','需求量','希望額','요청액','المطلوب'],
} as const
const locales = ['es','fr','de','ta','hi','zh','ja','ko','ar'] as const
export function missingLabels() {
  return languages.flatMap(lang => {
    const missing = [phrases, discovery].flatMap(group => {
      const values = group[lang].split('|')
      return group.en.split('|').filter((_,i) => !values[i]?.trim())
    })
    return missing.concat(Object.keys(displayLabels).filter(key => !translate(lang,key).trim() ||
      (lang !== 'en' && !displayLabels[key as keyof typeof displayLabels][locales.indexOf(lang)]?.trim())))
  })
}
