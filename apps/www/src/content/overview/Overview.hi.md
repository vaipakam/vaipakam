# Vaipakam में आपका स्वागत है

Vaipakam एक vault-to-vault lending प्लेटफ़ॉर्म है। आप assets lend करके
interest कमा सकते हैं। आप assets borrow करके collateral जमा कर सकते
हैं। आप NFTs rent पर दे सकते हैं, और owner को daily fees मिलती हैं।
हर चीज़ सीधे दो wallets के बीच होती है; smart contracts loan या
rental समाप्त होने तक assets को vault में सुरक्षित रखते हैं।

यह पेज आपका **friendly tour** है। अगर आप तकनीकी गहराई चाहते हैं, तो
हर screen की मदद के लिए **User Guide** tab देखें, या पूरे whitepaper
के लिए **Technical** tab खोलें। अगर आप बस यह समझना चाहते हैं कि
"यह क्या है और मैं इसे कैसे इस्तेमाल करूं" — तो आगे पढ़ें।

---

## आप क्या कर सकते हैं

Vaipakam चार तरह के लोगों के लिए है:

- **Lenders** — आपके पास कोई asset (USDC, ETH, USDT, आदि) idle पड़ा
  है। आप चाहते हैं कि वह सुरक्षित रहते हुए interest कमाए। आप lender
  offer post करते हैं; borrower उसे accept करता है; और आप अपनी terms
  पर interest कमाते हैं।
- **Borrowers** — आपको कुछ दिनों, हफ्तों या महीनों के लिए cash चाहिए,
  लेकिन आप अपना collateral बेचना नहीं चाहते। शायद आपको लगता है कि
  उसकी value बढ़ेगी, या वह ऐसा NFT है जिससे आप अलग नहीं होना चाहते।
  आप collateral post करते हैं, loan लेते हैं, और agreed rate पर repay
  करते हैं।
- **NFT owners** — आपके पास कोई valuable NFT है जो game या app में
  utility देता है। उसे बेचना उस utility को हमेशा के लिए खो देना होगा।
  उसे rent पर देकर कोई और कुछ दिनों तक उसका उपयोग कर सकता है, जबकि
  ownership आपके पास रहती है और आपको daily rent मिलता है।
- **NFT renters** — आप किसी NFT (game asset, membership pass, domain)
  का temporary access चाहते हैं, पर पूरा price नहीं देना चाहते। आप उसे
  rent करते हैं, rental window में उपयोग करते हैं, और asset owner के
  पास ही रहता है।

Sign up नहीं। Profile भरना नहीं। Wallet connect करें और आप lend,
borrow या rent कर सकते हैं।

---

## Loan कैसे काम करता है (ठोस उदाहरण)

मान लीजिए आपके Base wallet में **1,000 USDC** है और आप उस पर interest
कमाना चाहते हैं। पूरा lifecycle कुछ ऐसा दिखता है।

### Step 1 — Offer बनाना

आप Vaipakam app खोलते हैं, wallet connect करते हैं, और **Create
Offer** पर click करते हैं। आप lender हैं, इसलिए आप ये details भरते
हैं:

- मैं **1,000 USDC** lend कर रहा हूं
- मुझे **8% APR** चाहिए
- Acceptable collateral: **WETH**, **maximum 70% LTV** के साथ
- Loan duration: **30 days**

आप एक transaction sign करते हैं। आपके 1,000 USDC आपके wallet से आपके
**Vaipakam Vault** में जाते हैं — एक private vault जिसे केवल आप
control करते हैं। कोई borrower आपकी offer accept करे, तब तक funds
वहीं रहते हैं।

### Step 2 — Borrower accept करता है

शायद एक घंटे बाद कोई और आपकी offer को **Offer Book** में देखता है।
उसके पास WETH है और वह उसके against एक महीने के लिए USDC borrow करना
चाहता है। वह **Accept** पर click करता है और, मान लीजिए, $1,500 के
बराबर WETH post करता है। यह लगभग 67% LTV है — आपकी 70% cap से नीचे,
इसलिए offer accept हो जाती है।

Accept होते ही:

- आपके 1,000 USDC आपके vault से उसके vault में जाते हैं
- उसका WETH collateral के रूप में उसके vault में lock हो जाता है
- आप दोनों को position NFT मिलता है — आपका कहता है "मुझे 1,000 USDC
  + interest मिलना है"; उसका कहता है "repay करने पर मेरा WETH मुझे
  वापस मिलना है"
- Loan clock चलना शुरू हो जाता है

Loaned amount से एक छोटी **Loan Initiation Fee** (नीचे fees देखें) ली जाती है और
protocol treasury को भेजी जाती है। इसलिए borrower को 1,000 नहीं, `{liveValue:exampleBorrowerReceives}`
USDC मिलते हैं। (**VPFI** रखने पर यह fee कम हो जाती है — बशर्ते borrower ने
discount सेटिंग चालू कर रखी हो और उधार दिया गया asset liquid हो — इसलिए
उसे 1,000 में से ज़्यादा मिलता है। Discount fee में से ही कट जाता है,
बाद में लौटाया नहीं जाता। VPFI के बारे में नीचे और है।)

### Step 3 — समय बीतता है; borrower repay करता है

30 दिनों के बाद borrower को principal plus interest repay करना होता
है:

```
Interest = 1,000 USDC × 8% × (30 / 365) = ~6.58 USDC
```

वह **Repay** पर click करता है, transaction sign करता है, और 1,006.58
USDC loan settlement में move होते हैं। इसमें से:

- आपको **`{liveValue:exampleLenderNet}` USDC** मिलते हैं (principal + interest, interest
  वाले हिस्से पर केवल `{liveValue:treasuryFeeBps}`% ब्याज शुल्क घटाकर)
- Treasury को **`{liveValue:exampleTreasuryYieldFee}` USDC** ब्याज शुल्क के रूप में मिलते हैं
- Borrower का WETH unlock हो जाता है

ये आंकड़े cent तक round किए गए हैं। सटीक interest 6.575342 USDC है और
सटीक ब्याज शुल्क `{liveValue:exampleTreasuryYieldFeeExact}` USDC, इसलिए एक round किए गए आंकड़े से दूसरा
घटाने पर आप एक cent दूर रह जाते हैं — protocol बिना round किए amounts
पर settle करता है।

आपके dashboard पर **Claim** button दिखता है। आप click करते हैं और
`{liveValue:exampleLenderNet}` USDC आपके अपने vault में move हो जाते हैं।
Borrower claim करता है, उसका WETH उसके अपने vault में लौटता है, और loan
close हो जाता है।

### Step 4 — अगर borrower repay नहीं करता तो?

दो चीज़ें गलत हो सकती हैं, और protocol दोनों को automatically handle
करता है।

**Collateral price loan के बीच में crash हो जाता है।** Vaipakam हर
loan का **Health Factor** track करता है — एक single number जो
collateral value को debt से compare करता है। अगर यह 1.0 से नीचे चला
जाता है, तो कोई भी — हां, कोई भी, यहां तक कि कोई passing bot भी —
**Liquidate** call कर सकता है। Protocol collateral को तीन DEX
aggregators तक route करता है (0x, 1inch, Uniswap), best
fill लेता है, आपको owed amount pay करता है, liquidator को छोटा bonus
देता है, और जो भी leftover हो उसे borrower को लौटा देता है।

**Borrower due date के बाद गायब हो जाता है।** Configurable **grace
period** के बाद (short loans के लिए एक घंटा, year-long loans के लिए
दो हफ्ते), कोई भी **Default** call कर सकता है। वही liquidation path
चलता है।

Rare cases में — जब हर aggregator bad price देता है, या collateral
बहुत ज़्यादा crash हो चुका होता है — protocol खराब market में *dump
करने से इंकार* करता है। इसके बदले आपको collateral itself plus एक छोटा
premium मिलता है, और आप उसे hold कर सकते हैं या जब चाहें sell कर सकते
हैं। यह **fallback path** पहले से documented है और loan terms के
हिस्से के रूप में आप इसे accept करते हैं।

### Step 5 — कोई भी repay कर सकता है

अगर कोई friend या delegated keeper आपके borrower का loan pay off
करना चाहता है, तो वह कर सकता है। Collateral फिर भी borrower को ही
वापस जाता है (helpful third party को नहीं)। यह one-way door है:
किसी और का loan pay करने से आपको उसका collateral नहीं मिलता।

---

## NFT rentals कैसे काम करते हैं

Flow loan जैसा ही है, बस दो differences हैं:

- **NFT vault में रहता है**; renter उसे सीधे hold नहीं करता। इसके
  बजाय protocol **ERC-4907** का इस्तेमाल करके rental window के लिए
  renter को NFT पर "user rights" देता है। Compatible games और apps
  user rights पढ़ते हैं, इसलिए renter NFT को own किए बिना play, log
  in या उसकी utility use कर सकता है।
- **Daily fees prepaid pool से auto-deduct होती हैं।** Renter पूरी
  rental upfront plus 5% buffer prepay करता है। हर दिन protocol उस
  दिन की fee owner को release करता है। अगर renter जल्दी end करना
  चाहता है, तो unused days refund होते हैं।

Rental end होने पर (expiry या default से), NFT owner के vault में
वापस जाता है। Owner फिर उसे re-list कर सकता है या अपने wallet में
claim back कर सकता है।

---

## Protocol क्या करता है, और कौन-सा risk बाकी रहता है

Vaipakam पर lending और borrowing में risk है: smart-contract bugs, price moves और कम liquidity वाले markets, सभी से आपको पैसे का नुकसान हो सकता है। Protocol में कई built-in layers हैं, और हर एक की अपनी सीमाएँ हैं:

- **Per-user vault.** आपके assets आपकी अपनी vault में रहते हैं, जो आपके wallet का smart contract है, और वे कभी दूसरे users के funds के साथ नहीं मिलाए जाते। उसमें से सिर्फ़ आप withdraw कर सकते हैं। Platform उसमें रखी चीज़ें सिर्फ़ उन loans और offers के तहत move करता है जिन पर आप सहमत होते हैं, और vault के code में कोई भी बदलाव लागू होने से कम से कम 7 दिन पहले announce किया जाता है। Pause, account protection या withdrawal limit किसी withdrawal में देरी कर सकते हैं।
- **Health Factor enforcement.** Loan तभी start हो सकता है जब
  origination पर collateral loan value का कम से कम 1.5× हो। अगर loan
  के बीच में price borrower के खिलाफ move करता है, तो collateral debt
  से कम होने से पहले कोई भी liquidate कर सकता है — lender की
  protection के लिए।
- **Multi-source price oracle.** Prices पहले Chainlink से आते हैं,
  फिर Tellor, API3 और DIA के साथ cross-check होते हैं। अगर वे
  configured threshold से ज्यादा disagree करते हैं, तो loan open
  नहीं हो सकता और ongoing position unfairly liquidate नहीं हो सकती।
  Fake price बनाने के लिए attacker को **same block में कई independent
  oracles** corrupt करने होंगे।
- **Slippage cap.** Liquidations collateral को 6% से ज्यादा slippage
  पर dump करने से refuse करती हैं। अगर market बहुत thin है, तो
  protocol fallback करके आपको collateral directly देता है।
- **L2 sequencer awareness.** L2 chains पर, जब chain का sequencer
  downtime से अभी-अभी वापस आया हो, liquidation थोड़ी देर pause होती
  है ताकि attackers stale-price window का इस्तेमाल करके आपको नुकसान
  न पहुंचा सकें।
- **Pause switches.** हर contract में emergency pause levers हैं ताकि
  operator कुछ गलत दिखने पर seconds में new business रोक सके, जबकि
  existing users अपनी positions safely wind down कर सकें।
- **Mainnet से पहले ऑडिट लंबित।** Mainnet लॉन्च से पहले थर्ड-पार्टी सुरक्षा समीक्षा आवश्यक है। ऑडिट रिपोर्ट उपलब्ध होने पर प्रकाशित की जाएँगी। कोई bug bounty कार्यक्रम नहीं चलाया जाता।

फिर भी आपको समझना चाहिए कि आप किस चीज़ के लिए sign कर रहे हैं। हर
loan से पहले आने वाला combined **risk consent** पढ़ें — यह
abnormal-market fallback path और illiquid collateral के in-kind
settlement path को समझाता है। Consent box tick किए बिना app आपको
accept नहीं करने देगा।

---

## लागत कितनी है?

सिर्फ दो fees हैं, और दोनों छोटी हैं:

- **ब्याज शुल्क — `{liveValue:treasuryFeeBps}`%** उस **interest** का
  जो आप lender के रूप में कमाते हैं (principal का नहीं)। 1,000 USDC
  के 30-day 8% APR loan पर lender ~6.58 USDC interest कमाता है,
  जिसमें से ~0.132 USDC default rate पर ब्याज शुल्क है।
- **Loan Initiation Fee** — lending amount का हिस्सा, जो loan की
  अवधि के हर दिन के हिसाब से गिना जाता है, origination पर borrower द्वारा paid: पहले
  `{liveValue:lifFirstPeriodDays}` दिनों पर `{liveValue:loanInitiationFeeBps}`%, प्रतिदिन के हिसाब से, फिर उसके बाद
  के हर दिन के लिए `{liveValue:lifYearlyBps}`% सालाना, प्रतिदिन के हिसाब से,
  और अवधि के हर साल के लिए कभी भी `{liveValue:lifYearlyLimitBps}`% से ज़्यादा नहीं, प्रतिदिन के हिसाब से। ऊपर के 30-दिन
  1,000 USDC loan पर यह `{liveValue:exampleInitiationFee}` USDC है।

दोनों fees को vault में VPFI hold करके **`{liveValue:tier4DiscountBps}`%
तक discount** किया जा सकता है (नीचे देखें)। Default या liquidation पर
recovered interest पर कोई ब्याज शुल्क collect नहीं होती — protocol
failed loan से profit नहीं करता।

कोई withdrawal fees नहीं, कोई idle fees नहीं, कोई streaming fees
नहीं, principal पर कोई "performance" fees नहीं। Protocol सिर्फ ऊपर
बताई गई दो fees लेता है।

> **Blockchain network gas fee पर note।** जब आप offer create
> करते हैं, loan accept करते हैं, repay करते हैं, claim करते हैं,
> या कोई और on-chain action करते हैं, तब आप blockchain validators
> को एक छोटी **network gas fee** भी pay करते हैं जो आपकी
> transaction को block में include करते हैं। वह gas fee network
> को जाती है, **Vaipakam को नहीं** — यह वही fee है जो आप उसी chain
> पर कोई भी token भेजने पर pay करते। यह amount chain और उस वक्त
> की network congestion पर depend करती है, आपके loan के size पर
> नहीं। ऊपर बताई गई protocol fees (ब्याज शुल्क
> `{liveValue:treasuryFeeBps}`%, Loan Initiation Fee)
> पूरी तरह network gas से अलग
> हैं और सिर्फ यही दो charges protocol खुद collect करता है।

---

## VPFI क्या है?

**VPFI** Vaipakam का protocol token है। यह दो काम करता है:

### 1. Fee discounts

अगर आप किसी chain पर अपने vault में VPFI hold करते हैं, तो उस chain
पर जिन loans में आप participate करते हैं उनकी protocol fees पर
discount मिलता है:

| Vault में VPFI | Fee discount |
|---|---|
| `{liveValue:tier1Min}` – `{liveValue:tier2Min}` (excl.) | `{liveValue:tier1DiscountBps}`% |
| `{liveValue:tier2Min}` – `{liveValue:tier3Min}` (excl.) | `{liveValue:tier2DiscountBps}`% |
| `{liveValue:tier3Min}` – `{liveValue:tier4Min}` | `{liveValue:tier3DiscountBps}`% |
| `{liveValue:tier4Min}` से ऊपर | `{liveValue:tier4DiscountBps}`% |

Discounts lender और borrower दोनों fees पर लागू होते हैं। आपका tier
**हाल की एक window में — ज़्यादा से ज़्यादा 30 दिन, और आपका मौजूदा
holding जिस दिन से शुरू हुई उसी से गिनी हुई — आपने जो hold किया, उसका
time-weighted average** होता है। फिर उसे **उस holding के शुरू होने के
बाद से आप जिस सबसे नीचे के tier तक गिरे, वहीं तक घटा दिया जाता है** —
यह पीछे 30 दिन तक देखता है, गिरावट तब भी गिनी जाती है जब आप उसी दिन
दोबारा top up कर लें, और यह look-back ऊपर वाली averaging window से अलग
अपना history है। जब तक आप **लगातार** शून्य से ऊपर का balance कम-से-कम
तय दिनों तक hold नहीं करते, तब तक कोई discount मिलता ही नहीं; balance
शून्य होते ही वह घड़ी फिर से शुरू हो जाती है। window और वह minimum,
दोनों protocol की settings हैं।

इसलिए loan end होने से ठीक पहले top up करने से कोई फ़ायदा नहीं। ध्यान
दीजिए कि काम कौन सा नियम करता है: अगर आप पहले से hold कर रहे हैं तो
minimum period पहले ही पूरा हो चुका है और वह रास्ता नहीं रोकता — यह
सबसे नीचे के tier वाला नियम है जो आपकी rate को उसी पर रखता है जो आपने
सच में बनाए रखी।

### 2. Platform interaction rewards

हर दिन, VPFI का एक fixed pool lenders और borrowers में उस **interest**
के proportion में distribute होता है जो protocol से गुजरा। अगर आपने
lender के रूप में interest earn किया, या borrower के रूप में cleanly
interest pay किया (no late fees, no default), तो आपको अपना share
मिलता है।

Reward pool पहले छह महीनों में सबसे बड़ा होता है और सात साल में
धीरे-धीरे taper होता है। Early users को सबसे बड़े emissions मिलते
हैं।

### VPFI कैसे पाएं

दो रास्ते:

- **Earn it** — participate करके (ऊपर बताए interaction rewards)।
- **Bridge it** — VPFI एक Chainlink CCIP CCT token है, इसलिए official
  bridge का इस्तेमाल करके supported chains के बीच move करता है। आप VPFI
  को open market पर भी हासिल कर सकते हैं जहां वह trade होता है।

---

## किन chains पर?

Vaipakam हर supported chain पर independent deployment के रूप में चलता
है: **Ethereum**, **Base**, **Arbitrum**, **Optimism**, **Polygon**, **BNB Chain**।

Base पर open हुआ loan Base पर ही settle होता है। Arbitrum पर open हुआ
loan Arbitrum पर ही settle होता है। Cross-chain debt नहीं है। Chains
के बीच सिर्फ VPFI token और daily reward denominator cross करते हैं,
ताकि busy और quiet chains के बीच rewards fair रहें।

---

## कहां से शुरू करें

अगर आप **lend** करना चाहते हैं:

1. Vaipakam app खोलें और wallet connect करें।
2. **Create Offer** पर जाएं, "Lender" चुनें।
3. अपना asset, amount, APR, accepted collateral और duration set करें।
4. दो transactions sign करें (एक approval, एक create) और आपकी offer
   live हो जाती है।
5. Borrower के accept करने का इंतज़ार करें। Dashboard आपके active
   loans दिखाता है।

अगर आप **borrow** करना चाहते हैं:

1. App खोलें, wallet connect करें।
2. **Offer Book** में ऐसी offer browse करें जो आपके collateral और
   आपके pay कर सकने वाले APR से match करती हो।
3. **Accept** पर click करें, दो transactions sign करें, और loan amount
   आपके अपने vault में आ जाता है (Loan Initiation Fee घटाकर)।
4. Due date plus grace period से पहले repay करें। आपका collateral
   आपके अपने vault में unlock हो जाता है।

अगर आप **NFT rent या list** करना चाहते हैं:

Flow वही है, लेकिन **Create Offer** page पर आप ERC-20 lending की जगह
"NFT rental" चुनते हैं। Form आपको step by step guide करेगा।

अगर आप सिर्फ **अपनी protocol fees कम** करना चाहते हैं, तो VPFI को
**Dashboard** page पर अपने vault में deposit करें। बस इतना ही — आपका
fee-discount tier उसी moment से automatically लागू हो जाता है।

---

## हम क्या *नहीं* करते

कुछ चीज़ें जो दूसरे DeFi platforms करते हैं और हम जानबूझकर **नहीं**
करते:

- **No pooled lending.** हर loan दो specific wallets के बीच होता है,
  उन terms के साथ जिन पर दोनों ने sign किया है। कोई shared liquidity
  pool नहीं, कोई utilization curve नहीं, कोई surprise rate spikes नहीं।
- **No proxy custody.** आपके assets आपके अपने vault में रहते हैं,
  shared vault में नहीं। Protocol उन्हें सिर्फ उन actions पर move
  करता है जिन्हें आप sign करते हैं।
- **No surprise upgrades.** Vault upgrades gated हैं; mandatory
  upgrades app में दिखते हैं ताकि आप उन्हें explicitly apply करें।
  आपके vault को आपके पीछे से rewrite नहीं किया जाता।

---

## और जानना चाहते हैं?

- **User Guide** tab app की हर screen को card-by-card समझाता है।
  "यह button क्या करता है?" जैसे सवालों के लिए अच्छा है।
- **Technical** tab पूरा whitepaper है। "Liquidation engine असल में
  कैसे काम करता है?" जैसे सवालों के लिए अच्छा है।
- **FAQ** page सबसे common one-liners संभालता है।
- Discord और GitHub repo दोनों app footer से linked हैं।

यही Vaipakam है। Wallet connect करें और आप अंदर हैं।
