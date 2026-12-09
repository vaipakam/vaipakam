# Vaipakamへようこそ

Vaipakamは、vault-to-vaultのlendingプラットフォームです。資産を
lendしてinterestを得ることができます。資産をborrowする場合は
collateralを差し入れます。NFTをrentに出せば、ownerはdaily feesを
受け取れます。すべては2つのwalletの間で直接行われ、loanやrental
が終了するまで、smart contractsがassetsをvaultで保持します。

このページは**やさしい全体案内**です。技術的な詳細を知りたい場合
は、画面ごとの説明がある**User Guide**タブ、または完全なwhitepaper
を載せた**Technical**タブを見てください。まずは「これは何で、どう
使うのか」を知りたいだけなら、このまま読み進めてください。

---

## Vaipakamでできること

Vaipakamは、主に4種類のユーザーのためにあります。

- **Lenders** — USDC、ETH、USDTなど、使っていないassetを持って
  いる人です。安全性を保ちながら、そのassetにinterestを生ませたい
  とき、lender offerを出します。borrowerがそれをacceptすると、あなた
  の条件でinterestを得られます。
- **Borrowers** — 数日、数週間、数か月だけ資金が必要で、担保を
  売りたくない人です。値上がりを期待しているassetや、手放したくない
  NFTをcollateralにできます。collateralをpostし、loanを受け取り、
  agreed rateでrepayします。
- **NFT owners** — ゲーム内やアプリ内でutilityを持つ価値あるNFT
  を持っている人です。売却すると、そのutilityも失います。rentに
  出せば、ownershipを保ったまま、別の人に数日間使ってもらい、
  daily rentを受け取れます。
- **NFT renters** — game asset、membership pass、domainなどのNFTに
  一時的にアクセスしたい人です。full priceを払わずにrentし、rental
  windowの間だけ使えます。assetのownershipはownerに残ります。

登録は不要です。プロフィール入力もありません。walletをconnectすれば、
lend、borrow、rentを始められます。

---

## Loanの流れ（具体例）

Base上のwalletに**1,000 USDC**があるとします。これでinterestを得たい
場合、全体のlifecycleは次のようになります。

### Step 1 — Offerを作成する

Vaipakam appを開き、walletをconnectして、**Create Offer**をclick
します。あなたはlenderなので、次の内容を入力します。

- **1,000 USDC**をlendする
- **8% APR**を希望する
- Acceptable collateral: **WETH**、**maximum 70% LTV**
- Loan duration: **30 days**

1つのtransactionにsignします。あなたの1,000 USDCはwalletから
**Vaipakam Vault**へ移動します。これは、あなたのみがcontrolする
private vaultです。borrowerがofferをacceptするまで、fundsはそこに
保管されます。

### Step 2 — Borrowerがacceptする

たとえば1時間後、別のユーザーが**Offer Book**であなたのofferを
見つけます。その人はWETHを持っていて、それを担保に1か月間USDCを
borrowしたいと考えています。**Accept**をclickし、たとえば$1,500相当
のWETHをpostします。LTVは約67%で、あなたの70% capを下回るため、
offerはacceptされます。

Acceptされた瞬間に:

- あなたの1,000 USDCが、あなたのvaultから相手のvaultへ移動します
- 相手のWETHはcollateralとして相手のvaultにlockされます
- 双方にposition NFTが発行されます — あなたのNFTは「1,000 USDC
  + interestを受け取る権利」、相手のNFTは「repay後にWETHを取り
  戻す権利」を表します
- Loan clockが動き始めます

Loaned amountから小さな**Loan Initiation Fee**（loanの期間で決まります。下のfeesを参照）が差し引かれ、
protocol treasuryへ送られます。そのためborrowerが受け取るのは
1,000 USDCではなく`{liveValue:exampleBorrowerReceives}` USDCです。（**VPFI**を保有していると
このfeeが下がり、borrowerは1,000 USDCのうちより多くを受け取れます。ただし
割引設定を有効にしていること、貸し出す asset が流動的であることが条件です。
割引はfeeそのものから差し引かれ、後から返金されるものではありません — VPFIについては
後述します。）

### Step 3 — 時間が経ち、borrowerがrepayする

30日後、borrowerはprincipal plus interestをrepayする必要があります。

```
Interest = 1,000 USDC × 8% × (30 / 365) = ~6.58 USDC
```

borrowerが**Repay**をclickし、transactionにsignすると、1,006.58
USDCがloan settlementへ移動します。そこから:

- あなたは**`{liveValue:exampleLenderNet}` USDC**を受け取ります（principal + interest
  から、interest部分にのみかかる`{liveValue:treasuryFeeBps}`% 利息手数料を差し引いた額）
- Treasuryは**`{liveValue:exampleTreasuryYieldFee}` USDC**を利息手数料として受け取ります
- BorrowerのWETHはunlockされます

これらの数値はcent単位に丸めてあります。正確なinterestは6.575342 USDC、
正確な利息手数料は`{liveValue:exampleTreasuryYieldFeeExact}` USDCなので、丸めた数値どうしを引き算すると
1 centずれます。protocolは丸める前の金額でsettleします。

dashboardに**Claim** buttonが表示されます。clickすると、`{liveValue:exampleLenderNet}`
USDCがsettlementからあなたのwalletへ移動します。borrowerもclaimすると、
WETHが相手のwalletへ戻ります。これでloanはcloseされます。

### Step 4 — Borrowerがrepayしなかったら？

問題は大きく2つあり、protocolはそれぞれを自動的に処理します。

**Loan中にcollateral priceが急落する場合。** Vaipakamは各loanの
**Health Factor**を追跡します。これはcollateral valueとdebtを比較する
1つの数値です。これが1.0を下回ると、誰でも — そう、通りすがりのbot
であっても — **Liquidate**をcallできます。Protocolはcollateralを最大
4つのDEX aggregators（0x、1inch、Uniswap、Balancer）へrouteし、best
fillを取り、あなたにowed amountを支払い、liquidatorに小さなbonusを
与え、残りがあればborrowerへ返します。

**Borrowerがdue dateを過ぎても戻ってこない場合。** configurableな
**grace period**の後（short loansなら1時間、year-long loansなら
2週間）、誰でも**Default**をcallできます。同じliquidation pathが
実行されます。

まれに、すべてのaggregatorが悪いpriceを返す、またはcollateralが大きく
crashしていることがあります。その場合、protocolは悪いmarketへ*無理に
dumpすることを拒否*します。代わりに、あなたはcollateral itself plus
小さなpremiumを受け取り、好きなタイミングでholdまたはsellできます。
この**fallback path**は事前にdocumentedされており、loan termsの一部
としてacceptします。

### Step 5 — 誰でもrepayできる

友人やdelegated keeperがborrowerのloanをpay offしたい場合、それは可能
です。ただしcollateralはborrowerに戻ります（親切なthird partyには戻り
ません）。これはone-way doorです。他人のloanを支払っても、その人の
collateralは手に入りません。

---

## NFT rentalsの仕組み

Flowはloanと同じですが、違いが2つあります。

- **NFTはvaultに残ります**。renterが直接holdすることはありません。
  代わりにprotocolは**ERC-4907**を使い、rental windowの間、renterに
  NFTの"user rights"を与えます。対応するgamesやappsはuser rightsを
  読み取るため、renterはNFTをownせずにplay、log in、utilityの利用が
  できます。
- **Daily feesはprepaid poolからauto-deductされます。** renterは
  rental全額をupfrontで支払い、さらに5% bufferを加えます。毎日、
  protocolはその日のfeeをownerへreleaseします。renterが早く終了
  したい場合、unused daysはrefundされます。

Rentalが終了すると（expiryまたはdefaultにより）、NFTはownerのvaultへ
戻ります。ownerは再度listするか、自分のwalletへclaim backできます。

---

## プロトコルがすること、そして残るリスク

Vaipakamでのlendingやborrowingにはリスクがあります。smart contractのbug、priceの変動、liquidityの薄いmarketによって、資金を失う可能性があります。Protocolには複数の層が組み込まれていますが、それぞれに限界があります。

- **Per-user vault.** あなたのassetsは自分専用のvaultに置かれます。これはあなたのwalletに属するsmart contractで、他のusersのfundsと混ざることはありません。そこから引き出せるのはあなただけです。Platformが中身を動かすのは、あなたが同意したloanとofferに基づく場合だけで、vaultのcodeの変更は適用の少なくとも7日前に告知されます。Pause、account protection、withdrawal limitによって引き出しが遅れることがあります。
- **Health Factor enforcement.** Loanは、origination時点でcollateral
  がloan valueの少なくとも1.5×ある場合にのみstartできます。loan中
  にpriceがborrowerに不利に動いた場合でも、collateralがdebtを下回
  る前に誰でもliquidateできます — lenderを守るためです。
- **Multi-source price oracle.** PricesはまずChainlinkから取得され、
  Tellor、API3、DIAとcross-checkされます。configured thresholdを
  超えてdisagreeする場合、loanはopenできず、ongoing positionも
  unfairly liquidateできません。priceを偽造するには、attackerは
  **same block内で複数のindependent oracles**をcorruptする必要が
  あります。
- **Slippage cap.** Liquidationsは6%を超えるslippageでcollateralを
  dumpすることを拒否します。marketが薄すぎる場合、protocolは
  fallbackしてcollateralを直接あなたへ渡します。
- **L2 sequencer awareness.** L2 chainsでは、chainのsequencerが
  downtimeから戻った直後、liquidationが短時間pauseされます。これ
  により、attackersがstale-price windowを悪用してあなたに損害を
  与えることを防ぎます。
- **Pause switches.** 各contractにはemergency pause leversがあり、
  何か異常が見えたとき、operatorは数秒でnew businessを止められ
  ます。一方でexisting usersはpositionsをsafeにwind downできます。
- **Mainnet 前の監査待ち。** Mainnet ローンチ前には第三者によるセキュリティレビューが必要です。監査レポートは利用可能になり次第公開されます。bug bounty プログラムは提供していません。

それでも、自分が何にsignしているのか理解しておくべきです。各loanの前に
表示されるcombined **risk consent**を読んでください。そこでは
abnormal-market fallback pathと、illiquid collateralのin-kind settlement
pathが説明されています。consent boxをtickするまで、appはacceptを許可
しません。

---

## 費用はどれくらい？

Feesは2つだけで、どちらも小さいものです。

- **利息手数料 — `{liveValue:treasuryFeeBps}`%** lenderとして得る
  **interest**の割合です（principalの割合ではありません）。1,000 USDC、
  30-day、8% APRのloanでは、lenderは約6.58 USDCのinterestを得て、
  そのうちdefault rateで約0.132 USDCが利息手数料になります。
- **Loan Initiation Fee** — loanの期間で決まるlending amountの割合で、
  origination時にborrowerが支払います。期間 `{liveValue:lifBaseTermDays}` 日までは
  `{liveValue:loanInitiationFeeBps}`%、`{liveValue:lifYearDays}` 日で `{liveValue:lifYearlyBps}`% まで均等に上がり、
  それを超えると期間 `{liveValue:lifYearDays}` 日ごとに `{liveValue:lifYearlyBps}`% が日割りで
  かかります。上の30日・1,000 USDC loanなら `{liveValue:exampleInitiationFee}` USDCです。

どちらのfeeも、vaultにVPFIをholdすることで**最大
`{liveValue:tier4DiscountBps}`% discount**を受けられます（下記参照）。
Defaultやliquidationの場合、recovered interestに利息手数料はかかりません
— protocolはfailed loanからprofitしません。

Withdrawal fees、idle fees、streaming fees、principalへの
"performance" feesはありません。Protocolが取るのは上記2つのfee
だけです。

> **Blockchain network gas feeに関する注意。** Offerをcreateする時、
> loanをacceptする時、repayする時、claimする時、その他のon-chain
> actionを行う時には、あなたのtransactionをblockに含めるblockchain
> validatorsに対して、別途小さな**network gas fee**も支払います。
> そのgas feeはnetworkに行きます — **Vaipakamには行きません**。
> 同じchain上で他のtokenを送るときに支払うfeeと同じものです。金額は
> chainとその時点のnetwork混雑度に依存し、loanのsizeには依存しません。
> 上記のprotocol fees（利息手数料 `{liveValue:treasuryFeeBps}`%、
> Loan Initiation Fee）は
> network gasとは完全に別物で、protocol自身が徴収するのはこの2つ
> だけです。

---

## VPFIとは？

**VPFI**はVaipakamのprotocol tokenです。2つの役割があります。

### 1. Fee discounts

あるchain上のvaultにVPFIをholdしていると、そのchainで参加するloansの
protocol feesがdiscountされます。

| Vault内のVPFI | Fee discount |
|---|---|
| `{liveValue:tier1Min}` – `{liveValue:tier2Min}` (excl.) | `{liveValue:tier1DiscountBps}`% |
| `{liveValue:tier2Min}` – `{liveValue:tier3Min}` (excl.) | `{liveValue:tier2DiscountBps}`% |
| `{liveValue:tier3Min}` – `{liveValue:tier4Min}` | `{liveValue:tier3DiscountBps}`% |
| `{liveValue:tier4Min}`超 | `{liveValue:tier4DiscountBps}`% |

Discountsはlender feesとborrower feesの両方に適用されます。あなたの
tierは**最長30日の直近windowでholdしていた量のtime-weighted average**
であり、そのwindowは現在のholdingが始まった日から数えます。さらに
**そのholdingが始まって以降に一度でも下がった最も低いtierまで
引き下げられます**。こちらは最大30日さかのぼる別個の履歴で、上の
averaging windowとは異なります。同じ日にtop upし直しても、下がった
こと自体がカウントされます。また、ゼロより大きいbalanceを**連続して**
最低日数だけholdするまでは、discountはまったく得られません。balanceが
ゼロになると、その日数は最初から数え直しになります。windowもこの
最低日数も、どちらもprotocolの設定です。

したがってloan終了直前にtop upしても意味がありません。どのruleが
効いているかに注意してください。以前からholdしている人は最低保有期間を
すでに満たしているので、それは障害になりません。あなたのrateを実際に
維持できていた水準に留めているのは、最も低いtierのruleです。

### 2. Platform interaction rewards

毎日、固定poolのVPFIが、protocolを通じて動いた**interest**に比例して
lendersとborrowersへdistributedされます。lenderとしてinterestを得た
場合、またはborrowerとしてcleanly interestを支払った場合（no late fees,
no default）、shareを得られます。

Reward poolは最初の6か月が最も大きく、その後7年かけてtaperして
いきます。Early usersほど大きなemissionsを受け取ります。

### VPFIの入手方法

2つの方法があります。

- **Earn it** — 参加することで得る（上記のinteraction rewards）。
- **Bridge it** — VPFIはChainlink CCIP CCT tokenなので、official bridge
  を使ってsupported chains間を移動できます。また、VPFIが取引されている
  open marketで入手することもできます。

---

## 対応しているchainsは？

Vaipakamは、supported chainごとにindependent deploymentとして動作します:
**Ethereum**, **Base**, **Arbitrum**, **Optimism**, **Polygon**。

BaseでopenしたloanはBaseでsettleします。Arbitrumでopenしたloanは
Arbitrumでsettleします。cross-chain debtはありません。chainsをまたぐ
のはVPFI tokenとdaily reward denominatorだけです（busyなchainsとquietな
chainsの間でrewardsをfairにするため）。

---

## どこから始めればよいか

**lend**したい場合:

1. Vaipakam appを開き、walletをconnectします。
2. **Create Offer**へ行き、"Lender"を選びます。
3. asset、amount、APR、accepted collateral、durationをsetします。
4. 2つのtransactionsにsignします（1つはapproval、1つはcreate）。
   これでofferはliveになります。
5. borrowerがacceptするのを待ちます。dashboardにactive loansが
   表示されます。

**borrow**したい場合:

1. appを開き、walletをconnectします。
2. **Offer Book**で、自分のcollateralと支払えるAPRに合うofferを
   browseします。
3. **Accept**をclickし、2つのtransactionsにsignすると、loan amount
   がwalletに入ります（Loan Initiation Feeを差し引いた額）。
4. due date plus grace periodまでにrepayします。collateralはunlock
   され、walletに戻ります。

**NFTをrentまたはlist**したい場合:

Flowは同じですが、**Create Offer** pageでERC-20 lendingではなく
"NFT rental"を選びます。formが順番に案内してくれます。

**protocol feesを下げる**だけが目的の場合は、**Dashboard** pageで
VPFIをvaultへdepositします。それだけです — fee-discount tierはその
瞬間からautomaticに適用されます。

---

## 私たちが*しない*ことについて

他のDeFi platformsが行うことのうち、Vaipakamが意図的に**しない**ものが
あります。

- **No pooled lending.** 各loanは、両者がsignしたtermsを持つ2つの
  specific walletsの間だけで成立します。shared liquidity poolも、
  utilization curveも、surprise rate spikesもありません。
- **No proxy custody.** あなたのassetsはshared vaultではなく、自分
  のvaultに置かれます。Protocolは、あなたがsignしたactionsでのみ
  それらをmoveします。
- **No surprise upgrades.** Vault upgradesはgatedです。mandatory
  upgradesはappに表示され、あなたが明示的にapplyします。あなたの
  vaultが背後で勝手に書き換えられることはありません。

---

## さらに知りたい場合

- **User Guide** tabは、appの各screenをcardごとに説明します。
  「このbuttonは何をするの？」という質問に向いています。
- **Technical** tabは完全なwhitepaperです。「liquidation engineは
  実際どう動くの？」という質問に向いています。
- **FAQ** pageは、よくある短い質問に答えます。
- DiscordとGitHub repoは、どちらもapp footerからlinkされています。

これがVaipakamです。Walletをconnectすれば、すぐに始められます。
