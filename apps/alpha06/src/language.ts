import { LOCALE_NATIVE_LABELS } from '../../../packages/i18n/src/localeDisplay.ts'
import { applyDocumentDirection } from '../../../packages/i18n/src/rtl.ts'
const phrases = {
  en: 'Home|Markets|Orders|Portfolio|Activity|What would you like to do?|Lend|Borrow|Rent|Earn interest on your tokens.|Use collateral to borrow tokens.|Explore NFT usage rights.|Explore markets|All markets|All networks|Protocol overview|Connect wallet|Language|Transaction details are in English.',
  es: 'Inicio|Mercados|Órdenes|Cartera|Actividad|¿Qué quieres hacer?|Prestar|Pedir prestado|Alquilar|Gana intereses sobre tus tokens.|Usa una garantía para obtener un préstamo.|Explora los derechos de uso de NFT.|Explorar mercados|Todos los mercados|Todas las redes|Resumen del protocolo|Conectar cartera|Idioma|Los detalles de las transacciones están en inglés.',
  fr: 'Accueil|Marchés|Ordres|Portefeuille|Activité|Que souhaitez-vous faire ?|Prêter|Emprunter|Louer|Percevez des intérêts sur vos jetons.|Empruntez avec une garantie.|Explorez les droits d’usage des NFT.|Explorer les marchés|Tous les marchés|Tous les réseaux|Aperçu du protocole|Connecter|Langue|Les détails des transactions sont en anglais.',
  de: 'Start|Märkte|Aufträge|Portfolio|Aktivität|Was möchten Sie tun?|Verleihen|Leihen|Mieten|Verdienen Sie Zinsen auf Ihre Token.|Hinterlegen Sie Sicherheiten für einen Kredit.|Nutzungsrechte für NFTs entdecken.|Märkte entdecken|Alle Märkte|Alle Netzwerke|Protokollübersicht|Wallet verbinden|Sprache|Transaktionsdetails sind auf Englisch.',
  ta: 'முகப்பு|சந்தைகள்|ஆணைகள்|தொகுப்பு|செயல்பாடு|என்ன செய்ய விரும்புகிறீர்கள்?|கடன் கொடுக்க|கடன் வாங்க|வாடகை|டோக்கன்களுக்கு வட்டி பெறுங்கள்.|பிணையம் வைத்து கடன் வாங்குங்கள்.|NFT பயன்பாட்டு உரிமைகளைக் காணுங்கள்.|சந்தைகளைப் பார்க்க|அனைத்து சந்தைகள்|அனைத்து வலைகள்|நெறிமுறை கண்ணோட்டம்|பணப்பையை இணைக்க|மொழி|பரிவர்த்தனை விவரங்கள் ஆங்கிலத்தில் உள்ளன.',
  hi: 'होम|बाज़ार|ऑर्डर|पोर्टफ़ोलियो|गतिविधि|आप क्या करना चाहेंगे?|उधार दें|उधार लें|किराया|अपने टोकन पर ब्याज कमाएँ।|गिरवी रखकर टोकन उधार लें।|NFT के उपयोग अधिकार देखें।|बाज़ार देखें|सभी बाज़ार|सभी नेटवर्क|प्रोटोकॉल का सारांश|वॉलेट जोड़ें|भाषा|लेनदेन का विवरण अंग्रेज़ी में है।',
  zh: '首页|市场|订单|资产|动态|您想做什么？|借出|借入|租赁|借出代币赚取利息。|抵押资产借入代币。|了解 NFT 使用权。|探索市场|全部市场|全部网络|协议概览|连接钱包|语言|交易详情为英文。',
  ja: 'ホーム|市場|注文|資産|履歴|何をしますか？|貸す|借りる|レンタル|トークンで利息を得る。|担保を使ってトークンを借りる。|NFT の利用権を見る。|市場を見る|すべての市場|全ネットワーク|プロトコル概要|ウォレット接続|言語|取引の詳細は英語で表示されます。',
  ko: '홈|시장|주문|자산|활동|무엇을 하시겠어요?|빌려주기|빌리기|대여|토큰으로 이자를 받으세요.|담보로 토큰을 빌리세요.|NFT 사용권을 살펴보세요.|시장 탐색|모든 시장|모든 네트워크|프로토콜 개요|지갑 연결|언어|거래 세부 정보는 영어로 표시됩니다.',
  ar: 'الرئيسية|الأسواق|الطلبات|المحفظة|النشاط|ماذا تود أن تفعل؟|إقراض|اقتراض|تأجير|اكسب فائدة على رموزك.|اقترض رموزًا مقابل ضمان.|استكشف حقوق استخدام NFT.|استكشف الأسواق|كل الأسواق|كل الشبكات|نظرة عامة على البروتوكول|ربط المحفظة|اللغة|تفاصيل المعاملات باللغة الإنجليزية.',
}
export type Language = keyof typeof phrases
export const languages = Object.keys(phrases) as Language[]
export const label = (l: Language) => LOCALE_NATIVE_LABELS[l]
export function detect(value: string): Language {
  const l = value.toLowerCase().split('-')[0] as Language
  return languages.includes(l) ? l : 'en'
}
export function translate(lang: Language, key: string) {
  const index = phrases.en.split('|').indexOf(key)
  return phrases[lang].split('|')[index] || key
}
export function initial() {
  let lang = detect(navigator.language)
  try {
    lang = detect(localStorage.getItem('alpha06.language') || lang)
  } catch {}
  applyDocumentDirection(lang)
  return lang
}
export function remember(lang: Language) {
  try {
    localStorage.setItem('alpha06.language', lang)
  } catch {}
  applyDocumentDirection(lang)
}
