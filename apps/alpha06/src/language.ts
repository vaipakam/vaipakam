import { readCookie, writeCookie, LANG_COOKIE } from '../../../packages/lib/src/crossDomainPref.ts'
import { LOCALE_NATIVE_LABELS } from '../../../packages/i18n/src/localeDisplay.ts'
import { applyDocumentDirection } from '../../../packages/i18n/src/rtl.ts'
const phrases = {
  en: 'Skip to content|Main navigation|Home|Markets|Orders|Portfolio|Activity|What would you like to do?|Lend|Borrow|Rent|Offer tokens at a fixed annual rate.|Use collateral to borrow tokens.|Explore NFT usage rights.|Explore markets|All markets|All networks|Protocol overview|Connect wallet|Language|Transaction details are in English.|User guide|Insights',
  es: 'Saltar al contenido|Navegación principal|Inicio|Mercados|Órdenes|Cartera|Actividad|¿Qué quieres hacer?|Prestar|Pedir prestado|Alquilar|Ofrece tokens a una tasa anual fija.|Usa una garantía para obtener un préstamo.|Explora los derechos de uso de NFT.|Explorar mercados|Todos los mercados|Todas las redes|Resumen del protocolo|Conectar cartera|Idioma|Los detalles de las transacciones están en inglés.|Guía de usuario|Estadísticas',
  fr: 'Aller au contenu|Navigation principale|Accueil|Marchés|Ordres|Portefeuille|Activité|Que souhaitez-vous faire ?|Prêter|Emprunter|Louer|Proposez des jetons à taux annuel fixe.|Empruntez avec une garantie.|Explorez les droits d’usage des NFT.|Explorer les marchés|Tous les marchés|Tous les réseaux|Aperçu du protocole|Connecter|Langue|Les détails des transactions sont en anglais.|Guide|Statistiques',
  de: 'Zum Inhalt|Hauptnavigation|Start|Märkte|Aufträge|Portfolio|Aktivität|Was möchten Sie tun?|Verleihen|Leihen|Mieten|Token zum festen Jahreszins anbieten.|Hinterlegen Sie Sicherheiten für einen Kredit.|Nutzungsrechte für NFTs entdecken.|Märkte entdecken|Alle Märkte|Alle Netzwerke|Protokollübersicht|Wallet verbinden|Sprache|Transaktionsdetails sind auf Englisch.|Anleitung|Statistiken',
  ta: 'உள்ளடக்கத்திற்குச் செல்|முதன்மை வழிசெலுத்தல்|முகப்பு|சந்தைகள்|ஆணைகள்|தொகுப்பு|செயல்பாடு|என்ன செய்ய விரும்புகிறீர்கள்?|கடன் கொடுக்க|கடன் வாங்க|வாடகை|நிலையான ஆண்டு வட்டியில் டோக்கன்களை வழங்குங்கள்.|பிணையம் வைத்து கடன் வாங்குங்கள்.|NFT பயன்பாட்டு உரிமைகளைக் காணுங்கள்.|சந்தைகளைப் பார்க்க|அனைத்து சந்தைகள்|அனைத்து வலைகள்|நெறிமுறை கண்ணோட்டம்|பணப்பையை இணைக்க|மொழி|பரிவர்த்தனை விவரங்கள் ஆங்கிலத்தில் உள்ளன.|பயனர் வழிகாட்டி|புள்ளிவிவரங்கள்',
  hi: 'सामग्री पर जाएँ|मुख्य नेविगेशन|होम|बाज़ार|ऑर्डर|पोर्टफ़ोलियो|गतिविधि|आप क्या करना चाहेंगे?|उधार दें|उधार लें|किराया|निश्चित वार्षिक दर पर टोकन दें।|गिरवी रखकर टोकन उधार लें।|NFT के उपयोग अधिकार देखें।|बाज़ार देखें|सभी बाज़ार|सभी नेटवर्क|प्रोटोकॉल का सारांश|वॉलेट जोड़ें|भाषा|लेनदेन का विवरण अंग्रेज़ी में है।|उपयोगकर्ता गाइड|आँकड़े',
  zh: '跳至内容|主导航|首页|市场|订单|资产|动态|您想做什么？|借出|借入|租赁|以固定年利率出借代币。|抵押资产借入代币。|了解 NFT 使用权。|探索市场|全部市场|全部网络|协议概览|连接钱包|语言|交易详情为英文。|使用指南|统计',
  ja: '本文へ移動|メインナビゲーション|ホーム|市場|注文|資産|履歴|何をしますか？|貸す|借りる|レンタル|固定年利でトークンを貸し出す。|担保を使ってトークンを借りる。|NFT の利用権を見る。|市場を見る|すべての市場|全ネットワーク|プロトコル概要|ウォレット接続|言語|取引の詳細は英語で表示されます。|利用ガイド|統計',
  ko: '본문으로 이동|기본 탐색|홈|시장|주문|자산|활동|무엇을 하시겠어요?|빌려주기|빌리기|대여|고정 연이율로 토큰을 빌려주세요.|담보로 토큰을 빌리세요.|NFT 사용권을 살펴보세요.|시장 탐색|모든 시장|모든 네트워크|프로토콜 개요|지갑 연결|언어|거래 세부 정보는 영어로 표시됩니다.|사용 안내|통계',
  ar: 'انتقل إلى المحتوى|التنقل الرئيسي|الرئيسية|الأسواق|الطلبات|المحفظة|النشاط|ماذا تود أن تفعل؟|إقراض|اقتراض|تأجير|اعرض الرموز بمعدل سنوي ثابت.|اقترض رموزًا مقابل ضمان.|استكشف حقوق استخدام NFT.|استكشف الأسواق|كل الأسواق|كل الشبكات|نظرة عامة على البروتوكول|ربط المحفظة|اللغة|تفاصيل المعاملات باللغة الإنجليزية.|دليل المستخدم|الإحصاءات',
}
const discovery = {
  en: 'Fixed-rate markets|Search markets|All pairs|Watchlist|Open orders|Recent loans|NFT collateral|Rental market|NFT rentals|Borrow against an NFT|Rent out my NFT|Request a loan|Browse orders|Test collection|Token ID|Quantity|Daily rent|Loan amount|Annual rate|Term in days|Review terms|Check terms|View activity|Needs attention',
  es: 'Mercados a tipo fijo|Buscar mercados|Todos los pares|Favoritos|Órdenes abiertas|Préstamos recientes|Garantía NFT|Mercado de alquiler|Alquiler de NFT|Obtener un préstamo con un NFT|Ofrecer mi NFT|Solicitar préstamo|Ver órdenes|Colección de prueba|ID del token|Cantidad|Alquiler diario|Importe|Tasa anual|Plazo en días|Revisar condiciones|Ver condiciones|Ver actividad|Requiere atención',
  fr: 'Marchés à taux fixe|Rechercher|Toutes les paires|Favoris|Ordres ouverts|Prêts récents|Garantie NFT|Locations|Location de NFT|Emprunter avec un NFT|Proposer mon NFT|Demander un prêt|Voir les ordres|Collection de test|Identifiant du jeton|Quantité|Loyer quotidien|Montant du prêt|Taux annuel|Durée en jours|Vérifier les conditions|Voir les conditions|Voir l’activité|À vérifier',
  de: 'Festzinsmärkte|Märkte suchen|Alle Paare|Merkliste|Offene Aufträge|Letzte Kredite|NFT als Sicherheit|Mietmarkt|NFT-Miete|Mit NFT leihen|Mein NFT vermieten|Kredit anfragen|Aufträge ansehen|Testsammlung|Token-ID|Menge|Tagesmiete|Kreditbetrag|Jahreszins|Laufzeit in Tagen|Bedingungen prüfen|Details prüfen|Aktivität ansehen|Handlungsbedarf',
  ta: 'நிலையான வட்டிச் சந்தைகள்|சந்தைகளைத் தேடு|அனைத்து ஜோடிகள்|கவனிப்புப் பட்டியல்|திறந்த ஆணைகள்|சமீபத்திய கடன்கள்|NFT பிணையம்|வாடகைச் சந்தை|NFT வாடகை|NFT வைத்து கடன் வாங்க|என் NFT ஐ வாடகைக்கு விட|கடன் கோர|ஆணைகளைப் பார்க்க|சோதனைத் தொகுப்பு|டோக்கன் எண்|எண்ணிக்கை|தினசரி வாடகை|கடன் தொகை|ஆண்டு வட்டி|காலம் நாட்களில்|விதிகளைச் சரிபார்க்க|விதிகளைக் காண|செயல்பாட்டைக் காண|கவனம் தேவை',
  hi: 'निश्चित दर के बाज़ार|बाज़ार खोजें|सभी जोड़े|निगरानी सूची|खुले ऑर्डर|हाल के ऋण|NFT गिरवी|किराया बाज़ार|NFT किराया|NFT गिरवी रखकर ऋण लें|NFT किराए पर दें|ऋण का अनुरोध|ऑर्डर देखें|परीक्षण संग्रह|टोकन आईडी|मात्रा|दैनिक किराया|ऋण राशि|वार्षिक दर|अवधि दिनों में|शर्तें जाँचें|शर्तें देखें|गतिविधि देखें|ध्यान दें',
  zh: '固定利率市场|搜索市场|所有交易对|自选|未成交订单|近期贷款|NFT 抵押|租赁市场|NFT 租赁|抵押 NFT 借款|出租我的 NFT|申请贷款|浏览订单|测试系列|代币编号|数量|日租金|贷款金额|年利率|期限（天）|审核条款|查看条款|查看动态|待处理',
  ja: '固定金利市場|市場を検索|全ペア|お気に入り|未約定注文|最近のローン|NFT担保|レンタル市場|NFTレンタル|NFTを担保に借りる|NFTを貸し出す|借入を申し込む|注文を見る|テストコレクション|トークンID|数量|日額料金|借入額|年利|期間（日）|条件を確認|条件を見る|履歴を見る|要確認',
  ko: '고정금리 시장|시장 검색|모든 거래쌍|관심 목록|미체결 주문|최근 대출|NFT 담보|대여 시장|NFT 대여|NFT 담보 대출|내 NFT 빌려주기|대출 신청|주문 보기|테스트 컬렉션|토큰 ID|수량|일일 대여료|대출 금액|연이율|기간(일)|조건 검토|조건 확인|활동 보기|확인 필요',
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
  'Pairs with orders': ['Pares con órdenes','Paires avec ordres','Paare mit Aufträgen','ஆர்டர்கள் உள்ள ஜோடிகள்','ऑर्डर वाले जोड़े','有订单的交易对','注文のあるペア','주문이 있는 쌍','أزواج لها طلبات'],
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
