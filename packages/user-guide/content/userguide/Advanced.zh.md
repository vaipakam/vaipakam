# Vaipakam — 用户指南 (Advanced Mode)

这是 App 中每张 card 的精确、技术准确说明。每个章节都对应 card
标题旁边的 `(i)` info icon。

> **您正在阅读 Advanced 版本。** 它对应 App 的 **Advanced** 模式
> (更密集的 controls、diagnostics、protocol-config 详情)。如需更
> 友好、更易懂的说明，请将 App 切换到 **Basic** 模式 — 打开
> Settings (右上角的齿轮图标) → **Mode** → **Basic**。之后 App 内
> 的 (i) "Learn more" 链接会开始打开 Basic 指南。

---

<a id="chapter.dashboard"></a>

## Dashboard

<a id="dashboard.your-vault"></a>

### 您的 Vault

一个 upgradeable per-user contract — 您在这条 chain 上的私人 vault
— 会在您第一次参与 loan 时为您创建。每个 address、每条 chain 只有
一个 vault。它持有与您 loan positions 相关的 ERC-20、ERC-721 和
ERC-1155 balances。没有资金混合：其他用户的 assets 永远不会进入
这个 contract。

vault 是 collateral、出借 assets 和您锁定的 VPFI 所在的唯一位置。
protocol 在每次 deposit 和 withdrawal 时都会检查它。implementation
可以由 protocol owner upgrade，但只能通过 timelock — 绝不会立即生效。

<a id="dashboard.your-loans"></a>

### 您的 Loans

这条 chain 上与当前连接 wallet 相关的每一笔 loan — 无论您在 lender
一侧、borrower 一侧，还是在不同 positions 中两边都有。数据会从
protocol 的 view methods 针对您的 address live 计算。每一行都会
deep-link 到完整 position 页面，里面包含 HF、LTV、accrued interest、
由您的 role 和 loan status 决定可用性的 actions，以及可粘贴到
block explorer 的 on-chain loan id。

<a id="dashboard.vpfi-panel"></a>

### 这条 chain 上的 VPFI

active chain 上当前连接 wallet 的 live VPFI accounting：

- Wallet balance。
- Vault balance。
- 您在 circulating supply 中的份额 (扣除 protocol-held balances
  之后)。
- 剩余可 mint cap。

Vaipakam 通过 Chainlink CCIP 跨链发送 VPFI。**Base 是 canonical
chain** — 那里的 canonical adapter 使用 lock-on-send /
release-on-receive semantics。其他每条受支持的 chain 都运行一个
mirror：inbound bridge packet 到达时 mint，outbound 时 burn。所有
chains 上的 total supply 在 bridging 下按结构保持不变。

2026 年 4 月的 industry incident 之后，cross-chain
message-verification policy 被强化为 **3 required + 2 optional
verifiers, threshold 1-of-2**。single-verifier default 会在 deploy
gate 被拒绝。

<a id="dashboard.fee-discount-consent"></a>

### Fee-discount consent

这是 wallet-level opt-in flag，把您持有的 VPFI 转化为 fee 折扣。
**作为 borrower**，折扣是对 Loan Initiation Fee 的直接减免，在 loan 被
accept 时以 lending asset 计收，不会从您的 vault 中扣除任何东西。
**作为 lender**，利息费折扣在 settlement 时适用；若已配置 VPFI 价格参考，
也可改为从您的 vault 中以 VPFI 结算，使您保留 lending asset 中的全额费用。
Default：off。off 表示每笔 fee 的 100% 都用 principal asset 支付；
on 则会应用 time-weighted discount。

Tier ladder：

| Tier | 最低 vault VPFI                          | 折扣                                |
| ---- | ----------------------------------------- | ----------------------------------- |
| 1    | ≥ `{liveValue:tier1Min}`                  | `{liveValue:tier1DiscountBps}`%     |
| 2    | ≥ `{liveValue:tier2Min}`                  | `{liveValue:tier2DiscountBps}`%     |
| 3    | ≥ `{liveValue:tier3Min}`                  | `{liveValue:tier3DiscountBps}`%     |
| 4    | > `{liveValue:tier4Min}`                  | `{liveValue:tier4DiscountBps}`%     |

您 deposit 或 withdraw VPFI 的瞬间，tier 会按您的 **post-change**
vault balance 计算。真正收取的费率，是在 settlement 时按您当下的 tier
得出的；不会再针对每笔 loan 自身的存续期单独取平均。真正的防护在 tier
本身：它是您在最近一个不超过 30 天的窗口内日终 balance 的时间加权平均
—— 该窗口是 protocol 的一项设置，从您当前持有开始之日算起，越近的日子
权重越高 —— 随后这个平均还会被压低到自那次持有开始以来您曾经跌到的最低
tier，这一步最多回看 30 天。

**这是两段不同的回看，通常后一段更长。** 求平均的窗口可以配置，也可以
设成短于 30 天；最低 tier 的回看并不跟随它，而是覆盖您当前持有的全部
时间，上限 30 天。因此即使把求平均的窗口设为 14 天，20 天前的一次下跌
仍会压住您的 tier，尽管它完全落在平均之外。

在您**不间断地**持有大于零的 balance 达到规定的最少天数之前，您的 tier
一直为零；这同样是 protocol 的设置。这个计时在 balance 由零变正时开始，
只有当它重新归零才会重新计时 —— 往已有的持有里追加并不会重置它。

因此 withdraw 会立即作用于您参与的每笔 open loan —— 没有让旧的 (更高)
tier 继续适用的 grace window。这会关闭一种 exploit pattern：在 loan
即将结束时临时 top up VPFI 以拿到 full-tier discount，然后几秒钟后
withdraw。请注意是哪条规则关闭了它：长期持有者早已满足最短持有期，真正
起作用的是最低 tier 规则 —— 这是平均值做不到的，因为平均值会被临近的
top up 拉高，最小值不会。

针对这一特定模式，现行规则比原来的更强。但它**并非在各方面**都更严格：
由于最低 tier 的回看最多只到 30 天，一笔长期 loan 早期的低 tier 阶段
终究会退出这段历史，而按整笔 loan 求平均则会一直保留它们。这次改动加强了
对短暂 top up 的防御，也缩短了记忆。

**以上针对的是 lender interest fee。** Borrower 的发起费费率在 loan 被 accept 时
读取一次，此后 withdraw 或 top up 都不会改变它。

discount 在 settlement 时适用于 lender interest fee，也适用于 borrower
Loan Initiation Fee——就后者而言，它是**对您以 lending asset 支付的费用的直接减免**，在 loan 被 accept 时生效。不会从您的 vault 中扣除 VPFI 来支付该费用，之后也没有任何 rebate 可以 claim。

> **如果您在等待 Loan Initiation Fee 的 rebate，请读这一段。** 早期模型会预先以 VPFI 收取全额费用，在 loan 存续期间托管，并在您 claim 时退回其中一部分。**该路径已被移除。** 从未有任何 loan 在这条路径上开立，因此没有任何 loan 为其 initiation fee 托管 VPFI，也没有待领的 rebate——等待它等于等待一笔不可能到账的钱。

> **Network gas 与协议费用是分开的。** 上面的 discount 适用于 Vaipakam 的 **protocol fees**（interest fee `{liveValue:treasuryFeeBps}`%、Loan Initiation Fee）。每次 on-chain action 都需要的 **blockchain 网络 gas 费**（在 Base / Sepolia / Arbitrum 等链上 create offer / accept / repay / claim / withdraw 等操作时支付给 validators）不是协议费用。Vaipakam 从不收取，由网络收取。它无法按 tier 处理或 rebate，并且取决于 submission 时该链的拥堵情况，与 loan 大小或您的 VPFI tier 无关。

<a id="dashboard.rewards-summary"></a>

### 您的 VPFI rewards

这张 summary card 会在一个视图里汇总 connected wallet 的 VPFI
rewards。headline number 是 pending interaction rewards 和
lifetime-claimed interaction rewards 的总和。

breakdown row 会显示 pending + claimed，并提供一个 chevron
deep-link，跳转到对应 native page 上的 full claim card：

- **Platform-interaction rewards** — 您参与过的每笔 loan (lender side
  或 borrower side) 中 accrue 的 pending VPFI，加上先前 claim 过的
  所有 interaction rewards。deep-link 到 Claim Center 中的 interaction
  claim card。

lifetime-claimed numbers 会从每个 wallet 的 on-chain claim history
重建。链上没有可直接 query 的 running total，因此需要 walk 这个
wallet 在本 chain 上过去的 claim events 并求和。fresh browser cache
在 historic walk 完成前可能显示 zero 或 partial total；完成后会更新为
正确值。trust model 与 underlying claim cards 相同。

card 会始终为 connected wallets render，即使所有值都是 zero。这个
empty-state hint 是刻意保留的 — 如果在 zero 时隐藏 card，新 users 在
进入 Claim Center 之前很难发现 rewards program。

---

<a id="chapter.offer-book"></a>

## Offer Book

<a id="offer-book.filters"></a>

### Filters

Lender / borrower offer lists 的 client-side filters。可以按 asset、
side、status 和其他几个维度 filter。Filters 不影响 "Your Active
Offers" — 该列表始终完整显示。

<a id="offer-book.your-active-offers"></a>

### 您的活跃报价

您创建的开放报价（状态 Active，尚未到期）。在接受之前可随时取消
— 取消调用是免费的。接受会将报价更改为 Accepted 并触发贷款
初始化，这会铸造两个仓位 NFT（一个给出借人，一个给借款人）
并以 Active 状态开启贷款。

已关闭的报价具有几种不同状态之一。一些已经在 My Offers 页面上
作为过滤器芯片公开；其他是索引器端终端，将在后续工作中获得
专门的 UI 处理：

- **Filled** — 由对手方接受；报价的贷款引用是结果贷款 id。
- **Cancelled** — 报价通过两条路径之一达到 Cancelled 状态：
  在接受前由创建者撤回，或者一旦
  `LibVaipakam.isOfferExpired(offer)` 为 true 后通过
  `OfferCancelFacet.cancelOffer` 无许可清理（无论谁发起取消
  调用，退款都会路由到创建者）。
- **Sold** — 报价已选择加入 borrow-OR-sell 并行销售流程
  （参见 创建报价 → 允许可选出售），并且在任何
  出借人接受之前，市场买家已填充 NFT 抵押品列表。报价持有
  链上状态 `consumed_by_sale`；行的费率列显示报价发布时的
  费率，抵押品单元格呈现 NFT 形状（ERC-721 的令牌 id，
  ERC-1155 的副本数）。应用 还在 Activity 提要中将该行作为
  `Offer sold via OpenSea` 为借款人（报价创建者）显示。
  链上事件本身是
  `OfferConsumedBySale(uint96 indexed offerId, address indexed executor)` —
  offer id 和 executor 地址都在链上索引，但借款人 / 创建者
  地址不是。借款人的 Activity 提要钱包匹配由索引器在
  摄取时添加（它连接报价行以查找创建者），因此 per-钱包
  过滤器找到借款人，无需事件本身对其索引。
- **Fully Filled（索引器 状态，尚无芯片）** — 仅限 Range
  订单。当部分填充匹配消耗报价的剩余预算时（最后一次匹配
  完全填满范围，或部分匹配留下 sub-dust 余额），
  `OfferMatchFacet` 发出 `OfferClosed(FullyFilled | Dust)`，
  索引器 在报价行上盖上 `status = 'fullyFilled'`。合约的
  `accepted` 状态和上面的链上 Filled 标签保留用于
  direct-accept 终端，因此 `fullyFilled` 在索引器端是
  区分的。应用的 `MyOfferStatus` 尚未将此终端作为其自己的
  过滤器芯片公开 — `useMyOffers` 当前忽略具有 `fullyFilled`
  索引器状态的行 — 因此完全填充的范围报价在专用芯片登陆
  之前实际上完全从 My Offers 视图中消失。芯片表面作为单独的
  UI 后续跟进排队。

从未达到终端事件的过去 GTT（GTT 到期时间）报价尚未在应用中
作为不同的状态芯片公开；目前归类在 Active 下，直到索引器
记录终端。专用的 Expired 芯片作为单独的 UI 后续跟进排队。


<a id="offer-book.lender-offers"></a>

### Lender Offers

来自愿意出借的 creators 的 Active offers。Acceptance 由 borrower
执行。initiation 时有一个硬 gate：borrower 的 collateral basket
必须针对 lender 的 principal request 产生至少 1.5 的 Health Factor。
HF 计算由 protocol 自己执行 — gate 无法被绕过。interest 上的 `{liveValue:treasuryFeeBps}`%
treasury cut 会在 terminal settlement 时 debit，而不是预先收取。
该 rate 在 loan 创建时即已固定，因此之后 protocol fee 的调整不会改变一笔已经开启的 loan。

<a id="offer-book.borrower-offers"></a>

### Borrower Offers

来自已经在 vault 中锁定 collateral 的 borrowers 的 Active offers。
Acceptance 由 lender 执行；它用 principal asset fund loan，并 mint
position NFTs。initiation 时同样有 HF ≥ 1.5 gate。固定 APR 在 offer
creation 时设定，并在 loan 的整个生命周期内 immutable — refinance
会创建一笔新 loan，而不是修改现有 loan。

---

<a id="chapter.create-offer"></a>

## Create Offer

<a id="create-offer.offer-type"></a>

### Offer Type

选择 creator 站在 offer 的哪一边：

- **Lender** — lender 提供 principal asset 和 borrower 必须满足
  的 collateral spec。
- **Borrower** — borrower 预先锁定 collateral；lender accept 并
  fund。
- **Rental** 子类型 — 用于 ERC-4907 (rentable ERC-721) 和可租赁
  的 ERC-1155 NFT。走 rental flow 而非 debt loan；renter 预付全
  部租赁费用 (duration × daily fee) 加上 5% buffer。

<a id="create-offer.lending-asset"></a>

### Lending Asset

对于 debt offer，您需要指定 asset、principal amount、fixed APR
和 duration (天数)：

- **Asset** — 出借 / 借入的 ERC-20。
- **Amount** — Principal，以 asset 的 native decimals 计。
- **APR** — 以 basis points (百分之一的百分之一) 表示的 fixed annual
  rate，会在 acceptance 时 snapshot，之后不再 reactive。
- **Duration in days** — 设置 default 能被触发之前的 grace window。

Accrued interest 从 loan 的 start time 到 terminal settlement 按
秒持续计算。

<a id="create-offer.lending-asset:lender"></a>

#### 如果您是 lender

您愿意提供的 principal asset 和 amount，加上 interest rate (APR，%)
和 duration (天数)。Rate 在 offer 时固定；duration 设置 loan 能
default 之前的 grace window。在 acceptance 时，作为 loan initiation
的一部分，principal 会从您的 vault 移到 borrower 的 vault。

<a id="create-offer.lending-asset:borrower"></a>

#### 如果您是 borrower

您希望从 lender 获得的 principal asset 和 amount，加上 interest
rate (APR，%) 和 duration (天数)。Rate 在 offer 时固定；duration
设置 loan 能 default 之前的 grace window。在 borrower offer 上，您
的 collateral 会在 offer-creation 时锁定在 vault 中，并保持锁定，
直到 lender accept 后 loan 开启 (或您 cancel)。

<a id="create-offer.nft-details"></a>

### NFT Details

Rental-sub-type fields。指定 NFT contract、token id (以及 ERC-1155
的 quantity)，再加上用 principal asset 表示的 daily rental fee。
acceptance 时，protocol 会把 prepaid rental 从 renter 的 vault
debit 到 custody — 即 duration × daily fee，加上 5% buffer。NFT
本身会进入 delegated state (通过 ERC-4907 user rights，或等效的
ERC-1155 rental hook)，因此 renter 拥有使用权，但不能 transfer NFT
本身。

<a id="create-offer.collateral"></a>

### Collateral

offer 上的 collateral asset spec。两个 liquidity classes：

- **Liquid** — 具有注册的 Chainlink price feed **以及**至少一个
  Uniswap V3 / PancakeSwap V3 / SushiSwap V3 pool 在当前 tick 处
  ≥ $1M depth。LTV 和 HF 计算适用；HF-based liquidation 会通过
  4-DEX failover (0x → 1inch → Uniswap V3 → Balancer V2) 路由
  collateral。
- **Illiquid** — 不符合上述条件的任何东西。on-chain 上估值为
  $0。无 HF 计算。default 时，全部 collateral 会转移给 lender。
  双方必须在 offer creation / acceptance 时明确确认
  illiquid-collateral risk，offer 才能成立。

price oracle 在 primary Chainlink feed 之上，还有一个由三个独立
sources (Tellor、API3、DIA) 组成的 secondary quorum，使用 soft
2-of-N decision rule。Pyth 经评估后未采用。

<a id="create-offer.collateral:lender"></a>

#### 如果您是 lender

您希望 borrower 锁定多少 collateral 来保障 loan。Liquid ERC-20s
(Chainlink feed + ≥ $1M v3 pool depth) 适用 LTV / HF 计算；illiquid
ERC-20s 和 NFTs 没有 on-chain valuation，需要双方同意 default 时
全额 collateral 转移的结果。loan initiation 时的 HF ≥ 1.5 gate 会
针对 borrower 在 acceptance 时提交的 collateral basket 计算 — 在
这里设置 requirement，会直接决定 borrower 的 HF headroom。

<a id="create-offer.collateral:borrower"></a>

#### 如果您是 borrower

您愿意锁定多少 collateral 来保障 loan。Liquid ERC-20s (Chainlink
feed + ≥ $1M v3 pool depth) 适用 LTV / HF 计算；illiquid ERC-20s
和 NFTs 没有 on-chain valuation，需要双方同意 default 时全额
collateral 转移的结果。在 borrower offer 上，您的 collateral 会在
offer-creation 时锁定在 vault 中；在 lender offer 上，collateral
会在 offer-acceptance 时锁定。无论哪种方式，loan initiation 时的
HF ≥ 1.5 gate 都必须用您提交的 basket 通过。

<a id="create-offer.risk-disclosures"></a>

### Risk Disclosures

提交前的 acknowledgement gate。同样的 risk profile 适用于双方；
下面的 role-specific tabs 会说明，您签署 offer 的不同 side 时，每
个风险会如何以不同方式影响您。Vaipakam 是 non-custodial 的：没有
admin key 可以撤销已经确认的 transaction。Pause levers 只存在于
cross-chain-facing contracts 中，受 timelock 控制，也不能移动 assets。

<a id="create-offer.risk-disclosures:lender"></a>

#### 如果您是 lender

- **Smart-contract risk** — contract 代码 runtime 不可变；已审
  计但未经 formally verified。
- **Oracle risk** — Chainlink staleness 或 pool-depth divergence
  可能将 HF-based liquidation 延迟到 collateral 不再覆盖
  principal 的点之后。secondary quorum (Tellor + API3 + DIA，
  soft 2-of-N) 可以捕捉大幅 drift，但较小的 skew 仍可能削弱
  recovery。
- **Liquidation slippage** — 4-DEX failover 会 route 到它能找到的
  最佳 execution，但不能保证特定价格。Recovery 是扣除 slippage 和
  interest 上 `{liveValue:treasuryFeeBps}`% treasury cut 后的净额。
- **Illiquid-collateral defaults** — collateral 在 default 时全
  额转移给您。如果资产价值低于 principal 和 accrued interest，
  您没有任何追索权。

<a id="create-offer.risk-disclosures:borrower"></a>

#### 如果您是 borrower

- **Smart-contract risk** — contract 代码 runtime 不可变；bug 可能
  影响锁定的 collateral。
- **Oracle risk** — stale data 或操纵可能在真实市场价格本来安全
  时对您触发 HF-based liquidation。HF formula 对 oracle 输出反
  应；单个 bad tick 跨过 1.0 就足够了。
- **Liquidation slippage** — liquidation 触发时，swap 可能以受
  slippage 影响的价格出售您的 collateral。swap 是 permissionless
  的 — 您的 HF 跌破 1.0 的瞬间，任何人都可以 trigger。
- **Illiquid-collateral defaults** — Default 会把您的全部 collateral
  转给 lender，没有任何 leftover claim。

<a id="create-offer.advanced-options"></a>

### Advanced Options

不太常用的 controls：

- **Expiry** — 在此 timestamp 之后 offer 自动取消。Default ≈ 7
  天。
- **Use fee discount for this offer** — 此特定 offer 的 wallet
  级 fee-discount consent 的 local override。
- offer creation flow 暴露的 side-specific options。

对大多数用户而言，defaults 是合理的。

<a id="create-offer.borrow-or-sell"></a>

### 允许在 OpenSea 上选择性出售此 NFT（仅 NFT 抵押品的借款人报价）

如果您发布的是带有 **ERC-721 或 ERC-1155 抵押品** 和 **ERC-20
本金** 的 **借款人报价**，应用会在抵押品部分下方公开
`Borrow or sell` 选择加入选项。勾选它将报价标记为有资格在
OpenSea 上对您的 NFT 抵押品进行并行销售列表 — 一个报价可以
由出借人（您获得贷款）或市场买家（您出售 NFT）填充。如果列表
已经发布，则在出借人接受时不会拆除列表：如果出借人先填充，
您获得贷款，现有的 OpenSea 列表通过贷款初始化继续到其原始
Seaport 到期为止，并且在该到期之前的后续市场填充触发 diamond
的结算瀑布以从销售收益中关闭贷款（见下方场景 B）。对于普通
GTT 报价，此到期是报价的原始 GTT 到期时间；出借人接受不会
为整个贷款期限延长或重新发布列表。如果市场买家先填充，则永远
不会创建贷款（场景 A）。两个场景以不同的报价状态结束：场景 A
通过 `markOfferConsumedBySale` 用 `consumed_by_sale` 戳印
报价（在 Sold 过滤器下显示），并且出借人接受针对已经戳印的
任何报价进行门控。在场景 B 中，市场填充到达时报价已处于
`Accepted` 状态；合约故意将报价状态保留在 `Accepted`，仅从
销售结算贷款 — 报价不会第二次过渡到 Sold。

**两步性质。** 报价创建时的选择加入仅在报价上设置资格标志。
在 OpenSea 上获得实际可购买的列表是应用今天不会自动化的
单独两部分步骤：

1. **在 diamond 上记录 + 连接。** 在报价仍处于活动状态且在
   任何出借人接受之前调用
   `OfferParallelSaleFacet.postParallelSaleListing(uint96
   offerId, uint256 askPrice, bytes32 conduitKey, FeeLeg[]
   feeLegs)`。一旦报价被接受、取消或被销售消耗，此调用作为
   终端 revert；仅勾选选择加入不足以创建可以传递到场景 B 的
   列表。Ask 还必须覆盖预贷款底价：本金 + 贷款期限和宽限窗口
   内最坏情况的报价利息、该利息上的国库削减、配置的安全
   缓冲，以及所有 fee-leg 金额。低于底价的 ask 在此步骤
   revert。`feeLegs` 参数是此调用记录 OpenSea 协议费和创作者
   版税义务的唯一位置：diamond 从卖方收益中扣除每个 fee-leg
   金额，并将接收者 + 绝对金额附加到 Seaport consideration
   数组。在强制费用集合上传递 `feeLegs: []` 会产生 OpenSea
   发布步骤将拒绝的订单形状（fee-recipient consideration 项
   缺失），并且直接的 Seaport 填充将把完整 ask 路由到卖方，
   而不是按集合要求分割费用。高级用户必须获取集合的 OpenSea
   required-fee 时间表（in-repo fee parser
   `apps/defi/src/lib/openseaFeeSchedule.ts` **[RETIRED #1854 — no live replacement; recover from git history / #1959]** 是参考）并在调用前传递
   针对 ask 派生的绝对金额。Facet 在内部从这些输入（加上它在
   `CollateralListingExecutor.offerContext` 中保留的值 —
   借款人 vault 地址、本金资产、抵押品字段、startTime、
   endTime）和 vault 的当前 `Seaport.getCounter` 构建规范
   Seaport OrderComponents，通过 `Seaport.getOrderHash` 派生
   orderHash，返回它，将 vault 的 ERC-1271 绑定注册到该哈希，
   并授予 NFT 抵押品的 Seaport conduit 批准。发出的
   `PostParallelSaleListing` 事件公开输入参数（`offerId`、
   借款人、orderHash、askPrice、executor / conduit 数据、
   salt、fee legs）；它不会回显 per-context 字段，因此在
   链下重建 OrderComponents 需要下面步骤 2 中描述的额外读取。
   **重要：** 此时订单已经可以通过 Seaport FILLABLE。监视
   合约事件加上这些读取的机器人可以重建 OrderComponents 并
   直接调用 `Seaport.fulfillOrder` — 列表无需出现在 OpenSea
   的市场 UI 上即可使链上填充路径工作。如果您不希望对手方
   在步骤 2 登陆之前以当前 ask 填充，要么在步骤 1 之后立即
   运行步骤 2，要么调用 `releaseParallelSaleLock` 在任何
   意外填充之前使绑定无效。
   对于强制费用集合，在调用此步骤之前从集合的必需 OpenSea /
   创作者费用时间表中填充 `feeLegs`。仅使用必需的非零费用行；
   将列表限制为协议支持的 fee-leg 数量；将每行转换为所选 ask
   价格的本金资产中的绝对固定金额；并使用列出的费用接收者作为
   leg 接收者。如果必需费用在所选 ask 处舍入为零，则 ask 对该
   集合而言太小，不应尝试 post。仅对无费用集合传递空数组才有
   效。在强制费用集合上，这可能产生一个在 OpenSea 发布失败或
   无法满足市场所需 consideration 形状的订单。
2. **在 OpenSea 上发布。** 重建 facet 构建的相同 OrderComponents。
   仅 `PostParallelSaleListing` 事件不够：它发出 `offerId`、
   借款人、orderHash、askPrice、executor / conduit 数据、salt
   和 fee legs，但 offer-keyed 订单形状还需要 executor 的
   `OfferContext` 存储中保留的值（借款人 vault 地址、本金
   资产、抵押品字段、startTime、endTime）加上借款人 vault 的
   Seaport 计数器（offerer 的计数器 —
   `LibPrepayOrder.buildAndHashOfferMem` 哈希
   `Seaport.getCounter(ctx.borrowerVault)`，而不是出价人的
   计数器）。这是 `LibPrepayOrder.buildAndHashOfferMem`
   offer-order 路径使用的相同上下文，与 loan-keyed
   prepay-listing 订单形状不同。发布前读取两者：
   - `CollateralListingExecutor(executor).offerContext(orderHash)`
     返回该哈希的持久化 `OfferContext` 结构体。
   - `Seaport.getCounter(borrowerVault)` 返回 vault offerer 的
     规范 Seaport 计数器。
   有了这些字段，OrderComponents 结构体准确复制 diamond 哈希
   的内容。POST 之前，添加仅 API 字段
   `parameters.totalOriginalConsiderationItems` — OpenSea 的
   API 需要它，尽管它不是产生规范哈希的 Seaport 结构体的一
   部分；in-repo 发布器（`apps/indexer/src/openseaPublish.ts`）在调用 endpoint 之
   前注入它。对于 ERC-1271 验证的订单，OpenSea 接受
   `signature` 字段为 `0x`（空字节）— vault 的链上
   `isValidSignature(orderHash, '')` 回调忽略签名字节并对
   diamond 之前注册的任何 orderHash 返回 EIP-1271 magic value
   （来自步骤 1）。将 JSON POST 到 OpenSea listings endpoint
   （`POST /api/v2/orders/{chain}/{protocol}/listings`，根据
   官方 [Create Listing](https://docs.opensea.io/reference/post_listing)
   文档 — 这是 Vaipakam 自己的发布器在
   `apps/agent/src/openseaProxy.ts` +
   `apps/indexer/src/openseaPublish.ts` 中使用的相同 endpoint）。
   仅在此步骤之后，列表才会出现在 OpenSea 的市场 UI 上并对
   休闲买家变得可发现。Vaipakam 目前不为 parallel-sale 路径
   自动化此提交 — 端到端列表发布表面跟进。

今天遵循手动路径的高级用户需要两个步骤才能获得 OpenSea 可见性；
仅运行步骤 1 会产生一个通过 Seaport 直接可填充的订单（由从
事件重建组件的机器人或对手方），但在 OpenSea 市场 UI 上不可见。

**填充模式强制为 All-or-Nothing。** 选择加入自动将报价的填充
模式固定为 `Aon` — 启用 parallel-sale 的 partial / IOC 填充
模式将针对单个报价的抵押品创建多个贷款，合约对此进行门控。
切换在出借人报价、ERC-20 抵押品、NFT 本金以及合约的
`_validatePostParallelSale` 将拒绝的任何其他形状上隐藏，因此
您无法在不合格的报价上意外勾选它。

**买家看到的内容。**

- *任何出借人接受之前*（场景 A）：填充 OpenSea 列表的买家支付
  listed price。在强制费用集合上，Seaport 首先将 OpenSea
  protocol-fee 和 creator-fee 腿直接路由到其配置的接收者；
  executor 仅将 **净收益**（listed price 减去这些 市场
  / creator fee 腿）传递给 diamond。Diamond 将该净额存入
  您的 vault 中，NFT 转移给买家，并且报价标记为
  `consumed_by_sale`（在 My Offers、Activity 和 Offer Details
  中作为不同的 "Sold" 状态可见）。从未创建过贷款；您保留净
  销售收益。
- *出借人接受之后*（场景 B）：列表通过贷款初始化继续 — 借款人
  NFT 锁定和列表都不会拆除。后续买家填充在 Seaport 交易中
  触发 diamond 的结算瀑布。与场景 A 相同的 fee-leg 说明：在
  强制费用集合上，Seaport 首先将 OpenSea protocol-fee 和
  creator-fee 腿直接路由到其配置的接收者，并且 executor 仅将
  **净收益**（销售价格减去 市场 / creator fees）传递
  给 diamond 的瀑布。销售是由抵押品出资的还款，因此 diamond 结算该净额的方式与成交
  那一刻的还款完全相同：贷款变为已还款；出借人应得部分（贷款以
  `useFullTermInterest = true` 创建时为完整票面，否则为截至当时
  累积的利息，再加上出借人的任何 interest-fee 折扣）放入出借人的
  vault，并通过普通的出借人索赔支付给当前出借人仓位持有者；国库
  收取扣除该折扣后的削减；其余部分发送到当前借款人仓位持有者的
  钱包。如果其余部分无法支付到该钱包，将被保留，并通过 Claim Center
  中的普通借款人索赔支付。出借人从不在销售本身中获得付款，因此
  出借人钱包的任何情况都无法阻止销售。

**您无法将其与之组合的内容。** 两个不同的冲突类，在不同的协议
阶段表面化：

- *发布时间块（兄弟 loan-keyed 列表）。* 如果贷款已经有从报价
  创建中继的 parallel-sale 列表，并且借款人然后调用
  `NFTPrepayListingFacet.postPrepayListing`（或
  `updatePrepayListing`）在同一贷款上发布第二个 loan-keyed
  prepay 列表，diamond 以 `SiblingParallelSaleListingLive`
  revert。借款人 NFT 的 conduit 批准是单个槽 — 同时运行两个
  列表会创建模糊的批准。借款人在发布 / 更新调用时看到 revert；
  没有填充。
- *填充时间块（开放 PrecloseFacet offset）。* 如果贷款有
  开放的 PrecloseFacet offset 报价，并且买家稍后尝试填充
  parallel-sale 列表，diamond 的 `_settleLoanFromParallelSale`
  以 `ParallelSaleBlockedByOpenOffsetOffer` revert。列表在
  OpenSea 上仍然有效，但任何填充尝试都会 revert，直到 offset
  链接被清除。应用目前不会在 Loan Details 页面上为此组合
  表面化专用横幅 / 通知；用户会看到填充 revert，可能需要在
  block explorer 上检查 revert 原因以诊断。清理路径是普通的
  offer-cancel 表面 — 调用
  `OfferCancelFacet.cancelOffer(offsetOfferId)` 取消 offset
  报价，这释放 offset 链接并解除 parallel-sale 填充的阻塞
  （PrecloseFacet 没有单独的取消入口点；offset 绑定到链接的
  报价，因此取消链接的报价会清除它）。冲突的专用 UI 表面作为
  单独的 UX 跟进排队。


<a id="chapter.claim-center"></a>

## Claim Center

<a id="claim-center.claims"></a>

### Claimable Funds

Claims 按设计是 pull-style — terminal events 会把 funds 留在
protocol custody 中，由 position NFT holder 调用 claim 来移动它们。
两种 claims 可以同时存在于同一个 wallet 中。下面的 role-specific
tabs 会描述每一种。

每次 claim 都会 atomically burn holder 的 position NFT。NFT _就是_
bearer instrument — 在 claim 之前 transfer 它，就会把收取权交给新
holder。

<a id="claim-center.claims:lender"></a>

#### 如果您是 lender

lender claim 会返回：

- 您的 principal 回到这条 chain 上的 wallet。
- Accrued interest 减去 loan 创建时固定的 treasury cut (按当前
  费率创建的 loan 为 `{liveValue:treasuryFeeBps}`%)。当 consent
  打开时，cut 本身又被您的 time-weighted VPFI fee-discount
  accumulator 减少。

loan 一进入 terminal state (Settled、Defaulted 或 Liquidated) 即可
claim。lender position NFT 会在同一 transaction 中 burn。

<a id="claim-center.claims:borrower"></a>

#### 如果您是 borrower

borrower claim 根据 loan 如何 settle 来返回：

- **Full repayment / preclose / refinance** — 您的 collateral
  basket 回来。不会附带任何 Loan Initiation Fee rebate：您的折扣已在
  accept 时直接从费用中扣除。
- **结清该 loan 的 prepay sale** — collateral 归买家，不会退还给您。
  您拿到的是售价减去 lender 应得、treasury 抽成以及 listing 上带的
  卖方费用之后的金额，支付给持有 borrower position NFT 的人。
- **swap-to-repay** — 为偿还债务而卖出您的 collateral，上限由您设定。
  上限设得宽松时，消耗的可能多于债务严格所需；未被消耗的会回到您手中。
  loan 自身 asset 的盈余通常会直接付给 borrower NFT 持有人，而不是作为
  claim 等待——除非该持有人处于制裁冻结之下，那样它会以 claim 的形式
  被扣留。
- **HF-liquidation 或 default** — 仍请查看，可能还有 surplus。系统只取走
  足以支付 liquidator、lender 和 treasury 的那部分价值，余下的会记为您的
  claim。它的形式只取决于一件事：collateral 是被卖出，还是被交出。被卖出——
  也就是经交易所路由出去——剩余会以 loan 的 principal asset 到您手中。
  被交出，剩下的就是 collateral 本身，以 encumbered 状态留在您的
  vault 中。交出它的路径不止一条，而且都与 loan 以哪种方式结束无关：liquidator 按折扣直接拿走，close-out 没有
  送去交易所、而是在内部与一个反向 position 撮合，以及这笔卖出根本没能成交——那里 collateral 会到您手中——除非 lender 在 claim 时带来一份能成交的报价，那样就按 loan 的 asset
  支付；而大多数 claim 根本不带报价。普通 liquidation 和时间型 default
  都会在转向交易所之前先尝试这种内部撮合，所以这两条路径的结果都不是固定的——这正是应当去读
  claim，而不是从结束方式去推断的原因。折扣式拿走反而是确定的，只是方向相反：它既不卖出也不撮合，留给您的始终是 collateral。至于部分 liquidation，它根本不是
  close-out —— loan 仍然开着，也不会产生 claim。请查看 claim，而不要
  假设是哪一种。非流动资产的 default 会拿走整个 basket，什么也不剩
  ——在这条路径上这是规则，不是结果。

borrower position NFT 是在您 claim 时 burn，而不是在 loan 结清时——因此
liquidation 留下的 surplus 之后仍可领取。但 NFT 还在，本身并不证明有
surplus：如果 liquidation 什么也没剩下，就没有可领取的东西，claim 会被拒绝，
而 NFT 仍可能留着。请读 claim，而不是读 NFT。

---

<a id="chapter.activity"></a>

## Activity

<a id="activity.feed"></a>

### Activity Feed

active chain 上与您 wallet 相关的 on-chain events，会从 protocol
logs 的 sliding block window 中实时获取。没有 backend cache — 每次
page load 都会重新 fetch。Events 会按 transaction hash 分组，因此
multi-event transactions (例如同一 block 中确认的 accept + initiate)
会保持在一起。最新在前。展示 offers、loans、repayments、claims、
liquidations、NFT mints 和 burns，以及 VPFI vault deposits / withdrawals。

---

<a id="chapter.vpfi"></a>

## VPFI

<a id="buy-vpfi.overview"></a>

### 获取 VPFI

VPFI 可自由转让。您可以在 VPFI 交易的任何 open market 上获取它，
或者把它 bridge 进来：VPFI 是 Chainlink CCIP cross-chain token，
因此可以通过 official bridge 在受支持的 chains 间移动，并到达您
bridge 到的那条 chain 上的 wallet。

<a id="buy-vpfi.discount-status"></a>

### 您的 VPFI Discount Status

实时状态：

- 当前 tier (0 至 4)。
- Vault VPFI balance，以及到下一 tier 的 gap。
- 当前 tier 的 Discount percentage。
- Wallet 级 consent flag。

只要 vault VPFI 保持 deposit 状态，它就会计入您的 discount tier
— 除了下面的 explicit deposit step 之外，没有额外的 locking 操作。

<a id="buy-vpfi.deposit"></a>

### 把 VPFI deposit 到您的 vault

这是从您的 wallet 到同一 chain 上 vault 的 explicit deposit
step。每条 chain 都需要 — 包括 canonical chain — 因为按 spec，
vault deposit 始终必须是 explicit user action。在配置了 Permit2
的 chains 上，App 会优先使用 single-signature path，而不是传统的
approve + deposit pattern；如果该 chain 未配置 Permit2，则会
cleanly fall back。

<a id="buy-vpfi.unstake"></a>

### 从您的 vault withdraw VPFI

把 VPFI 从您的 vault withdraw 回 wallet。没有单独的 approval leg
— protocol 持有 vault，并 debit 自身。withdraw 会基于新的 (较低)
balance 立即触发 fee-discount rate re-stamp，并应用到您参与的每笔
open loan。没有让旧 tier 继续适用的 grace window。

<a id="buy-vpfi.cross-chain-tier"></a>

### 您的 VPFI tier 如何在链之间传递

您的 VPFI 存放在 canonical 链 Base 上的 vault 中，由 Base 计算您的
tier。当您在另一条链上借入或借出时，该链会使用您 tier 的一份副本；
每当有改变 tier 的存入、取出或其他操作时，Base 都会通过 Chainlink
CCIP 发送这份副本。

需要了解三点：

- **仅因时间推移而上升的 tier，需要在 Base 上有操作才会传递。** 在没有
  存入或取出的情况下，持有期满或平均值追上时，Base 上的数值会立即
  更新；其他链要等到您下一次在 Base 上存入或取出（金额不限）时才会
  得知。
- **较低的 tier 先传递。** 协议会立即发送较低的 tier，而较高的 tier
  每条链每天最多由协议付费一次。之后经 CCIP 送达通常需要几分钟。送达
  之前，该链继续使用您之前的 tier。
- **副本可能过期。** 若 60 天（默认值）内没有新副本，或者 tier 表的
  变更已到达该链，旧副本在该链上就不再提供折扣。只有当您的 tier 改变
  时才会发送新副本。

完整规则（包括除了您所用的链之外、在 Base 上也需要打开的折扣开关）见
下方"VPFI 折扣如何运作"一章。送达设计见
[tier 送达设计文档](https://github.com/vaipakam/vaipakam/blob/main/docs/DesignsAndPlans/TierPushDeliveryDesign.md)
（英文）。

---

<a id="chapter.rewards"></a>

## Rewards

<a id="rewards.overview"></a>

### 关于 Rewards

**Interaction pool** 按 per-day pro-rata 方式发放固定 daily
emission 的份额，按您对当天 loan volume 的 settled-interest 贡献
加权。Daily windows 会在 window 关闭后的第一次 claim 或 settlement
时 lazy finalise。

Rewards 直接在 active chain 上 mint — 用户不需要 cross-chain
round-trip。Cross-chain reward aggregation 只发生在 protocol
contracts 之间。

<a id="rewards.claim"></a>

### Claim Rewards

单笔 transaction 会 claim 您累计的 rewards。interaction rewards 在
相关 daily window finalise 之前为零 (lazy finalisation 由该 chain
上下一次 non-zero claim 或 settlement 触发)。当 window 仍在 finalise
时，UI 会 guard button，因此用户不会 under-claim。

<a id="rewards.withdraw-staked"></a>

### 从您的 vault 提取 VPFI

与 VPFI 章节中 "从您的 vault withdraw VPFI" 相同的 interface — 把
VPFI 从 vault withdraw 回 wallet。Withdrawn VPFI 会立即退出
discount accumulator (在每笔 open loan 上 post-balance re-stamp)。

---

<a id="chapter.loan-details"></a>

## Loan Details

<a id="loan-details.overview"></a>

### Loan Details (本页)

从 protocol 实时 derive 的 single-loan view，加上来自 risk engine
的 live HF 和 LTV。它会 render terms、collateral risk、parties、
由您的 role 和 loan status 决定可用性的 actions，以及 inline
keeper status。

<a id="loan-details.terms"></a>

### Loan Terms

loan 的 immutable parts：

- Principal (asset 和 amount)。
- APR (在 offer creation 时固定)。
- 以天为单位的 Duration。
- Start time 和 end time (start time + duration)。
- Accrued interest，基于 start 后经过的秒数 live 计算。

Refinance 创建新 loan 而非修改这些 value。

<a id="loan-details.collateral-risk"></a>

### Collateral & Risk

live risk math。

- **Health Factor** = (collateral USD value × liquidation
  threshold) / debt USD value。HF 低于 1.0 时，position 会变得
  liquidatable。
- **LTV** = debt USD value / collateral USD value。
- **Liquidation threshold** = position 变为 liquidatable 时的
  LTV；取决于 collateral basket 的 volatility class。high-
  volatility collapse trigger 是 110% LTV。

Illiquid collateral 没有 on-chain USD value；HF 和 LTV 会显示为
"n/a"。唯一的 terminal path 是 default 时全额 collateral transfer —
双方在 offer creation 时已经通过 illiquid-risk acknowledgement 同意
这一点。

<a id="loan-details.collateral-risk:lender"></a>

#### 如果您是 lender

保障此 loan 的 collateral basket 就是您的保护。HF 高于 1.0 意味着
position 相对 liquidation threshold 是 over-collateralised。当 HF
向 1.0 drift 时，您的保护会变薄。一旦 HF 跌破 1.0，任何人 (包括您)
都可以调用 liquidate，protocol 会通过 4-DEX failover 把 collateral
route 成您的 principal asset。Recovery 是 slippage 之后的净额。

对于 illiquid collateral，default 时 basket 会在 default time 全额
转移给您 — 它在公开市场实际值多少，都由您承担。

<a id="loan-details.collateral-risk:borrower"></a>

#### 如果您是 borrower

这是您锁定的 collateral。请让 HF 安全地高于 1.0 — 抵御 volatility
时，常见的 safety margin 是 1.5。提高 HF 的 levers：

- **Add collateral** — 给 basket top up。User-only action。
- **Partial repay** — 减少 debt，提高 HF。

一旦 HF 跌破 1.0，任何人都可以触发 HF-based liquidation；swap 会
以受 slippage 影响的价格出售您的 collateral 来偿还 lender。在
illiquid collateral 上，default 会把您的全部 collateral 转给 lender，
且没有任何东西留给您 claim。

<a id="loan-details.parties"></a>

### Parties

Lender、borrower、lender vault、borrower vault，以及两个 position
NFTs (双方各一)。每个 NFT 都是带 on-chain metadata 的 ERC-721；
transfer 它，也会 transfer claim 权利。Vault contracts 对 address
是 deterministic 的 — 跨 deploy 仍是同一 address。

<a id="loan-details.actions"></a>

### Actions

Action interface 由 protocol 按 role gated。下面的 role-specific tabs
列出每一方可用的 actions。Disabled actions 会显示从 gate derive
出来的 hover-reason ("Insufficient HF"、"Not yet expired"、"Loan
locked" 等)。

无论 role 如何，所有人都可用的 permissionless actions：

- **Trigger liquidation** — 当 HF 跌破 1.0 时。
- **Mark defaulted** — 当 grace period 在未全额偿还的情况下到
  期时。

<a id="loan-details.actions:lender"></a>

#### 如果您是 lender

- **Claim as lender** — 仅在 terminal state 可用。返回 principal 和 interest
  减去 loan 创建时固定的 treasury cut (按当前费率创建的 loan 为
  `{liveValue:treasuryFeeBps}`%；consent on 时，会再由您的
  time-weighted VPFI interest-fee discount 降低)。会 burn lender position NFT。
- **Initiate early withdrawal** — 以 asking price 把 lender position
  NFT list 出售。完成销售的 buyer 会接管您这一侧；您获得 proceeds。
  sale fill 前可以 cancel。
- 可选地 delegate 给持有相关 action permission 的 keeper — 见 Keeper
  Settings。

<a id="loan-details.actions:borrower"></a>

#### 如果您是 borrower

- **Repay** — full 或 partial。Partial 会减少 outstanding 并提高 HF；
  full 会触发 terminal settlement。
- **Preclose direct** — 现在从您的 wallet 支付 outstanding amount，
  并 release collateral。
- **Preclose offset** — 通过 protocol 的 swap router 出售部分
  collateral，用 proceeds repay，并返还剩余。两步：initiate，然后
  complete。
- **Refinance** — 为新 terms 发布 borrower offer；一旦 lender accept，
  complete refinance 会 atomically swap loans，collateral 始终不离开
  您的 vault。
- **Claim as borrower** — 仅在 terminal state 可用。full repayment 时返还
  collateral；default / liquidation 时也可能还有 surplus，因为系统只取走偿还债务
  和了结它所需的那部分 collateral——参见上文的 Claim Center 一节。会 burn borrower position NFT。

---

<a id="matching-opensea-offers-on-a-prepay-listing"></a>

### 在 prepay listing 上匹配 OpenSea 报价

一旦您的 prepay listing 在 OpenSea 的市场上上线，休闲买家
有时会直接在您的令牌上放置 **item offers** — 与您特定的
抵押品相关联的出价，而不是与集合中的任何令牌相关联。
Vaipakam 在 Loan Details 页面上实时显示这些 item offers
— "在 OpenSea 上架抵押品" 下方的一个单独面板，每个
传入报价一行。该面板应用 **缓冲阈值** — 出借人的结算
entitlement（已包括本金 + 完整票面（在 full-term-interest
贷款上）或 pro-rata 利息（否则）— 参见
`PrepayListingFacet.getPrepayContext().lenderLeg`），加上
国库削减，加上安全缓冲 — 并将未达到的报价 **变灰**。您可以
在每个级别看到市场兴趣，但只能匹配协议实际会结算的报价。

集合范围 / criteria 报价（集合中任何令牌都可以满足的出价）
留在 OpenSea 上，但在 应用的 Match 面板中 **不显示** — 协议
结算的多腿 consideration 在没有 v1 中没有的合约端 plumbing 的
情况下无法针对 criteria 报价重建。如果您唯一的入站需求是集合
范围的，今天的实用路径是等待特定项目的出价，或将列表保留在
您的固定 ask 上，让任何买家直接满足它。您无法手动自己结算
集合范围的出价 — 抵押品 NFT 存在于您的 Vaipakam vault 中，
Vaipakam 端 Seaport 订单是唯一授权的结算形式。

在强制 OpenSea 协议费用和/或创作者版税的集合上，应用确实
渲染报价面板 — 来自 OpenSea API 的 fee-schedule 获取被视为
咨询性的；实际的 fulfillment 数据在 MATCH 单击时获取。Match
面板渲染与 fee-schedule 获取状态无关；单击时的 fulfillment-
data 获取是门控。如果该获取失败（速率限制、API 中断或不支持的
集合形状），应用端 Match 单击处理程序在构建任何
`NFTPrepayListingAtomicFacet.matchOpenSeaOffer` 交易之前
中止 — 没有 calldata，没有签名提示，没有 revert。链上函数
本身不是返回 `bool` 的选择器；当它运行时返回 `bytes32`
orderHash 或 revert。因此强制费用集合的面板可能会显示可浏览
的报价，但并非所有报价在给定时刻都可点击匹配。

当您找到可接受的报价并单击 **匹配报价** 时，应用会打开
**确认匹配** 模态框，它重申 匹配值（OpenSea 报价
的总金额 — 而不是 diamond 将结算的净金额；在强制费用集合上，
`NFTPrepayListingAtomicFacet.matchOpenSeaOffer` 在运行 lender /
treasury / borrower 分割之前计算 `effectiveAsk = offerValue -
bidderFeeTotal`，因此 diamond 实际分配的净额小于模态框的
标题）并提供 atomic-match 流程的通用说明。确认后，应用发送
一个单一的 `matchOpenSeaOffer` 交易，将出价人的报价与新构建的
diamond 端反订单捆绑到单个 Seaport `matchAdvancedOrders` 调用中
— 出价人 的满足、反订单的列表端 leg（无论您之前是否有 v1
prepay listing 上线；atomic 路径支持 `existingHash == 0`）以及
diamond 的结算瀑布都原子地在一个块中登陆。交易要么完全成功
（贷款以已还款关闭、NFT 转移、销售收益分割），要么完全 revert（没有
任何移动），并且在列表轮换和结算之间 **没有窗口** 让第三方
买家以匹配价格介入。

> **没有竞争窗口 — 按构造原子。** 这是 v1 两步 "cancel + post"
> 模式的结构性收尾：在 v1 下，应用会将列表作为单独的
> `updatePrepayListing` 交易轮换，将轮换的价格留在 OpenSea 上
> 直到出价人的 `fulfillOrder` 在后续块中登陆 — 任何监视
> mempool 的人都可以从出价人的出价中 snipe。Atomic 路径通过
> 将两个订单绑定到一个 Seaport match 调用中来关闭该漏洞：
> 要么出价人 以约定价格填充，要么整个交易 revert。

**单击 Match 之前您仍想验证的内容：**

- **在模态框中确认 匹配值。** 模态框显示 OpenSea 报价的
  总金额。在强制费用集合上，diamond 针对出价人端市场
  / creator fee 腿之后的净有效 ask 结算，因此模态值可能高于
  用于 lender / treasury / borrower 分割的金额。出价人地址
  和精确分割在模态框或 OpenSea Offers 面板行（行显示 value、
  payment token、报价类型、截断的出价人 和 end time）中都
  没有分解。分割由 diamond 在结算时在链上强制 — 协议的结算
  缓冲保证有效 ask 覆盖出借人的结算 entitlement（已包括
  本金 + 完整票面（在 full-term-interest 贷款上）或 pro-rata
  利息（否则））加上国库削减，因此分割对您始终至少是中性的。
  如果您希望在确认之前查看预计分割，diamond 将
  `PrepayListingFacet.getPrepayContext(loanId, asOfTimestamp)`
  公开为可调用视图 — 它返回结算瀑布将在给定时间戳路由的
  lender 和 treasury 腿，剩余部分归您所有。
- **检查集合的 OpenSea 费用态势。** 如果集合强制 OpenSea
  协议费用或创作者版税，atomic 路径需要 SignedZone
  `extraData` / criteria-resolver plumbing，应用通过 agent 的
  OpenSea fulfillment-data 代理（PR #349）在 MATCH 单击时
  获取。Match 面板渲染与 fee-schedule 获取状态无关；单击时
  的 fulfillment-data 获取是门控。如果该获取失败（速率限制、
  API 中断、不支持的集合形状），应用端单击处理程序在构建
  链上 `matchOpenSeaOffer` 交易之前中止 — 不构建 calldata，
  不触发签名提示，不预先显示横幅。您可以稍后重试单击（获取
  可能只是短暂的 API blip），或同时在 OpenSea 上直接以 listed
  ask 满足列表。

---

<a id="chapter.how-liquidation-actually-works"></a>

## 清算实际运作机制

您在报价时同意的风险披露用两句话概括了最坏情况。本节解释了底层机制——如果您想了解为什么要存在实物退路（in-kind fallback），或者您的贷款实际上会走四个分支中的哪一个，这将非常有用。

决定分割的合约函数是 `LibFallback.computeFallbackEntitlements`。它按顺序遍历四个案例；第一个匹配的案例将被执行。

<a id="liquidation-mechanics.case-1"></a>

### 案例 1 — 预言机可用，抵押品价值 ≥ 应付金额

健康路径。Chainlink 价格喂价响应正常，Soft 2-of-N 次级法定人数（Tellor + API3 + DIA）未产生分歧，且按预言机定价，罚没的抵押品足以覆盖所欠金额。

发生的情况：

- 出借人收到价值（本金 + 应计利息 + 3% 退路奖金）的**抵押资产**，按预言机定价。实际上：出借人按公允价值获得偿付，但以抵押资产而非借贷资产支付。
- 国库收取的本金 2% 的溢价，也以抵押品定价。
- 借款人收到抵押品的**余项**。这是一笔真实的退款——它是覆盖出借人索赔所不需要的超额抵押部分。

示例：一笔 1000 USDC 的贷款，抵押品为 0.6 WETH（3000 美元抵押品，1000 美元债务）。预言机定价 ETH 为 5000 美元/WETH；债务 + 利息 + 奖金 = 1050 美元。出借人收到 0.21 WETH（价值 1050 美元），国库收到 0.004 WETH（2% 溢价，价值 20 美元），借款人收到剩余的约 0.386 WETH。

<a id="liquidation-mechanics.case-2"></a>

### 案例 2 — 预言机可用，抵押品价值 < 应付金额

水下（资不抵债）路径。预言机正常工作，但即使按预言机价格计算，罚没的抵押品价值也低于应付金额。常见于波动资产崩盘，抵押品价值下降速度超过 HF 反应速度的情况。

发生的情况：

- 出借人收到**全部**罚没的抵押资产。
- 国库不收取任何费用。
- 借款人什么也收不到——没有余项可退还。

出借人承担缺口。对借款人、协议或任何第三方不再有进一步的索赔。这就是风险披露中“收回的资产可能少于借出的资产”这一行专门警告的情况。

示例：同样的 1000 USDC / 0.6 WETH 贷款，但 ETH 跌至 1500 美元/WETH。抵押品现价值 900 美元；债务为 1050 美元。出借人收到全部 0.6 WETH（价值 900 美元），国库为 0，借款人为 0。

<a id="liquidation-mechanics.case-3"></a>

### 案例 3 — 预言机法定人数不可用

黑暗预言机路径。Chainlink 的延迟超过了波动上限，且 2-of-N 次级法定人数无法达成一致（每个次级预言机要么离线，要么与主预言机不一致）。协议没有可信的价格来计算贷款的任何一侧，因此无法计算公允分割。

发生的情况：

- 出借人收到**全部**罚没的抵押资产，**无论计算出的价值如何**（因为没有任何计算是可信的）。
- 国库不收取任何费用。
- 借款人什么也收不到。

支付情况与案例 2 相同，但原因根本不同：协议并非判定“抵押品价值低于债务”，而是判定“我不信任这里的任何数字，因此出借人获得整个罚没资产包，并承担其在公开市场上的最终价值”。

会发出不同的链上事件 (`LiquidationFallbackOracleUnavailable`)，以便审计师在事后分析中区分这两条路径。

<a id="liquidation-mechanics.case-4"></a>

### 案例 4 — 任意一侧为非流动性资产

非流动性资产路径。借贷资产、抵押资产或两者都不符合协议分类器中的“流动性”标准（没有 Chainlink 喂价，或没有超过交易量阈值的 Uniswap-V3 式集中流动性池）。常见于 NFT 抵押品和长尾代币。

违约时发生的情况：

- 出借人实物接收**全部抵押品**，无论市场价值如何。
- 不对“所欠金额”和“余项”进行划分——无法应用预言机定价。
- 资产价值可能大幅高于或低于所欠金额。不保证可转售性。

双方在创建报价时都同意了这一点——风险披露中的“非流动性资产”条款涵盖的正是这种情况。除非双方知情选择进行涉及非流动性资产的贷款，否则无法触及此分支。

<a id="liquidation-mechanics.why-in-kind"></a>

### 为什么是实物支付，为什么不总是现金？

协议以抵押资产单位而非总是换成借贷资产进行支付的三个原因：

- **定序器/DEX 停机**：当协议无法安全执行互换（滑点 > 6%、流动性稀缺、DEX 回滚、定序器宕机）时，最安全的操作是直接交付已有的东西——罚没的抵押品。不惜代价强制互换会锁定损失。
- **黑天鹅包络线**：在波动级联中，预言机可用路径可能在几分钟内消失。预设实物退路使协议在每个价格源都退化时仍能保持功能。
- **交易对对手方回收**：在索赔时，出借人（或其 keeper 机器人）可以在完整的 4-DEX failover 上获得第二次尝试机会。如果届时情况已恢复正常，他们可以通过在清算时尝试过的同一路由基础设施，将实物抵押品出售为借贷资产。

<a id="liquidation-mechanics.claim-time-retry"></a>

### 索赔时重试

`ClaimFacet.claimAsLenderWithRetry` 允许出借人（或代表出借人 NFT 的 keeper）在贷款处于 `FallbackPending` 状态时提供互换适配器调用（0x → 1inch → Uniswap V3 → Balancer V2）的排名重试列表。库遍历列表，在第一次成功时提交，并将出借人 + 借款人的索赔重写为本金资产收益。

完全失败将保留记录的抵押品分割原样，并将贷款终端转换为违约 (Defaulted) 状态——此时出借人拿走实物抵押品，并可以自由通过任何外部场所出售。

<a id="liquidation-mechanics.internal-match-rescue"></a>

### 索赔前内部匹配救援

在任何外部互换运行之前——在 HF 清算、基于时间的违约以及索赔时——协议首先检查是否存在可以完全无需 DEX 参与即可结算此贷款的**反向贷款**。

如果贷款 A 需要将 WETH 出售为 USDC，而贷款 B 需要将 USDC 出售为 WETH，则两者可以直接匹配：A 的抵押品覆盖 B 的债务，反之亦然，按协议预言机定价。没有聚合器，没有滑点，没有互换费。借款人保留了远多于其抵押品的资产；出借人按预言机价格获得足额偿付。

此内部匹配路径自动运行：

- **在 HF 清算时** — 当 keeper 调用 liquidate 且存在反向交易对手时，协议在内部结算而非互换。Keeper 仍能赚取撮合激励。
- **在基于时间的违约时** — 在违约互换前进行同样的检查。
- **在索赔时** — 当出借人索赔卡在 `FallbackPending` 状态的贷款时，协议会重新检查是否存在反向交易对手。这是一个真正的第二次机会：可匹配贷款池在不断增长，因此在清算最初失败时不存在的交易对手，在您索赔时可能已经存在。

由于清算时互换*瞬时*失败（暂时的滑点峰值、DEX 回滚、过时的预言机 tick）而进入 `FallbackPending` 的贷款是主要的救援候选对象——底层抵押品通常仍然完全流动，反向贷款可以干净地清除它。协议仅要求预言机仍能对资产定价；它不要求 DEX 具有深度，因为内部匹配从不涉及 DEX。

如果不存在反向交易对手，协议将回退到上述外部聚合器路径。内部匹配是一种只要可用就绝对更好的优化，绝非阻碍。

---

<a id="chapter.allowances"></a>

## Allowances

<a id="allowances.list"></a>

### Allowances

列出您 wallet 在这条 chain 上授予 protocol 的每个 ERC-20 allowance。
数据来自对 candidate-token list 扫描 on-chain allowance views。
Revoking 会把 allowance 设为 zero。

按 exact-amount approval policy，protocol 从不要求 unlimited
allowances，所以典型的 revocation list 很短。

注意：Permit2-style flows 通过单个 signature 避免 protocol 上的
per-asset allowance，所以这里的 clean list 不会阻止未来 deposits。

---

<a id="chapter.alerts"></a>

## Alerts

<a id="alerts.overview"></a>

### 关于 Alerts

一个 off-chain watcher 会以 5-minute cadence poll 与您 wallet 相关
的每笔 active loan，读取每笔的 live Health Factor，并在 unsafe
direction 出现 band crossing 时，通过配置的 channels fire 一次。
无 on-chain state，无 gas。Alerts 是 advisory — 它们不会移动 funds。

<a id="alerts-inbox"></a>

### 提醒收件箱

提醒页面按从新到旧的顺序读取索引为已连接钱包在其网络上保存的收件箱，每次五十行。每一行都写给写入时持有该贷款仓位的钱包：贷款开始；部分和全部还款，包括提前结清、再融资、换币还款以及出售抵押品结清；违约或清算；内部撮合结清；索引看到已结束但无法判断如何结束的贷款；到期前 7 天和 1 天的通知；进入宽限期和宽限期结束；以及健康度降到 1.5、1.2 和 1.05 以下。健康度提醒由协议的 keeper 写入，因此只在它运行时、且只对适用健康度的贷款才会出现。奖励条目的最后通知和过期提醒发给该条目的所有者。每一行只是一个指引，从不是金额：贷款页面会读取链上数据。针对其他网络或钱包的回应会被拒绝，无法读取的行会被计数，未知类型会按名称显示。顶部的计数由索引自己对所有行统计：ID 大于此浏览器中记录为已读的最新 ID 的行数；ID 只按写入顺序增长，所以带有较早区块号的行也会被计入。打开页面时，到那时为止写入的所有行都会记录为已读。已读标记只保存在此浏览器中，并且只会向前推进。Telegram、推送、健康度警告和还款提醒就在收件箱下方设置。每一行都是历史记录：它说明写入该行时贷款或条目的状态，从不表示现在仍是如此；奖励到期行表示该条目已开始退回计划，而不是已经完成。

<a id="activity-history"></a>

### 活动

活动页面读取索引的 `GET /activity?wallet=`，按 `block:logIndex` 游标每页五十行。索引从两部分作答：钱包曾持有仓位的任何贷款的每个事件(参与历史)，以及按共享参与者规则(执行者加上每种事件列出的当事方)提到该钱包的每个事件；后者在摄取时逐个事件记录，较早存储的历史则由一次性回填逐页记录。回填读过最新存储事件之前，`walletComplete` 为 false，此时页面说明较早的活动可能缺失，并且不宣称已到末尾。钱包筛选不能与其他筛选同时使用。

第一页还包含尚未最终的事件(安全区块之上、尚未读取时间)，以及经对账读取发现终止状态的贷款，按观察到的状态和区块放在信息流中的位置。同一交易的事件合为一行，以其第一个非记账事件开头(记账事件指代币转账、授权、明细附带事件、兑换尝试)。金额只取自索引的规范化字段，绝不取自原始参数；参与者规则可能记录的每种事件都有标签，未知类型会显示其名称。开立贷款的交易以贷款开立开头，接受或撮合列在其下。一行所列的钱包是共享行为者规则记录该事件所归属的钱包，可能与交易发送者不同。索引未记录份数的多份代币会说明这一点；若无法读取核查发现的贷款结束记录，页面会说明可能缺少部分记录，且不声称列表已完整。

<a id="alerts-channels"></a>

### Telegram、推送与警告

> 目前尚未提供 Push 提醒：不会通过 Push 发送任何内容，也不会为此收费。本节关于 Push 的说明在其推出后适用。Telegram 免费发送相同的提醒。

每项更改都是对一条明文消息的 EIP-191 签名，消息写明操作、钱包、网络和时间；提醒服务在十分钟内只接受每个已签名请求一次，保存只携带它所更改的设置。服务会保存钱包、网络、设置，以及连接后的 Telegram 聊天 ID；它不会把这些返回给应用，因此每张卡片只说明此浏览器做过的操作。只有测试提醒到达聊天，Telegram 连接才算得到证明。用普通钱包解除连接会清除所有网络，智能账户只清除已签名的网络，而开启了保护模式的网络会保留该聊天，直到保护等待期结束。只有当服务状态表明两个发送方都能通过同一频道发送时才提供推送；如果只覆盖还款提醒的发送方，警告可能无法通过推送送达。三条健康度线默认是 1.5、1.2 和 1.05，可以在这里修改，每条都要高于下一条，最后一条高于 1.0。连接 Telegram 和开启推送会先要求接受条款；关闭任何功能都不会要求。

<a id="alerts-paid-push"></a>

### 付费推送提醒

> 目前尚未提供 Push 提醒：不会通过 Push 发送任何内容，也不会为此收费。本节关于 Push 的说明在其推出后适用。Telegram 免费发送相同的提醒。

你的同意是存储在链上的上限：每笔贷款的每一方你最多支付的 VPFI。卡片会同时显示合约自身对它是否覆盖当前费用的判断。基础模式按当前费用同意；高级模式可以输入从当前费用到协议上限 50 VPFI 之间的金额，同意上限即表示接受治理可能设定的任何费用。只有在提醒服务表示会收费的网络上才提供同意，被制裁筛查标记的钱包永远不会看到它，并且会先请求条款。先有复核和试运行，在钱包打开前会再读取一次费用：如有变动，则不发送任何内容。撤回会把上限设为零，只要存储了上限就始终提供，即使协议暂停或无法询问提醒服务。没有同意记录的部署两者都不提供，卡片会说明它是否仍可能收费。

<a id="alerts.threshold-ladder"></a>

### Threshold Ladder

用户配置的 HF bands ladder。跨入更危险的 band 会 fire 一次，并 arm
下一个更深的 threshold；回到上方 band 后会 re-arm。Defaults：1.5
→ 1.3 → 1.1。对 volatile collateral，更高的数字更合适。Ladder
唯一的工作，就是在 HF 跌破 1.0、触发 liquidation 之前把您提醒出来。

<a id="alerts.delivery-channels"></a>

### Delivery Channels

> 目前尚未提供 Push 提醒：不会通过 Push 发送任何内容，也不会为此收费。本节关于 Push 的说明在其推出后适用。Telegram 免费发送相同的提醒。

两条 rail：

- **Telegram** — 带有 wallet 短地址、loan id 和当前 HF 的 bot
  私信。
- **Push Protocol** — 通过 Vaipakam Push channel 的 wallet
  直达通知。

两者共享 threshold ladder；为避免 drift，per-channel 警告级别
故意不单独暴露。Push channel publishing 当前在等待 channel 创建
期间保持 stub 状态。

---

<a id="chapter.position-lookup"></a>

## 查询持仓

<a id="position-lookup.check"></a>

### 核查一个持仓

*将随下一个应用版本推出。*

Vaipakam 持仓是代币，可能出现在交易市场上。在购买之前，或想看看某个钱包持有什么，
请在应用中打开 **查询持仓**（`app.vaipakam.com/lookup`）。无需钱包，页面上也不会要求你签名。

可以粘贴以下两种内容之一：

- **该代币的市场链接或区块浏览器链接。** 应用会在区块链上读取该代币，告诉你它是否为
  Vaipakam 持仓、位于哪个网络、其贷款或报价处于什么状态，以及当前由谁持有。指向其他
  合约的链接会被标明不属于我们。
- **钱包地址。** 应用会列出该钱包在我们所有网络上持有的 Vaipakam 持仓，并在显示前
  逐一在区块链上重新读取。该列表来自我们的记录，可能比区块链晚几分钟；要确认某一个
  代币，请粘贴它的链接。

持仓代币就是从其贷款中领取款项的权利。Vaipakam 从不要求你连接钱包或签署任何内容来查询
持仓。要求这样做的查询页面是假的。

---

<a id="chapter.keeper-settings"></a>

## Keeper Settings

<a id="keeper-settings.overview"></a>

### 关于 Keepers

每个 wallet 最多 5 个 keepers 的 keeper allowlist。每个 keeper 都有
一个 action permission set，用来授权它对**您这一方**的 loan 执行特定
maintenance calls。Money-out paths (repay、claim、add collateral、
liquidate) 按设计都是 user-only，不能 delegate。

action time 还会应用两个额外 gates：

1. master keeper-access switch — 一个 one-flip emergency brake，
   可以禁用所有 keeper，而不触动 allowlist。
2. 在 Offer Book 或 Loan Details interface 上设置的 per-loan
   opt-in toggle。

只有四个条件都为 true 时，keeper 才能 act：approved、master switch
on、per-loan toggle on，并且该 keeper 具有对应的 action permission。

<a id="keeper-settings.approved-list"></a>

### Approved Keepers

当前暴露的 action permissions：

- **Complete loan sale** (lender 一方，secondary-market exit)。
- **Complete offset** (borrower 一方，通过 collateral sale 进
  行 preclose 的第二段)。
- **Initiate early withdrawal** (lender 一方，将 position list 出售)。
- **Initiate preclose** (borrower 一方，启动 preclose flow)。
- **Refinance** (borrower 一方，对新 borrower offer 进行 atomic
  loan swap)。

frontend 尚未 reflect 的 on-chain permissions 会得到清晰的
"invalid permission" revert。Revocation 会在所有 loans 上即时生效
— 无等待期。

---

<a id="chapter.public-analytics-dashboard"></a>

## Public Analytics Dashboard

<a id="public-dashboard.overview"></a>

### 关于 Public Analytics

一个无需钱包的单链页面：它读取应用所指向的链（未连接钱包时为默认
读取链）。没有跨链汇总，也没有导出；要比较各链，请在每条链上分别
打开页面。两个来源，在使用处各自标明：

- 索引器无需密钥、开放 CORS 的读取 API——借贷、报价、回收和闭环
  数据；
- 通过公共 RPC 调用 Diamond 自身的视图函数——VPFI 代币与费用
  数据。

任一来源都可以直接查询，以复现页面显示的内容。

<a id="public-dashboard.loans-offers"></a>

### 借贷与报价

来自 `/loans/stats` 的按状态借贷计数，包括待结算、内部撮合和其余
类别，使各部分之和等于总数；ERC-20 与 NFT 租赁的小计，其中资产类型
尚未读取的活跃借贷会单独列出；以及来自 `/offers/stats` 的报价计数。
报价仅指 `offers` 表——免 Gas 的签名订单不计入——且已取消的报价会
从索引中移除，因此报价总数不是累计数字。缺失的计数显示"未报告"，
不可能的值显示"已报告，但不是可用的计数"；两者都不会显示为 0。

<a id="public-dashboard.recycling"></a>

### 回收账户与闭环

回收账户（`/metrics/recycling`）按计划自己的日序号列出每个计划日的
奖励池、其资金来源和提取额；未最终确定的日子不显示奖励池，未启用的
日子标为估算。闭环（`/metrics/loop-closure`）按 UTC 日显示领取支付
了多少、留在金库中多少、回收吸收了多少，并标明记录所到达的时刻。
低于显示精度的正数金额会加以标注，比例向下取整，未知数字绝不显示
为零。

<a id="public-dashboard.transparency"></a>

### 透明度与来源

Diamond 地址（附浏览器链接）、链，以及索引器游标的区块和时长。
每个来自索引器的数字都只新到这个游标为止；合并两个响应时，标明的是
较旧的游标。

<a id="public-dashboard.vpfi-transparency"></a>

### VPFI 代币

来自 Diamond 上的 `getVPFISnapshot()`：此链上的代币地址和
`totalSupply`。在规范链上，还包括上限、余量（`cap − totalSupply`，
即仍可铸造的数量）和铸造者。在镜像链上，快照不含上限和铸造者——那里
的供应通过 CCIP 代币池到达——因此页面显示本链供应量，并说明上限和
铸造者属于规范链，而不是显示零。未绑定的代币与无法读取的快照会分别
说明。

<a id="public-dashboard.fees"></a>

### 费用与金库

来自 `getTreasuryMetrics()`、`getTreasury()` 和
`getNumeraireSymbol()`，与快照在同一个 Multicall3 聚合中读取，并固定
在一个区块上，页面会标明该区块及其时长：

- 自费用账本开始以来，以及过去 24 小时和 7 天的费用，每笔在记录时
  以计价单位计值，之后不再重新计值；
- 协议在记录时无法计值的费用记为 0，时间窗口的合计最多只扫描最近
  10,000 条账本记录——这两者都只会使数字偏低，页面对此加以说
  明；
- 计价单位更换后之前的记录仍保留旧单位，因此更换之后的合计会在当前符
  号下把两种单位的金额相加，可能偏高也可能偏低；页面会说明之前的费用
  按旧单位计算；
- 金库地址。如果是外部地址，费用在收取时即转出，页面不显示其余额。
  如果 Diamond 本身就是金库，则显示其持有额，仅按出现在未结借贷中的
  资产计值，并包括代表金库存放在其他地方的金额。

失败的视图函数显示"无法读取"，且不会隐藏其他内容。

---

<a id="chapter.refinance"></a>

## Refinance

此页面仅限 borrower — refinance 由 borrower 在自己的 loan 上发起。

<a id="refinance.overview"></a>

### 关于 Refinancing

Refinance 会用新的 principal atomically pay off 您现有的 loan，并
以新 terms open 一笔新 loan，全部在一笔 transaction 中完成。
Collateral 始终留在您的 vault 中 — 没有 unsecured window。与任何
其他 loan 一样，新 loan 必须在 initiation 时通过 HF ≥ 1.5 gate。

<a id="refinance.position-summary"></a>

### 您的当前 Position

正在 refinance 的 loan 的 snapshot — 当前 principal、到目前为止
accrued interest、HF / LTV 和 collateral basket。新 offer 至少需要
size 到 outstanding amount (principal + accrued interest)；新 offer
中的任何 excess 都会作为 free principal 交付到您的 vault。

<a id="refinance.step-1-post-offer"></a>

### Step 1 — 发布新 Offer

发布带有目标 terms 的 borrower offer。在您等待时，旧 loan 继续
accrue interest；collateral 保持锁定。Offer 会出现在 public Offer
Book 中，任何 lender 都可以 accept。acceptance 之前可以 cancel。

<a id="refinance.step-2-complete"></a>

### Step 2 — Complete

新 lender accept 之后的 atomic settlement：

1. 由 accepting lender fund 新 loan。
2. 全额 repay 旧 loan (principal + interest，减去 treasury cut)。
3. 将旧 loan 标记为已还款。其 position NFT 不会被 burn：两枚都留在
   持有者手中，状态为 Loan Repaid。旧 lender 用自己的 NFT claim
   还款，旧 borrower NFT 作为收据保留。
4. Mint 新 position NFT。

如果新 terms 下 HF 低于 1.5，则 revert。

---

<a id="chapter.preclose"></a>

## Preclose

此页面仅限 borrower — preclose 由 borrower 在自己的 loan 上发起。

<a id="preclose.overview"></a>

### 关于 Preclose

borrower-driven early termination。两条 paths：

- **Direct** — 从您的 wallet 支付 outstanding amount (principal +
  accrued interest)，并 release collateral。
- **Offset** — initiate offset，通过 protocol 的 4-DEX swap failover
  为 principal asset 出售一部分 collateral；complete offset，用
  proceeds repay，剩余 collateral 返回给您。

没有 flat early-close penalty。

<a id="preclose.position-summary"></a>

### 您的当前 Position

正在 preclose 的 loan 的 snapshot — outstanding principal、accrued
interest、当前 HF / LTV。Preclose flow 在 exit 时**不**要求 HF ≥ 1.5
(这是 closure，不是 re-init)。

<a id="preclose.in-progress"></a>

### Offset In Progress

State：offset 已 initiate，swap 仍在执行中 (或 quote 已被
consume，但 final settle pending)。两个 exits：

- **Complete offset** — 用 realised proceeds settle loan，返还
  剩余。
- **Cancel offset** — abort；collateral 保持锁定，loan 不变。当 swap
  在 initiate 和 complete 之间向不利方向移动时使用。

<a id="preclose.choose-path"></a>

### 选择 Path

Direct path 会消耗 wallet 中的 principal asset liquidity。Offset path
通过 DEX swap 消耗 collateral；当您手上没有 principal asset，或也
想退出 collateral position 时，这是 preferred path。Offset slippage
由 liquidations 使用的同一 4-DEX failover (0x → 1inch → Uniswap V3
→ Balancer V2) 约束。

---

<a id="chapter.early-withdrawal-lender"></a>

## Early Withdrawal (Lender)

此页面仅限 lender — early withdrawal 由 lender 在自己的 loan 上发起。

<a id="early-withdrawal.overview"></a>

### 关于 Lender Early Exit

lender positions 的 secondary-market mechanism。您以选定价格 list
position NFT 出售；acceptance 时，buyer 付款，lender NFT 的 ownership
转给 buyer，buyer 成为未来所有 settlement (terminal 时 claim 等) 的
lender of record。您带着 sale proceeds 离开。

Liquidations 仍然是 user-only，并且**不会**通过 sale delegate — 只有
claim 权利会 transfer。

<a id="early-withdrawal.position-summary"></a>

### 您的当前 Position

Snapshot — outstanding principal、accrued interest、剩余时间，以及
borrower side 当前的 HF / LTV。这些数字会决定 buyer market 预期的
fair price：buyer 的 payoff 是 terminal 时的 principal 和 interest，
再扣除剩余时间里的 liquidation risk。

<a id="early-withdrawal.initiate-sale"></a>

### Initiate the Sale

以您的 asking price 通过 protocol list position NFT 出售。buyer
complete sale；sale fill 前您可以 cancel。可选地 delegate 给持有
"complete loan sale" permission 的 keeper；initiate step 本身保持
user-only。

---

<a id="chapter.stuck-token-recovery"></a>

## 被困代币找回

本节涵盖了大多数用户永远不会遇到的**极端情况 (EDGE CASE)**。在点击底部的找回链接之前，请完整阅读本节内容——根据协议的制裁政策，声明错误的来源可能会导致您的 vault 被锁定。

<a id="stuck-recovery.what"></a>

### 什么是“被困代币”

您的 Vaipakam Vault 代理是协议的内部存储，它**不是**存款地址。协议支持的每一项存款都必须通过 Vaipakam 的 Facet 入口点进行，这些入口点会在报价创建、贷款接受或存入操作中，将资金从您的钱包“拉取”到您的 vault。在这些流程之外到达 vault 的代币——例如直接从钱包进行的 `IERC20.transfer` 或复制粘贴 vault 地址进行的 CEX 提现——会在没有协议簿记的情况下停留在那里。资产查看器通过仅显示协议追踪的余额来隐藏这些代币。

代币被困主要有两种方式：

1. **您误操作发送了代币。** 您将 vault 地址（从 Dashboard 或区块链浏览器获取）复制到了 CEX 提现字段或钱包的发送表单中并提交。代币未经过协议的存款路径直接进入了您的 vault。

2. **第三方发送了代币（“粉尘攻击”）。** 有人从被标记的钱包向您的 vault 转入少量代币，试图将您的地址与其声誉关联起来。这是针对无许可链上高知名度地址的一种真实攻击手段。

<a id="stuck-recovery.taint-poisoning"></a>

### 关于“污点污染”

如果第三方发送者在制裁名单上，通用的链上分析工具可能会将您的 vault 标记为“制裁相关”，即使您从未接触过这些转入的代币。链上没有任何方法可以撤销这一操作——转账事件是永久性的。Vaipakam 的**内部**簿记不受影响（我们仅追踪协议介导的存款，粉尘永远不会进入我们的计数器），因此您的贷款/存入/索赔仍可正常进行。但外部工具由于不了解我们的会计机制，可能会显示警告。

<a id="stuck-recovery.dont-recover"></a>

### 何时不应找回

如果您**不是**自己发送的这些代币，**请不要尝试找回它们**。找回操作要求您声明发送者的地址。如果该地址在制裁名单上，您的 vault 将根据协议的制裁政策被锁定，直到该来源从预言机中除名。

不属于您的代币请不要去动。通过声明一个您并不实际拥有的“干净”地址来找回代币同样不明智——协议虽然无法在链上验证您的声明，但外部预言机工具后续可能会产生分歧。

最安全的做法是忽略这些未经请求的粉尘代币。它们不会影响您的协议余额或任何活跃的贷款/报价。

<a id="stuck-recovery.when-recover"></a>

### 何时可以找回

当您因失误亲自发送了代币，且您控制着来源钱包，并且确认该来源不在任何制裁名单上时（例如您自己的 EOA 钱包、您提现的 CEX 热钱包等）。

<a id="stuck-recovery.flow"></a>

### 找回流程

1. 访问 [找回页面](https://app.vaipakam.com/recover)。
2. 输入代币合约地址、您发送的来源地址和金额。
3. 仔细阅读屏幕上的确认说明。
4. 输入 “CONFIRM” 以启用签名。
5. 在您的钱包中签署 EIP-712 确认。
6. 提交交易。

结果有两种可能：

- **来源干净** → 代币会计入您 vault 的记录余额。请照常从 vault 提取；如果开启了受保护账户模式，将适用其付款延迟。
- **来源被标记** → 代币留在 vault 中，您的 vault 根据协议的制裁政策被锁定。如果该地址后续被从制裁预言机中移除，锁定会自动解除。

<a id="stuck-recovery.disown"></a>

### 声明弃权未经请求的代币（合规审计追踪）

如果您希望在链上保留一份公开记录，声明您 vault 中的某些代币余额**不**属于您，协议提供了 `disownUntracked(kind, asset, tokenId)` 函数。它会发出一个事件 (`UntrackedDisowned`)，除此之外不改变任何内容——代币仍像以前一样留在 vault 中。在合规纠纷中，如果 CEX 或监管机构询问“您是否收到了这些资金？”，这很有用：您可以指向该链上事件。

目前 `disown` 函数仅通过直接合约调用公开；Vaipakam 前端尚未提供对应按钮。请使用区块链浏览器的“Write Contract”界面或合约交互工具进行调用。

<a id="chapter.how-vpfi-discounts-work"></a>

## VPFI 折扣如何运作

在 canonical 链 Base 的 vault 中持有 VPFI，可以让您在平台运行的每条链
上获得协议自身费用的折扣。持有越多、持有越久，tier 越高，折扣越大。
tier 列表见上方的 [Tier ladder](#dashboard.fee-discount-consent)；
governance 可以修改它。

折扣适用于：

- **作为 lender**：协议从您所赚利息中收取的利息费。每次结算利息时
  （例如还款、preclose 或 refinance）都会读取，使用的是当时的 tier，
  而不是 loan 开始时的 tier。
- **作为 borrower**：loan 开始时收取的 Loan Initiation Fee。只在 accept
  时读取一次，并固定在该 loan 上。仅当 lending asset 为 liquid 时适用；
  illiquid 的 loan 支付全额费用。

折扣直接从费用本身扣减，以 loan 的资产计价，不会为此从您的 vault 中
转出任何 VPFI。唯一的例外是在配置了 VPFI 价格参考的部署上，lender 的
折扣可以改为从您的 vault 中以 VPFI 结算；上线时没有配置。本章讨论的是
这种持有折扣。另一种付费费用模式"Full"保持关闭，除非某个部署将其开启。

<a id="vpfi-discounts.turning-on"></a>

### 开启折扣

折扣需要主动开启（opt-in）。开关位于 VPFI 页面，每条链各有一个，因为
每条链保存自己的设置：

- **在收取费用的链上**，开关必须打开；否则无论您的 tier 是多少，该链
  都会收取全额费用。
- **在 Base 上**，即使您从不在那里借入或借出，开关也必须打开。开关
  关闭期间，Base 会向所有其他链发送您的 tier 为零。

当您在 Base 上关闭折扣时，应用会紧接着发送一次 tier 更新，让所有其他链也停止使用折扣：Base 会向它们发送您的 tier 为零。如果第二步失败，页面会说明，其他链会保留您最后的 tier，直到有新的 tier 发出。在其他任何链上关闭折扣，只会改变那一条链。

当协议把 VPFI 记录在您的 vault 中时，它才计入：包括您通过 VPFI 页面存入的 VPFI，以及协议发放到您 vault 中的 VPFI rewards。直接发送到您 vault 地址的代币不受协议跟踪，不会提高您的 tier。

<a id="vpfi-discounts.tier-calculation"></a>

### 您的 tier 如何计算

您的 tier 由三项独立的检查决定，三项都必须通过：

1. **最短持有期。** 在您当前的持有持续至少 3 天之前，tier 保持为零。
   持有从 vault 余额超过零的那一刻开始，一直持续到余额回到零。追加
   不会重新计时；全部取出则会。（3 天为默认值；governance 可将其设为
   2 到 14 天。）
2. **侧重近期的加权平均。** 您的余额按最近 30 天取平均，其中最后 7 天
   的权重是之前各天的三倍。平均不会追溯到当前持有开始之前，因此新
   持有者不会被一无所有的日子摊薄。（窗口、近期天数和权重都是
   governance 设置；窗口可为 14 到 30 天。）
3. **您触及过的最低 tier。** 与平均值分开，您的 tier 不能高于当前持有
   期间余额达到过的最低 tier，最多回看 30 天。按每天的最低点计算，
   因此同一天内下跌后又恢复，仍算作一次下跌。

这在实际中意味着：

- 在 loan 结算前夕存入，不会立刻提高您的 tier。新增金额必须先进入
  平均值，而您触及过的最低点仍会限制您。
- 一次让您低于某个 tier 门槛的取出，会立即降低您的 tier。
- 30 天以前的下跌不再限制您。

<a id="vpfi-discounts.other-chains"></a>

### 您在其他链上的 tier

tier 由 Base 计算。所有其他链都使用 Base 通过 Chainlink CCIP 发送的副本。当 Base 上发生以下任一情况时，Base 会更新您的 tier 记录：VPFI 进入或离开您的 vault（存入、取出，或发放到其中的 rewards）；一笔以您为出借人或借款人的贷款开始；某个贷款步骤冻结或释放您的 VPFI；或您调用 tier 刷新。每次更新时，如果副本内容会变化，Base 会向其他链发送新副本。

每条链单独送达。无法送达的链不会拖住其他链，并且**送达无法发出时，
绝不会导致您自己的操作失败**：您在 Base 上的 tier 立即更新，其他每条
链在送达之前都处于"待送达"状态。

送达由谁付费，取决于您的 tier 朝哪个方向变化：

- **较低的 tier** 只要预算付得起，就会立即发送，由协议付费。送达之前，
  该链继续使用您之前较高的 tier。
- **较高的 tier**，包括您在某条链上的第一次折扣，协议从不付费。有人通过
  送达调用支付其跨链费用时才会发送。在此之前，该链保留您之前的 tier。
  tier 表的变更也算作较高的 tier。
- 预算无法支付的更新**不会自动重发**。它会随着您在 Base 上等级记录的下一次更新发出，或在有人为您发起送达调用时发出。较高的 tier 等待送达调用。
- 任何人都可以发起该调用。较低的 tier 由协议支付；较高的 tier 由调用者支付跨链费用。合约提供这一调用；应用目前尚未提供，因此目前较高的 tier 只能通过直接调用合约到达其他链。

在以下情况下，副本不再计入，该链也就不提供折扣：

- 副本早于该链的最长有效期（默认 60 天，不少于 30 天）；或
- 副本基于比该链现在所知更旧的 tier 表生成。

只有当副本中的内容会发生变化时，副本才会重新发送：您的 tier、其折扣、有效期限，或 tier 表的版本。因此在 tier 表变更后，即使您的 tier 不变（只要不为零），您在 Base 上的 tier 记录的下一次更新都会向每条链发送一份新副本。如果这些都没有变化，副本已过期的链在有变化之前不会给予折扣。

如果您的 tier 只是因为时间推移而上升（持有期已满或平均值已追上），Base 要到您的 tier 记录下一次更新时才会察觉。tier 刷新调用可以随时进行这次更新；应用只会在您关闭折扣时替您调用。

<a id="vpfi-discounts.operators"></a>

### 面向运营者

折扣的跨链部分需要以下配置。列在这里，供运行自己部署的人参考。

**在 Base 上：**

- `VPFITokenFacet.setCanonicalVPFIChain(true)`。没有它，Base 会计算
  tier，但不会发送到任何地方。
- 指向 `VaipakamRewardMessenger` 的
  `RewardReporterFacet.setRewardMessenger`，以及 messenger 上列出所有
  其他链的 `setBroadcastDestinations`。
- 有资金的 broadcast 预算：`ProtocolBroadcastFacet.topUpBroadcastBudget()`
  （payable）。预算为空不会阻塞任何操作。它付不起的每次送达都保持
  待送达，并带原因发出 `TierPushDeferred`；`getTierPushStatus(user)`
  显示某个用户在每条链上的状态。预算不足意味着其他链会更长时间地使用
  旧 tier，因此请关注延迟并及时补充。

**在其他每条链上：**

- `RewardReporterFacet.setRewardMessenger(addr)`：该链唯一接受其 tier
  更新的发送方。
- `RewardReporterFacet.setBaseChainId(chainId)`：Base 的 EVM chain id
  （主网 8453，Base Sepolia 84532），而不是它的 CCIP chain selector。
- `ConfigFacet.setMirrorTierMaxAgeSec(seconds)`：副本计入的时长（默认
  60 天；低于 30 天的值会被拒绝）。调低后在下一次读取时生效。

**修改 tier 表：**

- Base 上的 `setVpfiTierThresholds` 和 `setVpfiTierDiscountBps` 会推进
  表的版本。其他链会从第一条携带新版本的 tier 更新（无论来自哪个用户）
  得知新版本。从那时起，基于旧表生成的每份副本都按无折扣处理，直到该
  用户自己的更新送达；而这些更新都属于较高的 tier，只有付费的调用者才能送达。
- `setTwaMinStakedDays` 修改最短持有期，但不推进版本。在下一次读取时
  生效。

<a id="chapter.next-app"></a>

## 下一版应用

Vaipakam 应用的下一版正在与当前版本并行、一页一页地构建。尚未
构建的页面会如实说明，并链接到仍在提供该页面的当前应用。已构建
页面上的每个数字都从链上读取并注明来源；无法读取的数字显示为
未知，绝不显示为零。

<a id="advanced-mode"></a>

### Basic 与 Advanced

Basic 显示大多数人需要的功能。Advanced 增加退出与结算工具、
自动化、签名订单、keeper 状态和账务明细。模式是保存在浏览器中的
显示选择：它只改变显示多少，不改变协议允许你做什么，也绝不隐藏
同意、阻碍或补救办法。

<a id="wallet"></a>

### 你的 wallet 与数字的来源

你自己的状态（loan、报价、vault、claim）从链上读取：先经由
wallet 的提供方，再经由只读 RPC 代理，最后经由网络的公共端点。
同步行会注明作出响应的来源，以及页面上最早一次读取距今多久；
"刷新"会重新读取全部内容。索引只用于全局数字（市场和历史），
并显示其区块高度和时效。处于不支持网络上的 wallet 在切换之前
看不到任何属于自己的内容。地址标签会打开应用自己的账户面板：带复制操作的完整地址、network、切换到其他每个受支持的 network，以及断开连接。钱包选择器只用于连接。连接后应用不进行任何名称服务查询，因此已连接的会话不会读取 Ethereum mainnet 上的任何内容，也不会访问页面 connect-src 列表之外的任何主机。

<a id="deployments"></a>

### 部署支持哪些功能

应用在每条链上绑定一个 Diamond，并在提供任何操作之前通过 loupe
读取其已路由的选择器。facet 刷新之后这个集合会改变；读取而不是
假定它，应用就能指出缺失的功能，而不是以 `FunctionDoesNotExist`
失败。在集合无法读取期间，不会提供任何签名步骤。

<a id="home-start"></a>

### Home：选择要做的事

Home 以要做的事开头，而不是协议术语：借入、出借、租用 NFT、出租
NFT，或管理你已有的内容。借入和出借先打开匹配的报价，没有时转向
发布你自己的报价。租赁涵盖 NFT 租赁的双方，NFT 始终存放在 vault
中。已连接的 wallet 还会看到三张可隐藏的入门卡片，隐藏选择保存在
浏览器中。

<a id="home-status"></a>

### Home：协议状态

Home 读取页面所描述链上的全局暂停、自动暂停窗口和 keeper 暂停，
并在任何情况下都说明结果。全局暂停会停止新仓位、claim、提取、
清算、违约和由 keeper 执行的结算；全额和部分还款以及追加抵押品
仍然可用，暂停时间会计入每笔未结 loan 的期限。自动暂停窗口会显示
结束时间；如有管理员暂停，它会持续得更久，新的自动窗口只能在冷却期
之后开启。keeper 暂停只会停止服务代你执行的步骤。无法读取的状态，
包括在先前答复之后失败的重新读取，都会在顶部显示为未知。单个资产
也可能被暂停；涉及它的流程会加以说明。

<a id="home-payouts"></a>

### Home：可领取

Home 逐页遍历出借方和借款方两侧的可领取视图，并按 loan 和角色
列出每笔款项。它不显示金额：一笔款项可能以多种资产、经多条路径
支付，每笔金额会在领取前由 Claims 说明。如果遍历在结尾之前停止，
Home 会说明实际可能比显示的更多。

<a id="home-loans"></a>

### Home：你的 loan

每笔处于 Active 或 FallbackPending 状态的 loan 都会连同角色、
条款、抵押品和阶段一起列出，并按紧急程度排序：宽限期已过、宽限期
内、fallback、期限无法读取、三天内到期、进行中。到期日和宽限期
结束时间来自协议的 loan 时钟，已包含暂停时间，非零时会显示出来。
health factor 是仪表盘视图中按 1e18 缩放的读数；读数为 0 表示没有
读数（资产没有价格，或读取失败），并照此显示。从同一报价、同一
角色、同一 ERC-20 开出的两笔或以上 loan 会合并：本金相加，利率按
本金加权并向下取整，显示有价格的 loan 中最低的 health factor，
没有价格的则计数。

定期付息的 loan 在到期日之前（含到期日当天）还有付息节点。付息节点的宽限期结束时仍未支付的利息，可以通过出售抵押品来支付，loan 仍保持未结；Home 会显示下一个付息节点，并把欠付的排在最前，即使它恰好落在到期日，因为它的宽限期可能早于 loan 的宽限期结束。协议可以关闭这项结算；此时 Home 会说明付息节点不会出售抵押品。

<a id="home-exposure"></a>

### Home：借出与借入

每笔 loan 的本金都按协议唯一的估值规则、以当前价格折算为计价
单位：债务向上取整，你出借的 loan 向下取整。无法估值的 loan
（NFT 或没有价格的资产）只计数，不作估算。只有在未估值的 loan
不可能改变结论时才指出哪一边更大；否则 Home 显示已估值的合计和
数量。

<a id="home-faucet"></a>

### Home：测试资产

在部署记录公布了测试资产的测试网上，Home 会列出它们：接入测试价格源和资金池的测试 ERC-20（流动），刻意两者都不接入的测试 ERC-20（非流动：以其计价的贷款没有价格，违约以实物结算），以及 ERC-4907 租赁 NFT。铸造调用的是模拟代币合约，从不调用 Diamond：代币为 1,000 个整数单位，NFT 则使用一个新的随机 token id 铸造一枚，并在打开钱包前确认该 id 尚未铸造。结果通过回读余额或 `ownerOf` 来测量，代币铸造成功后会提供 `wallet_watchAsset`。测试 NFT 只能由其所有者或获批准的操作者销毁。

<a id="home-fee-discount"></a>

### Home：手续费折扣

`setVPFIDiscountConsent` 会在本链的 Diamond 上为每个钱包设置一个标志。关闭时，持有等级折扣为 0。开启时，借款人的贷款发起费在接受时以出借资产减少（VPFI 定价路径从不进入借款人路径），出借人的收益手续费在每次结算时按当时生效的实际等级打折。交付方式取决于 `getVPFIDiscountConfig`：若 VPFI 汇率及其参考资产都已设置，打折后的手续费以 VPFI 从出借人的金库扣除，出借人保留全部利息；否则直接减少国库手续费本身，不移动 VPFI。若某次结算时无法执行该扣除（没有有效报价、金库中已记录的可用 VPFI 不足，或该 VPFI 作为抵押被锁定），该次结算的手续费不享受持有等级折扣。该调用为 `whenNotPaused`，因此全局暂停会在两个方向上都将其关闭。开启受服务条款约束，关闭则不受约束，且两者都不会向镜像链广播等级。借款人折扣仅在接受时出借资产具备流动性时适用（非流动贷款支付全额 LIF），且任何折扣都以手续费的 50% 为上限。自 #3562 起，出借人在一笔贷款上的持有等级折扣永远不会超过持有人接手出借人仓位时为其记录的折扣（`lenderEntryDiscount`，每当出借人代币有了持有人就会写入；普通转让保留已记录数值与接收方数值中较低的一个）。

<a id="home-rewards"></a>

### Home: 奖励

标题数字是 `RewardClaimFacet.simulateClaimInteractionRewards(user, 2)`，它以 Vault 交付目标执行领取并始终 revert：`InteractionRewardsSimulation(paid, fromDay, toDay)` 携带确切数字，其他任何 revert 都是领取本身的拒绝 (`NoInteractionRewardsToClaim`, `InteractionDayGlobalNotFinalized(day)`, `InteractionDayAwaitingDelivery(day)`, `InteractionEmissionsNotStarted`, `EnforcedPause`, `SanctionedAddress`)，按名称显示。只有在任何来源都无法运行预览时，Home 才读取下限 `previewInteractionRewards`，并暂不提供领取。确切数字为零时仍会提供领取：协议只在领取越过未支付任何金额的奖励日时才允许一次不支付任何金额的领取，Home 会说明这一点。Home 通过 `claimInteractionRewardsTo(venue)` 领取，每次调用最多支付 `MAX_INTERACTION_CLAIM_DAYS`（30）天；在已完成领取的区块或之后读取的预览若仍给出金额，Home 就提供剩余部分。仅从奖励条目支付的领取不标明日期范围（0 到 0），Home 会说明这一点而不显示日期。交付目标总是显式传入，从不使用 `Default`（0）：对 `LibAccountShape.isEoaStyle` 判定为个人自有账户的账户（无代码，或恰好是 EIP-7702 委托标识，用 `getCode` 读取）传 Vault（2），对合约账户传 Wallet（1），这正是协议自身的默认规则。高级模式可在审阅前更改，回执会写明并绑定它。Vault 记入金库，记入无法完成时（尚无金库）退回钱包；Wallet 直接转入钱包。无论选择哪一个，预览都用 Vault 运行，因为交付目标只改变款项到达的位置。开启保护模式时（`ProtectedAccountFacet.getProtectedAccount(user).enabled`），无论传入哪个交付目标，`RewardClaimFacet` 都送入金库，因此应用写明金库且不提供选择；无法读取模式时同样写明金库，复核会重新读取模式，若交付目标变了就重新显示审阅。结果从回执读取：`InteractionRewardsClaimed` 给出支付金额，同一交易中发往钱包和 `getUserVaultAddress(user)` 的 VPFI `Transfer` 日志给出款项到达何处；两者合计与支付金额不符时，目的地标为未知。累计领取额不显示：目前还没有对应的按用户索引路由。

等待中的日期为何等待，是在预览所用的区块上读取的。在主网络上，`RewardAggregatorFacet.isDayReadyToFinalize(day)` 给出最终确定尚不能运行的原因（没有已列出的报告、报告仍在宽限时间内、预期来源列表不可用），或说明现在可以运行。在镜像网络上，`RewardReporterFacet.getBroadcastV2Applied(day)` 说明主网络的数据是否已到达；对于交付等待，`RewardRemittanceLensFacet.getDayDeliveryState(day)` 和 `getDayDeliveryParts(day)`（启用日由 `getGovernorCommitState()` 给出：只有从该日起的日期才等待本网络的报告） 给出该日是否已在此定价、本网络的报告是否已发送，以及相对于声明总额已到达的部分；各部分声明总额不同的日期会被披露为可能不予支付而跳过。领取的资金类拒绝会附上协议的数字说明：`InteractionPoolExhausted`（新 VPFI 奖励池已付完且该领取没有回收部分，不会解除）、`InteractionPoolReservedShortfall` 和 `RecycleBucketReservedShortfall`（已为待处理结算预留），以及 `InteractionRewardBackingShort`（所需与可用）。`EnforcedPause` 会附上仍然可用的操作。在未设置奖励角色的网络上，`finalizeDay` 无法运行（它需要规范标志），因此卡片会说明在设置角色之前任何日期都无法最终确定，并且不提供任何步骤。已到达的新 VPFI 和回收 VPFI 会分别对照各自声明的总额显示，因为只有两者都完整时该日才会开放。

累计领取一行读取索引器的 `GET /rewards/claimed?chainId=&wallet=`，它从摄取的按用户、按领取日记账中，按区块的 UTC 日汇总钱包的 `InteractionRewardsClaimed` 金额（含暂扣余额的释放）及其 `RewardDeliveredToVault` 金额。在尚无追上的扫描记录某一时刻时（`pending: unrecorded`），或链的一次性账本重放仍在运行时（`pending: replaying`），它不返回总额；否则给出 `recordedBefore`，在此之前的每笔领取都已计入。回退到钱包的金库入账不会发出 `RewardDeliveredToVault`，因此不计入金库部分。

<a id="home-rewards-expiry"></a>

### Home: 奖励移除日期

`ConfigFacet.getRewardClaimHorizonDays()` 为 0 表示期限未启用，不显示日期。否则 Home 会逐页读取 `getUserSoonestRewardExpiry(user, offset, 200, 50)`，所有页都在同一区块，最多十页；当 `nextOffset >= total` 时遍历完成，提前停止的遍历会标明不完整，绝不显示为没有到期。最终通知在最早估计日期前 90 天内显示。估计值是该区块上条目的 `expiresAt`：领取无法执行的时间会推后实际移除，治理对期限的修改可能使其提前。Home 不显示该条目将移除的金额。

<a id="home-rewards-held"></a>

### Home: 暂扣的奖励

`getSanctionsHeldReward(user)` 是暂扣余额，`getRewardSanctionsStatus(user)` 是其判定（Deliver、Hold 或 Confirmed）。有余额且判定为 Deliver 时，Home 提供 `claimHeldInteractionRewards(2)`，它只支付恰好的暂扣余额而不结算任何新欠款，并发出 `InteractionRewardsClaimed(user, 0, 0, paid)`；钱包被禁止期间它会以 `SanctionedAddress` revert。签名前的复核会重新读取二者，并以发送者身份模拟该调用。标记确认期间赚得的天数将被永久没收。

<a id="borrow-start"></a>

### Borrow: 如何运作

Borrow 通过 `acceptOffer(offerId, terms, signature)` 直接接受以 ERC-20 抵押借入 ERC-20 的出借人报价（`offerType` 0）。一笔交易内：借款人没有金库时为其开立金库，将抵押品转入其中，把扣除发起费后的本金交付到钱包，并发出 `LoanInitiated`。借款人也可以发布请求（`offerType` 1）；NFT 一侧、交易对同意和高级选项将在后续更新中提供。

<a id="borrow-pair"></a>

### Borrow: 选择代币

每种代币的类别实时读取：先读 `getAssetPriceStatus(asset)`（Divergent 视为不受信任并关闭新贷款），再读 `checkLiquidityOnActiveNetwork(asset)`（0 为有流动性，1 为无流动性）。以 `OraclePriceDivergence` 或 `OracleCrossCheckDivergence` 回滚视为不受信任；其他任何失败都显示为无法读取并附上原因。推荐列表为部署记录中的包装原生代币和测试代币；粘贴的地址只检查格式。

信任等级从索引读取 `GET /assets/rankings?chainId=<token chain>`，索引提供 keeper 每日抓取的两份公开市值列表（各取前 500 名）：每个地址一条记录，包含每份列表的排名、名称和符号，以及每份列表的 `listFetchedAt` 和上次运行情况。应用以小写地址为键，取各列表中的最佳排名：排名 ≤ 20 且 `getAssetPriceStatus(asset)` 为已定价时为蓝筹，其后为 ≤ 100、200、300 和 500。如果另一份列表把同一符号排在另一个地址上，且没有任何列表同时排名这两个地址，该代币即为未验证；未排名代币的 `symbol()` 或 `name()` 与已排名的符号或名称相同时，为可能的仿冒；其余为未排名。部署记录中的测试代币标注为测试；没有存储列表的链在测试网上显示为测试网络，在主网上显示为无列表。在 `listFetchedAt` 之后失败的 `lastRun` 会被说明。等级仅用于显示，不改变任何链上处理。搜索按子串匹配已排名的符号和名称，最佳排名在前，然后按符号匹配推荐代币；以 `0x` 开头的文本则按地址解析。

<a id="borrow-offers"></a>

### Borrow: 选择报价

`getActiveOffersByAssetPairRanked(lending, collateral, 0, 20)` 返回该交易对的公开报价 id 和总数。对每个 id，页面读取 `getOffer`、`getOfferState`，有钱包时还读取 `previewAccept(offerId, wallet)`，其中 `errorCode` 即协议的拒绝原因。贷款价值比为按今日价格计算的 `calculateLTV`；无流动性或无价格的一侧会说明为何没有。直接接受按出借人的 `amountMax` 和 `interestRateBps` 绑定。借款请求、带 NFT 一侧的报价和自己的报价只计数，不列出。

应用按接受时绑定的利率（`interestRateBps`）对行分组，最低的在前；同一档内保持列表顺序。最高利率以及 Advanced 模式下的最高贷款价值比只筛选已读取的行；`calculateLTV` 不是数值的行会保留并计数。待命出借人一行读取 `getActiveLenderIntents(offset, 50)`，最多四页，保留该币对的意向，并对每个意向取 `availableCapital` 与 `maxExposure` 减 `livePrincipal` 中较小者，低于 `minFillAmount` 的意向被剔除。它显示数量、最大的单个数值和最低的 `minRateBps`，Advanced 模式下还显示最高的 `maxDurationDays` 和 `maxInitLtvBps`。撮合服务只在这些限制内用某个意向成交请求，因此成交并无保证。 这一行要求 `getPartialFillEnabled` 和 `isLenderIntentEnabled` 都为 true，并与列表每一页在同一区块读取；任一为 false 时，页面会说明不会针对它们成交任何请求；任一未能读取时，页面会说明这一点未知。重新读取失败时会保留上一次的结果，并说明它可能已经变化。 `owner` 为当前连接账户的 intent 会被剔除（与自己撮合会作为 self-trade 被拒绝）。每次 intent 成交还要求请求的 `useFullTermInterest`，并拒绝 `allowsPartialRepay`（`LenderIntentFullTermRequired`、`LenderIntentPartialRepayNotAllowed`）；该方式说明了这两点，请求表单会在不满足其一的选项下以说明代替“可能成交”。`keepersPaused()` 也在同一区块读取：只要它为 true，协议的撮合服务就不会成交任何请求，因此页面会以此替代“很可能成交”的说法，并补充说明出借人仍可用自己的 intent 成交，且任何成交方都可成交未设置 `requiresKeeperAuth` 的 intent；未能读取时，页面会说明这一点未知。intent 成交还要求请求的 `periodicInterestCadence` 为无，因为 intent 的切片不带付息计划，而撮合会拒绝生命周期条款不一致的配对（`LifecycleTermsMismatch`）；请求表单会以所选计划替代“很可能成交”的说法。设置了 `requiresKeeperAuth` 的 intent 会单独汇总和列出，且从不对其使用“很可能成交”的说法：只有出借人或其为 `KEEPER_ACTION_SIGNED_FILL` 授权的 solver 才能成交，而撮合服务是否持有该授权不会被读取，因此页面会说明这一点未知。该判断还会在同一区块读取 `paused()` 和 `aggregatorAdaptersPaused()`：全局暂停优先于其他所有条件，并显示为已停止；聚合器暂停期间，会在该区块用 `isAggregatorAdapter` 检查每个不同的所有者，并剔除其 intent，因为 `matchIntent` 会拒绝它们；若检查未能读取，判断即为未知。

<a id="borrow-review"></a>

### Borrow: 审核与签名

审核读取报价、其状态、`previewAccept`、`getOfferLinkedLoanId`、`getCurrentRiskTermsHash`、两种类别、`getEffectiveGraceSeconds(durationDays)`、`getLoanInitiationFee`、钱包的金库、余额和授权额度、`previewOfferAcceptBlock` 以及折扣同意，并在钱包打开前再读一次。钱包签署由已存储报价构建的 EIP-712 `Accept`（域 `Vaipakam Vault`，版本 1），附带新的 128 位 nonce 和 30 分钟期限；无流动性确认只指明审核中显示为无流动性的一侧。仅当授权额度不足时才批准与抵押品完全相同的额度，然后用签名模拟 `acceptOffer` 再发送。若在批准后中止，且额度未被其他操作改变，应用会把它恢复为原值。结果从该报价和钱包的 `LoanInitiated` 以及收据中的 `Transfer` 日志读取。授权额度会在第一次钱包请求之前重新读取，重置时恢复的就是这个值；已发送但回滚（revert）的接受交易，或被钱包取消或替换的接受交易，也会由交易跟踪器做同样的重置。审核页列出 `allowsPartialRepay`、`allowsPrepayListing`、带 `parallelSaleOrderHash` 的 `allowsParallelSale`、`refinanceTargetLoanId` 以及关联贷款，并将应还金额标注为无暂停情形，因为暂停期间利息照常累计，只是到期日后移。 每个授权步骤都以在其回执所在区块读回的授权额度来判断，从不依据回执状态。对于拒绝把一个非零授权额度改为另一个非零值的代币（通过 `approve` 的试运行判断），会先加一步归零，审核界面将其计为一次额外提示。条款接受情况会在钱包打开前再次读取。 两种出售途径都以 NFT 形式挂出抵押品，因此在代币抵押品上，已授予的挂单或出售许可会被说明为该贷款无法使用。审核会按预览金额加入本金和抵押品的 `getNumeraireValue`，作为不具约束力的行。

<a id="borrow-fee"></a>

### Borrow: 发起费

费用为 `previewAccept` 的 `lifEstimate`：本金乘以 `getLoanInitiationFee`（按 offer 期限的费率：第一期结束前按第一期费率逐日计算，之后每多一天再逐日加计年费率），以所借代币收取，从交付金额中扣除；同意开启且所借代币有流动性时按持有等级折扣降低，等级在接受时确定。本页从不选择 Full 费率。该费用不收取 VPFI，也不返还。 撮合者份额（费用的 `getLifMatcherFeeBps`）只支付给提交撮合的第三方；在直接接受中发送者是借款人，即贷款的一方，因此钱包收到扣除费用后的本金。

<a id="borrow-risks"></a>

### Borrow: 风险

超过宽限期的贷款（到期后 `getEffectiveGraceSeconds`，暂停时间会使其顺延；落在网络中断期间的宽限期结束会顺延到中断结束时）任何人都可以触发违约：有流动性的抵押品为出借人出售，无流动性的抵押品原样转移。健康因子低于 1 时，有流动性的抵押品也可能被清算。`useFullTermInterest` 在提前还款时收取全期利息；付息计划通过强制出售抵押品来结清未付期次。

<a id="borrow-request"></a>

### Borrow：发布你自己的请求

请求是从借款人钱包发送的 `createOffer`，`offerType` 为 1，两侧均为 ERC-20。它把 `collateralAmount` 转入借款人的金库（若没有金库则先创建），并发出 `OfferCreated(offerId, creator, 1)`。出借人用 `acceptOffer` 接受：扣除费用后的本金进入借款人钱包，费用中归发送者的份额归发送交易的出借人。`cancelOffer` 在创建后 `MIN_OFFER_CANCEL_DELAY`（5 分钟）起对创建者开放，请求过期后对任何人开放；抵押品始终退回创建者。在每个输入的金额下方，表单以 `getNumeraireSymbol` 的单位显示 `getNumeraireValue(asset, amount, roundUp)`（本金向上取整，抵押品向下取整），在输入暂停时读取；非流动资产显示为估值为零，有争议的价格显示为无值，读取失败显示为未读。

<a id="borrow-request-terms"></a>

### Borrow：请求的条款

Basic 发布单一数值的请求：`amount` = `amountMax`，`interestRateBps` = `interestRateBpsMax`，`collateralAmount` = `collateralAmountMax`，`fillMode` 1 (AON)，`periodicInterestCadence` 0，`allowsPrepayListing` 和 `allowsParallelSale` 为 false，`refinanceTargetLoanId` 0，`creatorRiskAndTermsConsent` 为 true。金额精确换算为基本单位，利率最多 10,000 bps。`durationDays` 以 `getProtocolConfigBundle` 中读取的配置上限为界。`expiresAt` 为 0（取消前一直有效），或在打开审核时依最新区块确定的时间，最多为 `MAX_OFFER_EXPIRY_HORIZON`（365 天）之后。`useFullTermInterest` 默认为 true，`allowsPartialRepay` 默认为 false。当两份报价的 `useFullTermInterest` 都为 false 时，`matchOffers` 接受不超过出借人 `durationDays` 的借款人 `durationDays`，贷款采用借款人的期限（#3615）；直接接受则采用报价自身的期限。在审核之前，若对方一侧的开放报价被直接接受时所绑定的条款都在草稿范围之内（相同的 `durationDays`、`useFullTermInterest`、`allowsPartialRepay` 和 `periodicInterestCadence`；金额、利率及按比例的抵押品不更差），会先作为可直接接受的报价显示（#3622）。

<a id="borrow-request-review"></a>

### Borrow：审核并发布请求

审核从钱包模拟 `createOffer`，并读取两侧的类别、`getEffectiveGraceSeconds(durationDays)`、`getLoanInitiationFee`、最长期限、钱包的金库、余额和授权额度，两侧均为流动资产时还读取 `calculateLTV`；每个区块以及钱包打开前都会重新读取。授权额度不足时，模拟只能走到划转抵押品这一步，因此代币的划转错误或没有协议错误名的回滚会显示为待完成的批准，而有名称的协议错误则视为拒绝。完成精确批准后，再次模拟 `createOffer` 并发送；批准后若中止，且没有其他改动，授权额度会恢复为原值。结果读取此钱包的 `OfferCreated` 以及抵押品转入金库的 `Transfer`。

<a id="borrow-nft-collateral"></a>

### Borrow：以 NFT 作为抵押品

抵押品的标准通过 `supportsInterface` 读取（ERC-721 `0x80ac58cd`，ERC-1155 `0xd9b67a26`）；回滚视为两者都不是，读取失败则不提供请求。ERC-721 请求发送 `collateralAssetType` 1、`collateralTokenId` 为输入的 ID、`collateralQuantity` 1，以及 `collateralAmount` = `collateralAmountMax` = 0；风险交易对以该代币 ID 为键。审核在同一区块读取 `ownerOf`、`getApproved` 和 `isApprovedForAll(wallet, Diamond)`；由其他钱包持有的代币或回滚的 `ownerOf` 会阻止请求。在没有任何授权时，试运行会停在代币的 `ERC721InsufficientApproval`，显示为待完成的授权。授权为 `approve(Diamond, id)`，只有当回执所在区块的 `getApproved` 读到 Diamond 时才算完成；之后若停止，只有在授权仍指向 Diamond 且钱包仍持有该代币时，才会恢复为之前的地址。对于 ERC-721，从不请求 `setApprovalForAll`。结果读取 `OfferCreated` 以及该代币自身从钱包到金库的 `Transfer`（四个 topic）。ERC-1155 请求发送 `collateralAssetType` 2、代币 ID、等于所输入数量的 `collateralQuantity`（1 到 2^128−1），两个金额均为 0。审核在同一区块读取 `balanceOf(wallet, id)` 和 `isApprovedForAll(wallet, Diamond)`；余额低于数量会阻止请求，没有授权时试运行会停在 `ERC1155MissingApprovalForAll`。唯一的授权是 `setApprovalForAll(Diamond, true)`，在其回执所在区块读回时才算完成，并在请求上链或停止后以 `setApprovalForAll(Diamond, false)` 收回（从不早于授予所在区块读取），除非钱包此前已授予。结果汇总该代币从钱包到金库的 `TransferSingle`/`TransferBatch`。要求 NFT 的出借人报价仍转至当前应用。

<a id="borrow-request-range"></a>

### Borrow: 带范围的请求

范围发送的 `amount`（最小）低于 `amountMax`（最大），`interestRateBps` = `interestRateBpsMax`（同一利率），`collateralAmount`（最小贷款的下限）不高于 `collateralAmountMax`（发布时转入金库）；下限留空则两者相同。范围仅对 ERC-20 抵押品提供。直接 `acceptOffer` 以 `collateralAmount` 为抵押、按 `interestRateBpsMax` 出借 `amount`，并把 `collateralAmountMax − collateralAmount` 退回钱包；`getPartialFillEnabled` 为 true 期间，`matchOffers` 在两端之间成交。`createOffer` 的模拟在最大端应用报价上限，并以 `MaxLendingAboveCeiling(provided, ceiling)` 拒绝，审核会显示其上限。直接端通过在 (`amount`, `collateralAmount`) 处对单值请求的第二次模拟来检查；在上限之前停止的回答标为未知。每一端的贷款价值比为 `calculateLTV(lending, amount, collateral, collateralAmount)`，`ZeroCollateral` 视为毫无价值的抵押品。显示的贷款起始健康因子在 `getDepthTieredLtvEnabled` 为 false 时为 `getMinHealthFactor`，为 true 时为 1.0。撮合锁定出借人按比例计算的要求额：抵押品为区间时提高到 `collateralAmount`，否则保持要求额；若请求存入的抵押品足够，还会再提高到贷款开始时检查的下限；因此最大撮合会同时按 `collateralAmountMax` 和 `collateralAmount` 显示（若无抵押品区间，则显示为可能锁定更少）。只有贷款开始时的检查约束它；读取该检查失败时会明确说明，绝不省略。在分层体制下，该检查还会应用该层级的贷款价值比上限。`getPartialFillEnabled` 为 true 期间，撮合未锁定的抵押品会留在金库中供后续撮合使用，只有在请求关闭（剩余容量低于 `amount`）或执行 `cancelOffer` 时才会退还。

<a id="borrow-request-fill"></a>

### Borrow: 请求的成交方式

`fillMode` 为 0（Partial）、1（AON）或 2（IOC），发布后不可更改。AON 要求 `amount` = `amountMax`（`AonRequiresSingleValueAmount`），IOC 要求 `expiresAt` ≠ 0（`IocRequiresExpiry`）；表单不会提供被拒绝的组合。单一金额的发布发送 AON（#3520）：`LibOfferMatch` 让每次撮合介于 `amount` 与 `amountMax` 剩余部分之间，因此单一金额只会整笔成交，Partial 和 IOC 仅在设置区间时提供。金额、利率和抵押品可在请求开放期间通过 `setOfferAmount`、`setOfferRate`、`setOfferCollateral` 和 `modifyOffer` 更改，但不能低于 `amountFilled` 或 `collateralAmountFilled`；本应用尚未调用它们。

<a id="borrow-request-cadence"></a>

### Borrow: 请求的利息计划

`periodicInterestCadence` 取值 0（None）到 4（Annual），周期分别为 30、90、180 和 365 天。表单提供 `previewCadenceAdmission(lendingAsset, amount, assetType, collateralAsset, collateralAssetType, durationDays)` 允许的计划；它执行 `createOffer` 强制的规则，并按 `amount`（区间的最小端）估值。每个拒绝都根据其回滚数据说明：`PeriodicInterestDisabled`、`CadenceNotAllowedForIlliquid` 或 `CadenceNotAllowed(cadence, durationDays, principalNumeraire, threshold)`。一个周期的利息为 `principal × rate × intervalDays / (10000 × 365)`。宽限期 `getEffectiveGraceSeconds(intervalDays − 1)` 过后，任何人都可以通过 `settlePeriodicInterest` 结算逾期周期；它会出售抵押品，贷款继续有效。keeper 流程 `periodicSettle` 的启用状态按能力服务的报告显示，默认为未知。计划在发布后不能更改。

<a id="borrow-request-tariff"></a>

### Borrow: 请求的全额费用档

选择加入使用 `setOfferCreatorFullTariff(offerId, true, maxCStar, allowDowngrade)`，由创建者在 `createOffer` 之后发送；一旦有出借人接受请求，就会以 `OfferAlreadyAccepted` 拒绝；`maxCStar` 必须大于零（`FullTariffMaxCStarRequired`）。表单从 `getFeeEntitlementConfig()` 显示开关，从 `quoteCStar(lendingAsset, principal, durationDays)` 显示费用档，范围请求则在 `amount` 和 `amountMax` 处读取；上限默认取 `amountMax` 处的报价。每次接受时，收费按该笔贷款本金计算 `C*`，仅当开关开启、本金有价格且具流动性、`C* ≤ maxCStar`，并且金库的可用 VPFI 足以支付（金库余额以 `getTrackedVPFIBalance` 为上限，减去有效留置，经由 `getFreeBalance`）时才收取；否则以 `FeeEntitlementDisabled`、`FeeEntitlementFullOptInFailed` 或 `FeeEntitlementTariffAboveAuth` 回滚，除非 `allowDowngrade` 允许贷款不带费用档开立。借款人的贷款费用折扣提高 `FULL_MODE_FEE_DISCOUNT_BONUS_BPS`（1000），上限为 `MAX_FEE_DISCOUNT_BPS`（5000）。审阅会阻止导致每笔贷款都被拒绝的选择，选择加入通过重新读取 `getOffer` 来测量（`creatorFull`、`creatorMaxCStar`、`creatorAllowFullDowngrade`）。

<a id="lend-start"></a>

### Lend: 如何运作

Lend 通过出借人发送的 `acceptOffer(offerId, terms, signature)`，直接接受以 ERC-20 抵押的 ERC-20 借款请求（`offerType` 1）。在一笔交易中，本金在对 Diamond 的授权下从出借人的钱包转入出借人的金库；借款人收到扣除发起费后的金额；已在借款人金库中的抵押品成为贷款的抵押品；并发出 `LoanInitiated`，出借人和借款人各得一枚仓位 NFT。出借报价（`offerType` 0）在同一页面发布；NFT 一方将在后续更新中推出。

<a id="lend-offers"></a>

### Lend: 选择请求

`getActiveOffersByAssetPairRanked(lending, collateral, 0, 20)` 给出该交易对公开报价的 id。对每一个，页面读取 `getOffer`、`getOfferState`、`getOfferLinkedLoanId`，以及在连接钱包时读取 `previewAccept(offerId, wallet)`，其 `errorCode` 即协议的拒绝原因。直接接受按 `interestRateBpsMax` 锁定请求的 `amount`（其最小值），贷款价值比为该金额按今日价格计算的 `calculateLTV`。出借人报价、NFT 一方、读者自己的请求以及出借人仓位出售载体（`getOfferLinkedLoanId` 非零的借款方报价）只计数，不列出。排序：可出资的在前，然后按利率降序，再按金额降序。

<a id="lend-review"></a>

### Lend: 审核与签名

审核读取与 Borrow 相同的内容（报价、其状态、`previewAccept`、`getOfferLinkedLoanId`、`getCurrentRiskTermsHash`、两种类别、`getEffectiveGraceSeconds(durationDays)`、`getLoanInitiationFee`、钱包的金库、`previewOfferAcceptBlock` 和费用折扣同意），外加 `getTreasuryFeeBps`，并在出借资产（出借人支付的一方）上测量余额和授权额度。该资产不足会阻止签名，出借人仓位出售载体同样如此。钱包签署 EIP-712 `Accept`（域 `Vaipakam Vault`，版本 1），仅在授权额度不足时精确批准本金（对拒绝在非零值之间变更的代币，先加一步归零），然后模拟并发送 `acceptOffer`；中止的流程留下的授权会像 Borrow 那样被重置。结果读取此报价的 `LoanInitiated` 和本金从钱包转出的 `Transfer`。

<a id="lend-fee"></a>

### Lend: 费用与协议份额

费用即 `previewAccept` 的 `lifEstimate`，由借款人承担：以出借资产计的本金的 `getLoanInitiationFee`（按 offer 期限的费率），从交付给借款人的金额中扣除，在接受时因借款人的持有等级折扣而降低，并在设置了 `creatorFull` 且收费成功时因全额费用档奖励而降低。撮合者份额，即费用的 `getLifMatcherFeeBps`，只支付给提交撮合的第三方；此处发送者是出借人，即贷款的一方，因此费用不会有任何部分返还。协议在利息中的份额为 `getTreasuryFeeBps`，在每笔贷款开立时固定（`treasuryFeeBpsAtInit`）；同意开启时，出借人的持有等级折扣会在利息结算时降低它。审核显示今日费率，并以该费率下的份额作为上限。

<a id="lend-risks"></a>

### Lend: 风险

超过宽限期结束（到期日后 `getEffectiveGraceSeconds`，暂停时间会使其推后；落在网络中断期间的宽限期结束会顺延到中断结束时）的贷款，任何人都可以将其违约：具流动性的抵押品为出借人出售，缺乏流动性的抵押品按原样转移。两方都具流动性时，健康因子低于 1 即可清算贷款，出售所得先支付出借人。任何一方缺乏流动性都会排除基于价格的清算，违约时出借人获得全部抵押品。`useFullTermInterest` 为提前还款设定利息下限；没有它则按比例计息。定期计息计划会通过强制出售抵押品向出借人结清错过的期次。出借人的仓位 NFT 承载债权：转让它就转让了贷款。

<a id="lend-offer"></a>

### Lend：发布您自己的报价

出借报价是出借人钱包发送的 `createOffer`，`offerType` 为 0，两侧均为 ERC-20。它把出借资产的 `amountMax` 转入出借人的金库（若无金库则先创建），并发出 `OfferCreated(offerId, creator, 0)`。借款人以 `acceptOffer` 接受：其抵押品转入其金库，扣除费用后的本金进入其钱包，费用中发送者的份额作为发送者支付给借款人。当 `getPartialFillEnabled` 为 true 时，`matchOffers` 也可以把它与借款人的请求配对；此时单一数值的出借报价按其利率出借全部金额，抵押品至少为其 `collateralAmount`。创建后 `MIN_OFFER_CANCEL_DELAY`（5 分钟）起创建者可调用 `cancelOffer`，报价过期后任何人都可调用；金额始终退回创建者。

<a id="lend-offer-terms"></a>

### Lend：报价的条款

未设部分时，出借报价为单一数值：`amount` = `amountMax`，`interestRateBps` = `interestRateBpsMax`，`collateralAmount` = `collateralAmountMax`（借款人必须锁定的唯一抵押品数量），`fillMode` 1 (AON)（除非 Advanced 设置了其他方式，见下一节），`periodicInterestCadence` 0（除非 Advanced 设置了付息计划），`allowsPrepayListing` 和 `allowsParallelSale` 为 false，`refinanceTargetLoanId` 0，`creatorRiskAndTermsConsent` 为 true，且不设 Full 方案（除非 Advanced 选择了它）。金额被精确解析为基础单位，利率最多 10,000 bps。`durationDays` 受从 `getProtocolConfigBundle` 读取的配置最大值限制。`expiresAt` 为 0（取消前一直开放），或在审核打开时从最新区块确定的时间，最多提前 `MAX_OFFER_EXPIRY_HORIZON`（365 天）。`useFullTermInterest` 默认为 true，`allowsPartialRepay` 默认为 false。当两份报价的 `useFullTermInterest` 都为 false 时，`matchOffers` 接受不超过出借人 `durationDays` 的借款人 `durationDays`，贷款采用借款人的期限（#3615）；直接接受则采用报价自身的期限。在审核之前，若对方一侧的开放报价被直接接受时所绑定的条款都在草稿范围之内（相同的 `durationDays`、`useFullTermInterest`、`allowsPartialRepay` 和 `periodicInterestCadence`；金额、利率及按比例的抵押品不更差），会先作为可直接接受的报价显示（#3622）。

<a id="rate-check"></a>

### 将你的利率与近期贷款比较

两个发布表单都会针对相同的出借资产、抵押资产和期限读取索引的 `/loans/recent`（排除出借人出售用的报价），并只保留过去 30 天内开始、且带有索引账本可证实的约定利率的贷款（条款未确认的贷款不计入）。比较基准是这些利率的中位数，笔数为偶数时取中间两个中较低的一个，因此不会在两个约定利率之间凭空生成利率。偏离超过 5 个百分点（500 bps）的利率会给出注明方向的提醒：远低于基准的出借人或远高于基准的借款人，发布的是利率变动时最先被接走的报价；反方向时，报价可能无人接受。在该范围内则显示一条注明中位数和笔数的说明。一次读取覆盖最新的 100 笔贷款；达到上限时，说明会指出只读取了最新的部分。未限定在所请求币对和期限的索引应答会被拒绝而不作比较，NFT 抵押品不作比较，读取失败时也会说明。它从不阻止审核。 索引尚未确认条款的该币对贷款不属于任何期限；索引会统计其数量（`unplaced`），表单在比较旁注明该数量，因此“没有已确认的贷款”绝不会掩盖期限未知的贷款。

<a id="public-queue"></a>

### 有公开队列的网络

在以太坊、BNB Chain 和 Polygon（以及 BNB Testnet 和 Polygon Amoy）上，你发送的交易在被打包前会在公开队列中等待，任何观察该队列的人（包括机器人）都能看到它并抢先行动：在你的取消到达前接走报价，或在你的还款到达前对贷款采取行动。因此在这些网络上，发布、接受或取消报价，还款以及追加抵押品的审核会在钱包打开前说明这一点。有些钱包可以改为私下发送交易；请查看钱包的网络或安全设置。应用无法替你选择这条路径，按常规方式发送只会改变交易到达前谁能看到它。Base、Arbitrum 和 Optimism 没有公开队列，因此不会显示任何内容。 这些网络是应用中的一条规则（以太坊 1、BNB Chain 56、BNB Testnet 97、Polygon 137、Polygon Amoy 80002），若应用支持的某个网络未被判定，测试就会失败。提示显示在审核中、最后一次复核和钱包之前，且仅针对以下操作：发布、接受或取消报价，全额和部分还款，以及追加抵押品。帮助不点名任何私下发送服务，因为协议无法核实钱包走了哪条路径，而两条路径上交易的效果相同。

<a id="lend-offer-parts"></a>

### Lend：分部分出借的报价

分部分时发送的 `amount`（一次撮合可出借的最小部分）小于 `amountMax`（全部金额，由 `createOffer` 拉入金库）；`collateralAmount` = `collateralAmountMax` 仍是唯一要求，按 `amountMax` 计（否则为 `LenderCollateralRangeNotAllowed`），且 `interestRateBps` = `interestRateBpsMax`。直接对出借报价调用 `acceptOffer` 时，以 `collateralAmount` 出借 `amountMax`，且仅在 `amountFilled` 为 0 时可行（撮合后为 `OfferPartiallyFilled`）。当 `getPartialFillEnabled` 为 true 时，`matchOffers` 出借双方报价都接受的最大金额（两个剩余金额中较小者，以借款人抵押品可覆盖的金额及该抵押品在贷款开始时检查下最多可支撑的金额为上限；至少为 `amount`），利率取利率重叠区间的中点，抵押品至少为 `collateralAmount × matchAmount ÷ amountMax`（向下取整；借款人的抵押品区间或贷款开始时检查的下限可能提高它）。当 `amountMax − amountFilled` 低于 `amount` 时，剩余部分被提取到出借人的钱包，报价关闭（`OfferClosed`，原因为 `Dust` 或 `FullyFilled`）。对部分成交的报价调用 `cancelOffer` 不受冷却期限制，并退回 `amountMax − amountFilled`。`fillMode` 与请求相同，为 0、1 或 2：AON 要求 `amount` = `amountMax`，IOC 要求设置到期时间，发布后不可更改。两边都为流动资产时，若 `collateralAmount` 低于 `amountMax` 对应的下限，`createOffer` 以 `MinCollateralBelowFloor(provided, floor)` 拒绝，审核会显示该下限。审核只显示一个贷款价值比，即 (`amountMax`, `collateralAmount`) 处的 `calculateLTV`：任一部分的比率相同，仅有取整差异。

<a id="lend-offer-schedule"></a>

### Lend：报价的利息支付计划

出借报价的 `periodicInterestCadence` 遵循请求的规则（见上文），`previewCadenceAdmission` 按报价的 `amount` 估值：即最小部分，未设部分时为全部金额。`createOffer` 在此通过 `requireCadenceAdmitted` 准入，每笔贷款开立时还会再次检查其自身本金（`requireOriginationCadenceAdmitted`）。审核按 `amountMax`（直接承接）列出一期利息，分部分时还按 `amount` 列出。错过的一期在宽限期后可由任何人通过 `settlePeriodicInterest` 结算：出售抵押品向出借人支付该期利息，贷款保持开放。

<a id="lend-offer-tariff"></a>

### Lend：报价的全额费用档

出借人的选择同样是 `setOfferCreatorFullTariff(offerId, true, maxCStar, allowDowngrade)`，在 `createOffer` 之后发送。一旦报价被全部承接或关闭，它会以 `OfferAlreadyAccepted` 被拒绝；部分撮合的报价仍可设置，适用于其之后的贷款。报价按 `quoteCStar` 在 `amount` 和 `amountMax` 计价，上限默认取 `amountMax` 处的报价。每笔贷款单独按其本金计价并对照 `maxCStar` 检查，条件与请求相同（`FeeEntitlementDisabled`、`FeeEntitlementFullOptInFailed`、`FeeEntitlementTariffAboveAuth`，或在允许时降级）；出借人的检查使用金库当前的可用 VPFI。收取费用档后，贷款的 `lenderMode` 被标记为 Full，此后每次出借人利息费结算都会把 `FULL_MODE_FEE_DISCOUNT_BONUS_BPS`（1000）加到仓位持有人对协议份额的折扣上，上限为 `MAX_FEE_DISCOUNT_BPS`（5000），无论是否开启持有折扣同意。原地延期（`repriceFeeEntitlementOnExtension`）会在新期限内把标记设为 None。

<a id="lend-offer-review"></a>

### Lend：审核并发布报价

审核从钱包模拟 `createOffer`，并读取两种资产的类别、`getEffectiveGraceSeconds(durationDays)`、`getLoanInitiationFee`、`getTreasuryFeeBps`、最长期限、钱包的金库、钱包在出借资产（出借人锁定的一侧）上的余额和授权，以及两侧均为流动资产时的 `calculateLTV`；每个区块以及钱包打开前都会重新读取。授权不足时，模拟只能到达金额的转入，因此代币的转入错误、`VaultDepositFailed`（协议对无数据回退的转入的包装，WETH 在授权不足时就是这样）或没有协议错误名的回退，都显示为需要清除的批准，与请求的审核规则相同；其他任何具名协议错误都是拒绝。精确批准后再次模拟 `createOffer` 并发送；批准后中止时，若授权未被其他操作改变，则把授权恢复为之前的值。结果读取该钱包 `offerType` 为 0 的 `OfferCreated`，以及金额转入金库的 `Transfer`。

<a id="lend-offer-fee"></a>

### Lend：您报价的费用

`createOffer` 不向出借人收取任何费用。显示的费用由借款人承担：出借资产金额的 `getLoanInitiationFee`（按 offer 期限的费率），按 `acceptOffer` 执行时生效的费率计算，届时由借款人的持有等级折扣降低，并从其到账金额中扣除；显示的数字按今天的费率计算。协议在利息中的份额为 `getTreasuryFeeBps`，在每笔贷款开立时固定（`treasuryFeeBpsAtInit`）；在同意开启时，出借人的持有等级折扣会在结算利息时降低该份额。审核显示今天的费率，以及按该费率计算的份额作为上限；`getTreasuryFeeBps` 读取失败时会说明，且不显示份额或返还金额。

<a id="positions"></a>

### Positions：列表如何读取

Positions 通过一个共享读取器读取与 Home 相同的持仓清单：`getUserPositionLoansPaginated` 遍历钱包持有的仓位 NFT，`getLoansBatch` 批量加载，每一方由所持代币（`lenderTokenId` 或 `borrowerTokenId`）决定，绝不依据发起时记录的当事人。状态为 Active 或 FallbackPending 的贷款为进行中，其期限、健康因子与分组如 Home 中所述。其他所有状态均为已结束，按贷款 id 从新到旧排列，以 `LoanStatus` 命名：Repaid、Defaulted、Settled 或 InternalMatched（因撮合而关闭）；应用不认识的状态编号按编号显示。待领款项遵循 Home 中所述的 claimables 规则：钱包从他人处收到的已结束贷款仓位只计数，不做猜测。

方向选择按所持一方筛选待领款项、进行中和已结束的行。只有当仓位遍历和待领款项遍历都已完成且最新读取成功时，才会显示“没有”；在上限处停止的遍历会标明不完整。每一行打开 `/positions/<id>`，由资格判定决定每项操作；列表不发送任何交易。

按方向筛选后若有两行或更多进行中的贷款，页面最前面会先显示一张汇总卡片。它按每一方、按每个 ERC-20 `principalAsset` 分别汇总 `principal`，从不跨代币相加（价值比较留给敞口那一行），并把本金为 NFT 的行计为租赁。下一个日期取各行所用阶段中最早且尚未到来的那个：进行中或即将到期的到期日（还款），或即将到来的周期检查点（利息）；日期相同时取贷款 id 较小者。宽限期已结束的贷款（在到期日或某个检查点上）、处于宽限期的贷款以及 FallbackPending 贷款按 id 列出，每笔只在其最严重的阶段下出现一次；期限未能读取的贷款会被计数。利息不包含在内。卡片只使用列表自身的读取结果，并会说明遍历不完整。NFT 本金行的到期是租赁结束（`rental-close`），而不是还款：租赁以预付租金结束，因此摘要与各行的称呼一致。

<a id="position"></a>

### Position：贷款如何读取

页面读取 `getLoanDetails(loanId)` 以及出借人和借款人仓位 NFT 的持有人（在部署记录的 PositionNFT 合约上调用 `ownerOf`）；角色即钱包现在持有的代币。对进行中的贷款（Active 或 FallbackPending），读取 `getLoanDeadlines`（暂停补偿前当前期限的到期，展期或借款人转接会改写它、暂停补偿、到期、宽限结束），有付息周期时读取 `previewPeriodicSettle` 和 `getPeriodicInterestEnabled`，以及 `isLoanDefaultable` (+ `paused`, `sequencerHealthy`, `defaultKycAdmission`)、`calculateHealthFactor` 和 `calculateLTV`；对每笔贷款读取 `getLoanCollateralLien` 和 `isSaleVehicleLoan`。每次读取相互独立：失败的读取显示为未知，绝不显示为零，也不会用 `startTime` 和 `durationDays` 推算日期。

对有价格的贷款，它还读取 `getInternalMatchConfigBundle`。内部撮合开启时，贷款价值比处于其阈值到阈值加 `externalLiquidationPriorityWindowBps` 之间的贷款会保留给内部撮合，所有外部清算途径都会拒绝（`InternalMatchOnlyBand`），页面会说明这个区间。`loanInitiationFeeBpsAtInit` 为 0（费率被记录之前开立的贷款）显示为未记录，`treasuryFeeBpsAtInit` 为 0 显示为结算采用的 1% 旧费率。实物交付警告仅适用于 ERC-20 贷款：NFT 租赁没有抵押品，违约时租用方的使用权终止，预付租金扣除金库份额后付给出借人，缓冲金转入金库，页面会改为说明这一点。

费率均为贷款快照：`treasuryFeeBpsAtInit`、`loanInitiationFeeBpsAtInit`（出售载体贷款为无）和 `liquidationLtvBpsAtInit`。任一方为 Illiquid（`principalLiquidity` 或 `collateralLiquidity`）的贷款没有基于价格的读数：协议会拒绝该贷款的 `calculateHealthFactor` 和 `calculateLTV`，页面会说明这一点而不是显示未知。`principal` 是尚欠的本金（部分还款会减少它），`interestRateBps` 和 `collateralAmount` 也可能变化，因此条款按当前状态显示；记录中没有本金的已结束贷款会说明是否由内部撮合覆盖，否则只说明没有记录；NFT 租赁会显示每日租金（`principal`，以 `prepayAsset` 计）以及提前归还是否仍按每个剩余天数收费（`useFullTermInterest`）。`getPeriodicInterestEnabled` 为 false 时，页面会说明在检查点不会出售抵押品。进行中贷款的 `collateralLiquidity` 为 Illiquid 时，会加上实物交割警告：违约时抵押品不经出售直接转给出借人。它的第一笔交易是全额还款，见下文。

对于进行中 ERC-20 贷款出借人一方的持有人，页面读取 `lenderHoldDiscountView(loanId, wallet)`：已记录的条目（持有人、等级、折扣、时间）、钱包当前的等级和折扣，以及 `holdBps`：条目指向该钱包时取两者中较低者，否则为 0。没有该 view 的 Diamond 会以 `FunctionDoesNotExist` revert，页面将其显示为尚未报告，绝不显示为零。在同一区块，它还读取 `getVPFIDiscountConsent`（只有开启时持有部分才计入）、`getVPFIDiscountConfig`（折扣如何给予）和 `getFeeEntitlement(loanId).lenderMode`（Full 在 50% 上限内增加 10 个点）。

<a id="repay"></a>

### 全额还款：金额如何确定

该操作遵循一条规则：对 Active 或 FallbackPending 的 ERC-20 贷款，`repayLoan` 提供给既不是 `loan.lender` 也不是 `ownerOf(lenderTokenId)` 的任何钱包（`LenderCannotRepayOwnLoan`）；Active 贷款过了实际宽限期结束时间后暂停（`RepaymentPastGracePeriod`），借款人仓位的开放路径为 `SwapToRepayIntent` 期间也暂停（Diamond 上的 `positionRoute(borrowerTokenId)`）。出借人的出售挂单、再融资请求和全局暂停都不会暂停它。租赁暂不在此提供。

确认页在最新区块读取 `calculateRepaymentAmount(loanId)`，再把区块时间覆盖为 `min(now + 30 分钟, 宽限期结束)` 读取一次；同一请求还会读取其实际运行的区块时间，忽略覆盖的连接会被跳过。批准额恰好是第二个数字，打开钱包前会模拟调用；收据之后，从其 `LoanRepaid` 日志读取还款使贷款所处的状态（而非该区块的状态，同一区块中随后的领取可能已将其结清），根据 `Transfer` 日志计量付款，当 allowance 显示为批准额减去付款时，将其恢复为之前的值。高于该数字的 allowance（包括无限额度）同样会降到这个数字，因为 `repayLoan(loanId)` 不设上限也不设期限；之后的恢复会还原原来的较大值。

在宽限期内（`getLoanDeadlines` 给出的 `maturity ≤ now ≤ graceEnd`），全额与部分还款的审核会按链上时钟倒计时到 `graceEnd`，链上时间以审核读取的区块时间戳加上此后经过的秒数估算。一旦 `block.timestamp > graceEnd`，`repayLoan` 与 `repayPartial` 会以 `RepaymentPastGracePeriod` 回滚，此后任何人都可调用 `triggerDefault`，因此迟到的还款会与违约竞速。剩余一小时或更少时，倒计时提示立即发送。它只作说明：发送前重新读取的判定才是门槛，暂停会把 `graceEnd` 推后。通过塞满区块把还款拖过宽限期，已在威胁模型中记录为可接受的低风险。

<a id="interest-schedule"></a>

### 利息计划：如何读取

对于有付息周期的 Active ERC-20 贷款，卡片读取 `previewPeriodicSettle(loanId)`（周期、`periodEndAt`、`graceEndsAt`、`expected`、`paidByBorrower`、`shortfall`、`canSettleNow`）、`getPeriodicInterestEnabled()` 和 `paused()`，并显示读取时的区块时间。`expected` 是按当前 `principal` 和 `interestRateBps` 计算的一个完整周期；`periodEndAt` 包含贷款的暂停补偿。

预览的 `canSettleNow` 不考虑开关和暂停，因此卡片按 `settlePeriodicInterest` 自身的顺序把它们组合起来：关闭（`PeriodicInterestDisabled`）、暂停（`whenNotPaused`），然后是周期时间（`graceEndsAt` 之前为 `PeriodicSettleNotDue`）。只有在开关打开且协议未暂停时才会提示出售；无法读取的开关或暂停状态显示为未知。不足额为零时，结算只推进检查点。守护程序的 `PERIODIC_SETTLE` 是否启用不会报告给应用，因此卡片说明结算对任何人开放，而守护程序的状态未知。

<a id="partial-repay"></a>

### 偿还部分贷款：金额如何计算

`repayPartial(loanId, amount)` 收取本金 `amount` 加上自 `interestAccrualStart` 以来累计的利息（扣除任何定期抵扣）。它先把利息支付给出售前仍欠其利息的此前持有人（`paySellersFirst`），再支付给当前出借人头寸的持有人，并分出国库的份额（若持有人须被协议冻结，其份额改为锁定存入出借人金库，`freezeOrPayActiveLenderFromPayer`），降低 `principal`，重新开始计息时钟，并计入当前期间；到期日永不移动。在宽限期结束后、低于 `principal × minPartialBps / 10000`（`getAssetRiskParams`）、等于或高于全部本金（`PartialWouldRetireFullPrincipal`）、存在有效的意图承诺或再融资请求时，以及流动性贷款的健康因子会变差时，它会拒绝。

没有任何视图能在调用前返回部分还款的利息（#3299），因此审核界面使用现在及稍后时刻读取的 `calculateRepaymentAmount` 减去 `principal`。对按比例计息、未过到期日的贷款，这是精确的；使用 `useFullTermInterest` 时它包含剩余期限的最低利息，过了到期日还包含滞纳金，因此显示为"最多"。授权金额恰好是偿还部分加上这个上限。完成卡片会测量该付款自身 `PartialRepaid` 日志中的 `newPrincipal`（而非该区块的 `principal`，同一区块中随后的交易可能改变它）、钱包的流出，以及之后的 `previewPeriodicSettle`。仅当钱包余额不足以支付该部分本金，或该部分本金加确切利息时，审核才会拦下；若只是上限数字超过余额，则由发送付款前一刻的模拟执行来决定。

<a id="add-collateral"></a>

### 追加抵押品：检查哪些内容

`addCollateral(loanId, amount)` 从调用者处把贷款自身抵押代币恰好 `amount` 拉入借款人的金库，提高 `collateralAmount` 和抵押留置，并发出带有新健康因子和 LTV 的 `CollateralAdded`。它会拒绝进行中的 swap-to-repay 承诺、不是 `ownerOf(borrowerTokenId)` 的调用者、既非 Active 也非 FallbackPending 的贷款、租赁，以及抵押品为 NFT 的贷款。它不需要价格：如果追加后无法读取健康因子或 LTV，`CollateralAdded` 会把两者都记为 0，表示未知。它不带 `whenNotPaused`，也不检查 `isAssetPaused`。存入的是所记录的 `loan.borrower` 的金库：Active 贷款会先把已转让的头寸合并到持有人（`consolidateToHolder`），因此是持有人的金库；FallbackPending 贷款在被治愈前不会合并，因此审核会写明所记录的金库。追加的代币计入 `collateralAmount`，清算和违约会消耗它，审核会说明这一点。

应用按当前状态读取这些输入，试运行是协议的最终判断。没有视图会返回追加后的健康因子，因此审核界面显示当前的 `calculateHealthFactor` 和 `calculateLTV`，完成卡片从交易的 `CollateralAdded` 日志读取新数字。对于 FallbackPending 贷款，当新的健康因子达到贷款的最低值且 LTV 在其开仓上限之内时，追加会使其恢复；完成卡片会检查 `LoanCuredFromFallback`。等于或高于该数量的现有授权保持不变，因为拉取的恰好就是这个数量；较小的授权会提高到恰好这个数量，若追加未成功则恢复原值。

<a id="take-back-collateral"></a>

### 取回抵押品：检查哪些内容

`partialWithdrawCollateral(loanId, amount)` 将 `amount` 的抵押品从借款人的金库发送到调用者的钱包，降低 `collateralAmount` 和抵押留置，并发出带有新健康因子和 LTV 的 `PartialCollateralWithdrawn`。它带有 `whenNotPaused`，并按顺序拒绝：受制裁的调用者、有效的换币还款承诺、有效的再融资请求（`RefinanceRequestOpen`）、关联的出售挂单（`SaleListingActive`）、不是 `ownerOf(borrowerTokenId)` 的调用者、不处于 Active 的贷款、超过抵押品的金额、`checkLiquidity` 未报告为 Liquid 的抵押品，以及低于最低健康因子或高于开立时 LTV 上限的结果。

表单用 `calculateMaxWithdrawable` 检查金额；对不处于 Active 的贷款或非流动抵押品，它为零，并随利息累积而下降。没有视图公开关联的出售挂单，因此审核会试运行取回并指出该拒绝；发送时会再次试运行。完成卡片从交易的 `PartialCollateralWithdrawn` 日志读取剩余抵押品和新数值，并从代币转入钱包的 `Transfer` 读取到账金额。对于开启保护账户模式的调用者，金库的付款闸门不会直接支付，而是按账户的延迟期将提取放入队列（`PayoutQueued`），因此审核会读取 `getProtectedAccount`，完成卡片会读取该日志。

<a id="collect-a-payout"></a>

### 领取款项：检查什么

`claimAsLender(loanId)` 和 `claimAsBorrower(loanId)` 带有 `whenNotPaused`，从该方登记的当事人（`loan.lender` / `loan.borrower`）的金库付款给调用者，调用者必须是该方头寸代币的 `ownerOf`。出借人可在 Repaid、Defaulted、FallbackPending 或 InternalMatched 的贷款上领取；借款人只能在 Repaid、Defaulted 或 InternalMatched 上领取。出借人的领取在持有人检查之前拒绝已领取的记录（`AlreadyClaimed`），在之后拒绝没有任何待付项的一方（`NothingToClaim`）；强制平仓记为零的记录仍会执行并关闭头寸。借款人的领取只在抵押品记录和盈余记录都为空或已领取时才拒绝，并按各自的标志分别支付，同时支付仍以另一种代币处于贷款留置之下的抵押品。

审核页读取 `getClaimable`（出借人记录已扣除前任卖家的部分，旁边附有 `getSellersShareOfLenderClaim`）、`getBorrowerSurplusClaim` 和 `getLoanCollateralLien`，并模拟运行领取，这也会执行制裁检查。列表以头寸代币为准：`getUserDashboardClaimables` 列出登记当事人的领取，因此列出的记录只在钱包持有该方时保留；从他人处得到的、已结束贷款上的持有头寸，则直接读取其领取。完成卡片读取 `LenderFundsClaimed` / `BorrowerFundsClaimed`、`BorrowerSurplusClaimed` 和 `LoanSettled`，以及转入钱包的代币；对处于保护账户模式的调用者，读取 `PayoutQueued`（账户自己的金库）、`PayoutHeldInVault`（账户已锁定或队列已满）或 `PaymentCreditedToVault`（其他当事人的金库）。在 FallbackPending 贷款上，出借人的领取可能在领取时执行内部撮合并改写记录，因此完成卡片会将转账与协议自己的记录进行比较。

“Claim and withdraw”是两笔交易。领取会记入持有人自己的金库:每次移动都记录为 `VaultOutflow`,类别为 PositionHolder,`to` 是持有人的金库,`ref` 是贷款编号,`delivered` 是到账的金额。领取上链后,应用按资产(NFT 按代币编号)汇总所领取贷款的 `delivered`,并按该数额逐个资产打开 `withdrawFromVault`,使用金库提取本身的读取和试运行:`withdrawableNow` 仍然限制它,保护模式仍然让它排队。全部领取只对其中的贷款调用做同样的事。“Ready to claim”汇总领取判定当前为开放的每一方的款项;仍在等待或无法读取的一方单独计数。

<a id="claim-everything"></a>

### 全部领取：检查哪些内容

批量交易经由 `multicall(calls)`，它在协议内部以 `delegatecall` 执行每个调用，因此 `msg.sender` 仍是您的钱包，每个调用各自检查自己的规则。它最多接受 30 个调用，应用为每个调用设置 `allowFailure`，因此被拒绝的调用只回退自身，批量交易继续执行。调用包括 `claimAsLender` / `claimAsBorrower(loanId)`；`claimInteractionRewardsTo(Vault)`（同时释放被保留的奖励），或在奖励预览无法完成但 `getRewardSanctionsStatus` 读取为 Deliver 时使用 `claimHeldInteractionRewards(Vault)`；针对 `getLenderIntentsByOwner` 中每个意向的 `availableCapital` 调用 `withdrawLenderIntentCapital(account, lendingAsset, collateralAsset, amount)`；针对 VPFI 的 `freeHolding` 调用 `withdrawVPFIFromVault(amount)`；以及针对 `getPayrollStream` 中受益人为该钱包的每个薪酬流，按 `getWithdrawableSalary` 调用 `withdrawSalary(streamId)`。FallbackPending 贷款上的出借人领取不纳入，因为领取时的撮合决定其支付金额。审核会试运行批量交易，读取每个调用的 `success` 和回退数据，将被拒绝的调用连同解码后的错误排除，并在发送时再试运行一次。完成卡片读取每个调用自己的事件 (`LenderFundsClaimed` / `BorrowerFundsClaimed`, `InteractionRewardsClaimed` with `RewardDeliveredToVault`, `LenderIntentCapitalWithdrawn`, `VPFIWithdrawnFromVault`, `SalaryWithdrawn`)；没有事件的调用即被跳过。转入钱包的代币，以及保护模式下的 `PayoutQueued` / `PayoutHeldInVault` / `PaymentCreditedToVault`，按代币在已领取的调用间汇总。暂停（每个调用上的 `whenNotPaused`）和被标记的钱包会在签名前阻止批量交易。

<a id="payout-queue"></a>

### 付款队列：检查什么

列表来自 `getPendingPayoutIds(account)`，每一行读取 `getPendingPayout(id)` 和 `requestCode(id)`；代码由提醒所用的同一个共享渲染器显示为六个 base32 字符，各行按 `releaseAt` 相对于最新区块时间戳排序，而不是浏览器时钟。`releasePayout(id)` 任何人都可调用，暂停期间在 `isEscapeOpen()` 之前会被拒绝。收款人既不是管理者（账户本身，或账户退役后的控制者）也不在 `getAllowlist` 中的排队行，会在时间检查之前被取消而不是支付；否则该行必须已到期、账户未锁定（`ProtectedVaultLocked`），并且在 `requireCosign` 开启期间已获联署（`CosignRequired`），收款人还会被再次筛查。`cancelPayout(id)` 属于管理者或签名人（`NotManagerOrSigner`），暂停期间也可使用，并会记入存管账本，使资产可以再次提取。`cosignPayout(id)` 属于 `getProtectedSigners` 中的签名人（`NotSigner`）；只有在账户要求联署且该行尚未联署时，应用才会提供此操作。每项操作在审核时先模拟运行，发送时再运行一次。完成卡片会读取该 id 的 `PayoutReleased`（金额和协议测得的 `delivered`）、`PayoutCancelled` 和 `PayoutCosigned`。keeper 的 `protectedAccount` 任务是否放行到期行，取决于能力服务的回答，默认为未知。锁定会取消所有排队行。

<a id="seller-interest"></a>

### 已出售头寸的利息：检查内容

出售会将卖方已赚取但未支付的利息记录为一项债权：`getInterestLedger(loanId)` 按从旧到新的顺序列出未结债权，每项附带其总额。`claimAsSeller(loanId)` 带有 `whenNotPaused` 和制裁筛查。对于仍有未结债权的 Repaid、Defaulted、Settled 或 InternalMatched 贷款，它先分配出借人的回收款（`getSellersShareOfLenderClaim`），向每项债权支付至其净额（总额减去该贷款的 `treasuryFeeBpsAtInit` 份额，向下取整；贷款未记录费率时按旧的 1%），并关闭全部债权；FallbackPending 贷款不进行分配。随后，它针对本金代币，以及与之不同的出借人债权代币，将 `getSellerInterestHeld(loanId, seller, asset)` 从卖方自己的金库提取到卖方钱包，金额为零时以 `NothingToClaimAsSeller` 拒绝。应用根据索引中以该钱包为卖方归档的活动（`SellerInterestClaimRecorded`、`SellerInterestPaid`、`SellerInterestClaimClosed`、`SellerInterestWithdrawn`）列出贷款；按编号查询只读取链上数据。对于本金代币，审核会根据分配额精确推算钱包所得部分；对于其他代币，分配按价值进行，并注明在执行时确定。提取会在审核时试运行，发送时再运行一次。完成卡片读取 `SellerInterestClaimClosed`（已付、已入账、是否全额）和 `SellerInterestWithdrawn`，若受保护模式将付款排入队列或保留，还会读取 `PayoutQueued` 或 `PayoutHeldInVault`。

<a id="frozen-proceeds"></a>

### 被冻结的付款：检查哪些内容

应用读取 `getSanctionsOracle`（为零表示此链上没有筛查）、`sanctionsStatus(wallet)`（Clean、Flagged，或在筛查回滚时为 Unavailable）以及 `isSanctionsConfirmedFlagged(wallet)`，即 `refreshSanctionsFlag` 根据确定性读取同步的登记簿。Flagged，或钱包已登记时的 Unavailable，视为冻结；未登记的 Unavailable 则不是。`claimAsLender` 和 `claimAsBorrower` 在 `whenNotPaused` 之后筛查调用方，并放行故障；协议为某个记录在案的一方冻结付款的那一侧以 fail-closed 方式释放：在该方读取为 Clean 之前，无论届时谁持有头寸，都会以 `SanctionedAddress` 或 `SanctionsOracleUnavailable` 回滚。协议没有提供查看该记录方的视图，因此应用在此依赖试运行，并用同样的措辞说明其拒绝。`claimAsSeller` 会拒绝被标记的卖方，以及在故障期间已登记的卖方。贷款进行期间，为被标记持有人暂存的出借人份额会计入 `getClaimable(loanId, true)` 的 `heldForLender`，预留在记录的出借人金库中，直到出借人的领取将其支付。被标记的借款人仍可还款，但不能追加抵押品。

<a id="extension-reserves"></a>

### 展期储备：检查哪些内容

`fundExtendReserve(loanId, amount)` 将贷款的本金代币从借款人头寸持有人的钱包存入其自己的金库，并为该贷款预留。它带有 `whenNotPaused` 和制裁筛查，除非贷款为 Active、是 ERC-20 贷款且没有定期付息周期，否则会被拒绝。`getExtendFunding(loanId, holder)` 返回代币、`reserved`、持有人的其他可用余额，以及展期现在和窗口结束时将收取的金额；展期只从当前持有人的金库收取，先扣储备。`withdrawExtendReserve(account, loanId, amount)` 带有 `whenNotPaused`，要求调用者是该账户的管理者（其自己的钱包，或替换后的控制者），对调用者进行筛查（故障时放行），超出预留额时以 `ExtendReserveInsufficient` 回退；无论贷款处于何种状态均可调用。应用根据索引中记在该钱包名下的活动 (`ExtendReserveFunded`, `ExtendReserveWithdrawn`, `ExtendChargeDrawn`) 列出贷款；按编号查找只读取链上数据。它会取回审核读取到的全部储备，在审核时和发送时各试运行一次调用，完成卡片读取 `ExtendReserveWithdrawn`（金额以及仍保留的部分），在保护模式将付款排入队列或保留时，还会读取 `PayoutQueued` 或 `PayoutHeldInVault`。

<a id="vault-holdings"></a>

### 你的金库：读取什么

金库是 `VaultFactoryFacet.getUserVaultAddress(wallet)`；`getOrCreateUserVault(wallet)` 创建它（一级制裁筛查，无暂停门槛），完成卡片读取 `UserVaultCreated`。每项资产在同一区块读取：金库自身的余额（ERC-20 用 `balanceOf`，ERC-721 用 `ownerOf`，ERC-1155 用 `balanceOf`）、`getTrackedHolding`、`withdrawableNow` 和 `untrackedHolding`。“在你的金库中”取余额与跟踪持有量中较小者；“现在可自由提取”即原样返回的 `withdrawableNow`（存入持有量，以 `freeHolding` 为上限：跟踪量减去留置再减去保护模式的预留）；“被你的头寸占用”是计入数量减去该值。资产来自 `getDepositoryAssets(wallet, offset, limit)`，按页读取直到返回的总数（在此之前出现空页视为不完整），每个列出合约的标准通过 ERC-165 读取，并加上 `getUserLoansPaginated(wallet)` 中每笔贷款以及钱包持有其头寸的每笔贷款的各条腿（出借资产、抵押品、租赁预付费用代币），每笔都在同一区块通过 `getLoanDetails` 读取，以及其创建过的每个报价（`getUserOffersPaginated(wallet)`，逐个用 `getOffer` 读取）的各条腿：报价预留的资产在其头寸 NFT 转出后仍留在创建者的金库中。还会加上 `getLenderIntentsByOwner(wallet)` 中每个常设报价（包括已取消的）所出借的资产：为常设报价注资会把该资产放入金库，而不在存入记录中留下条目。记录不保存 NFT 代币 ID，因此每个已存入的 NFT 集合都会在一条说明中列名，只有贷款或报价涉及的代币才带数字列出。尘额是大于零且小于一个完整代币 1e-11 的计入数量。

<a id="vault-deposit"></a>

### 存入你的金库

存入调用 `VaultDepositoryFacet.depositToVault(kind, asset, tokenId, amount)`：kind 0 为 ERC-20，1 为 ERC-721，2 为 ERC-1155；ERC-20 的代币 ID 为 0，ERC-721 的数量为 1。它带有 `whenNotPaused`，会筛查调用者（Tier-1），并拒绝已被替换而退役的钱包（`requireManager`）。审阅在同一区块读取 `getUserVaultAddress`、`paused`、制裁筛查状态、`getProtectedAccount(wallet)`，以及钱包的余额和授权；未能读取的暂停、筛查或退役状态会被说明，由试运行决定。授权为 ERC-20 的精确 `approve`（代币须先归零时为两步）、ERC-721 的 `approve(diamond, tokenId)`，或 ERC-1155 的 `setApprovalForAll(diamond, true)`，除非原本已授予，否则在存入后撤回。试运行在授权之后进行；ERC-20 以全额到账检查（`LibDelivery.pullExact`）拉取，因此转账扣费的代币会回滚。完成卡读取 `VaultDeposited(account, asset, kind, tokenId, amount)` 以及代币自身进入金库的转账日志。此存入没有 permit 路径。审阅还从 `getProtectedAccount(wallet)` 保留 `enabled`、`locked`、`delaySeconds` 和 `requireCosign`，回执说明这笔存入之后如何取出：立即、等待延迟期后（需要时经次级签名人批准），或账户锁定期间无法取出，而 `depositToVault` 并不拒绝锁定账户的存入。签名前的最后检查会重新读取 `hasAcceptedCurrentTerms`，并拒绝未接受的版本。

<a id="vault-withdraw"></a>

### 从金库提取

提取调用 `VaultDepositoryFacet.withdrawFromVault(account, kind, asset, tokenId, amount, recipient)`，其中 `account` 和 `recipient` 都是已连接的钱包。上限为 `withdrawableNow(account, kind, asset, tokenId)`（超出则 `AmountExceedsFree`），它检查 `requireManager(account)`，筛查调用方（Tier-1）和收款方；暂停期间被拒绝，除非账户受保护且 `isEscapeOpen` 为真。审阅在同一区块读取 `getUserVaultAddress`、`paused`、`isEscapeOpen`、制裁状态、`getProtectedAccount(wallet)` 和 `withdrawableNow`，然后试运行该调用。未开启保护模式时，金库路由立即付给钱包；开启后，`LibProtectedAccount.queuePayout` 将付款排队 `delaySeconds`，并拒绝 `ProtectedVaultLocked`、`RecipientNotAllowlisted` 和 `TooManyPendingRows`。当 `OutflowLimitFacet.wouldWait(account, kind, asset, amount)` 给出原因时，两种模式下全部金额都会排队，等待 `delaySeconds` 与限额等待时间中较长的一个。完成卡读取 `VaultWithdrawRequested(account, asset, kind, tokenId, amount, recipient, queued)`、`PayoutQueued` 以及代币自身从金库到钱包的转账日志。存入记录未记代币 ID 的合集，通过输入代币 ID 提取；表单上限为该代币的 `withdrawableNow`，每个区块重新读取。

<a id="vault-safety"></a>

### 账户安全

卡片在同一区块读取 `getProtectedAccount(wallet)`、`getProtectedDelayBounds()`、`paused`、制裁状态和 `getPendingPayoutIds(wallet)`；`FunctionDoesNotExist` 回退视为不可用。开启是 `enableProtectedMode(delaySeconds, protectNfts)`：立即生效，暂停期间或已开启时被拒绝，延迟须在界限之内（两到五天），若没有金库会一并创建。“立即锁定”是 `lockVault(wallet)`：暂停期间也可用，它取消每一条排队中的记录（`PayoutCancelled`），丢弃每一项待生效的更改，并作废管理者提出的替换。申请解锁是 `requestUnlock(wallet)`，暂停期间或 `cooldownUntil` 之前被拒绝，并把 `pendingUnlockAt` 设为当前时间加 `delaySeconds`。“应用到期更改”是 `finalizeSettingChanges(wallet)`，一次应用所有已到期的更改；关闭保护模式要等到没有未结记录（`PendingRowsExist`）。每个操作在审阅时以及打开钱包之前都会再次试运行，完成卡片从 Diamond 的日志中读取 `ProtectedModeEnabled`、`VaultLocked`、`PayoutCancelled`、`SettingChangeRequested` 和 `SettingChangeApplied`。

<a id="vault-escape"></a>

### 协议暂停时

提示在同一区块读取 `paused`、`VaultPayoutFacet.isEscapeOpen`、`escapeOpensAt`（手动暂停的开始时间加上它开始时的逃生期限；没有生效的暂停或 Diamond 从未启动时为零）和 `getProtectedAccount(wallet)`，并按区块时间倒计时。暂停且通道关闭时，`withdrawFromVault` 以 `EnforcedPause` 回退，审阅页说明暂停阻止了它。一旦 `isEscapeOpen` 为真，受保护账户仍使用 `withdrawFromVault`，它会立即支付到生效的恢复地址，没有时则拒绝（`NoPayoutQueuedInPause`）；其他钱包的提取调用 `escapeWithdraw(kind, asset, tokenId, amount)`，它拒绝受保护账户（`EscapeNotForProtected`），拒绝被禁止的收款方，受钱包自身存入余额和可自由提取数字的限制，并付款给调用者。有生效的恢复地址时，`escapeWithdraw` 同样付款到该地址，而不是调用者。完成卡片读取 `EscapeWithdrawal(account, asset, tokenId, amount)` 以及代币自身从金库到钱包的转账。如果暂停状态、通道或通道开启时的模式无法读取，则不会发送任何提取。

<a id="protection-addresses"></a>

### 已保存的地址

地址簿按链 ID 和钱包保存在 `localStorage` 中，从不上链。钱包须在域 `{name: 'Vaipakam Address Check', version: '1', chainId, verifyingContract: Diamond}` 中对 `AddressControl{account, destination, purpose, nonce, issuedAt}` 签名后才能加入，附带随机的 32 字节 nonce，有效期七天。请求以 `/protection?prove=<code>` 的形式传递。签名页面会拒绝本应用不支持的网络或 Diamond 以及已失效的请求，并且只在已连接账户正是该链上的该地址时才签名。粘贴回来的答复通过已连接钱包自己的读取连接用 `verifyTypedData` 校验，因此智能钱包通过 ERC-1271 作答；只有答复的正是同一请求时才会保存。地址输入框完整显示地址并把首尾字符单独标出，拒绝错误的 EIP-55 校验和，并且不可绕过地拒绝前三位和后三位十六进制数字与该钱包已在使用的地址（自身地址、已保存和待验证的条目、有效和等待中的目的地、受保护签名人、已批准的 keeper 以及本网络的 keeper）相同而其余不同的任何地址。首次使用的地址需要明确勾选，任何修改都会清除该勾选。

<a id="protection-destinations"></a>

### 付款目的地

本部分在同一区块读取 `getProtectedAccount`、`getAllowlist`、`getPendingAllowlistAdditions`（每个请求及其 `maturesAt`）、`getProtectedSigners`、`paused`，以及从 `getPendingPayoutIds` 得出的按收款方排队的付款。按区块时间加上此后经过的秒数计算，请求在 `maturesAt` 之前处于等待，直到 `maturesAt + delay` 为就绪，此后失效。四种更改是 `addAllowlisted`、`cancelAddAllowlisted`、`finalizeAddAllowlisted` 和 `removeAllowlisted`，参数均为 `(account, destination)`。审核在同一区块读取，并在打开钱包前拒绝 facet 会拒绝的情形：暂停或锁定（添加和激活时）、您自己的钱包、已有效或等待中的地址、已有五个目的地或五个请求、被标记的地址、尚未到期或已失效的请求。每次调用都会先模拟执行，在打开钱包前再核对一次，并以其自身的 `AllowlistAddRequested`、`AllowlistAddCancelled`、`AllowlistAdded` 或 `AllowlistRemoved` 日志计量；移除还会统计它引发的 `PayoutCancelled` 日志。

<a id="protection-signers"></a>

### 辅助签名人

本节在同一区块读取 `getProtectedAccount`(含 `requireCosign` 和 `pendingCosignOffAt`)、`getProtectedSigners` 及用于每位签名人 `removeAt` 的 `getSignerChange`、`getPendingSignerAdditions`(每个被请求的钱包及其 `maturesAt` 和 `accepted`)以及 `paused`。更改包括 `addSigner`、`cancelAddSigner`、`finalizeAddSigner`、`requestRemoveSigner`、`cancelRemoveSigner` 和 `finalizeRemoveSigner`,均接收 `(account, signer)`;由被请求的钱包从接受链接(`/protection?signer=<account>&chain=<id>`)发送的 `acceptSignerRole(account)`;以及 `setRequireCosign(account, on)`。审阅会在钱包之前拒绝 facet 将会拒绝的情况:暂停(取消除外)、锁定或新主钱包的冷却期(请求、移除和关闭共同签名时)、您自己的钱包、已是签名人或已被请求的钱包、尚未取消的失效请求、已有五位签名人或五个请求、未接受的钱包、未结束的等待或已过的期限,以及没有签名人时的共同签名。每次调用都会先模拟执行,在钱包打开前再次确认,并从其自身的 `SignerAddRequested`、`SignerAccepted`、`SignerAddCancelled`、`SignerAdded`、`SignerRemoveRequested`、`SignerRemoveCancelled`、`SignerRemoved`、`CosignRequirementSet` 或 `SettingChangeRequested` 日志中计量。等待中的被请求钱包会加入地址检查的已知地址列表。

<a id="my-offers"></a>

### 你的报价

列表是 `getUserOffersPaginated(wallet)`（按创建者的索引，会保留已取消的 id）与 `getUserPositionOffersPaginated(wallet)`（钱包持有其仓位代币的报价）的并集，通过逐位对应作答的 `MetricsDashboardFacet.getOffersWithState` 以每批至多 250 个读取。每一行都与所查询的 id 对应：未成交即取消的报价其记录已删除，视图返回 id 0 和推导出的“已取消”状态，该行不显示条款，而不是重建条款。部分成交后取消的报价保留记录并设置 `accepted`，读作已成交。筛选计数基于已读取的行；若任一索引未能读到末尾，页面会说明列表可能不完整。

<a id="offer-book"></a>

### 报价簿

报价簿读取索引器的 `GET /offers/active?chainId&limit=50&before=<offerId>`，按报价 id 从新到旧排列，通过 `nextBefore` 分页。索引器会把已失效的报价保留为 `active`（链上的到期是惰性判定的），因此 `expiresAt` 已过的行会标记为已过期。`isSaleVehicle`、`isOffsetVehicle` 和 `refinanceTargetLoanId`（null = 未读取）标记报价类型，`positionFlow.movedSinceOpened` 标记已移动的绑定仓位（#3205）。每个字段都精确解析；解析失败的行计为未读。标签页取自 `assetType`（0 = ERC-20 贷款，否则为租赁），方向取自 `offerType`。查询由推送通道失效，并在可见期间每 60 秒重新读取；索引故障会如实说明，绝不显示为空报价簿。只有在受支持的网络上连接钱包后才会请求报价簿；在此之前，页面会请你连接钱包。

<a id="offer-detail"></a>

### 报价页面

`/offers/:id` 在同一区块读取 `OfferCancelFacet.getOffer(id)`、`MetricsFacet.getOfferState(id)` 和 `getOfferLinkedLoanId(id)`，经由已连接的钱包读取；连接钱包之前不读取任何内容。创建者为零表示记录已被删除（未成交任何部分即取消）或从未写入；协议不保存报价数量，因此页面不说明是哪一种。非零的关联贷款标记贷款出售（借款人报价）或抵销（出借人报价）；借款人报价的 `refinanceTargetLoanId` 标记再融资请求。接受时使用共享的 `acceptOffer` 流程（签名的 `Accept`、精确授权、试运行、实测结果），并使用独立的存储键；取消和清理使用共享的 `cancelOffer` 流程。租赁、NFT 抵押、贷款出售和抵销会链接到当前应用。对于读者发布的开放、普通、代币对代币报价，页面通过索引器的 `GET /offers/:id/nearest?chainId&limit=5` 获取交易对另一侧最接近的开放报价（先按利率差，再按期限差），在同一区块读取每一个报价和撮合开关，并对每个开放的配对调用 `OfferMatchFacet.previewMatch(lenderId, borrowerId, sender, sender)`。所述差距是预览对最接近报价返回的第一个 `MatchError`；返回 `Ok` 的配对被表述为现在可撮合，绝不表述为已撮合（#3623）。

<a id="offer-cancel"></a>

### 取消报价

确认页在同一区块读取 `getOffer(id)`、`getOffersWithState([id])`、`getOfferLinkedLoanId(id)`、`paused()` 以及创建者的 `getProtectedAccount`，然后试运行 `OfferCancelFacet.cancelOffer(id)`。该切面允许创建者的管理者随时取消，`expiresAt` 过后任何人都可取消；它会以 `OfferAlreadyAccepted`、`OfferAlreadyConsumedBySale` 拒绝，并在 `amountFilled == 0` 的报价创建不足 300 秒且未过期时以 `CancelCooldownActive` 拒绝，且受 `whenNotPaused` 限制。退回数额按切面自身的分支计算：ERC-20 借出报价退回借出资产的 `(amountMax 或 amount) - amountFilled`；NFT 借出报价退回其代币或 ERC-1155 数量；借款请求退回未使用的抵押品 `(collateralAmountMax 或 collateralAmount) - collateralAmountFilled` 或其 NFT，当 `refinanceCarryOver` 把抵押品留在贷款中时不退回；租赁请求退回 `amount × durationDays` 加上按 `rentalBufferBpsAtCreate` 计算的缓冲金。通过 `getOfferLinkedLoanId` 与贷款绑定的报价，或记录的缓冲率为零的租赁请求（此时协议使用当前费率），在签名前不计算。所有退回都经由金库提取离开创建者的金库，因此保护模式会将其排入队列，或在账户锁定期间留在金库中。仓位代币被注销。完成卡片读取 `OfferCanceled(offerId, creator)`、协议给创建者的付款记录，以及代币本身向创建者的转账。

<a id="offer-edit"></a>

### 修改报价

`OfferMutateFacet.modifyOffer(offerId, {amount, amountMax, interestRateBps, interestRateBpsMax, collateralAmount, collateralAmountMax}, validUntil)`，其中 `validUntil` 取自链上时钟（#3412）。该 facet 只检查发生变化的组：每组的 `LibOfferShape` 规则（下限为正且不高于上限；全部或全无的 `fillMode` 只有一个金额；利率上限最多 10,000 bps；出借人只有一个抵押数字），不得低于 `amountFilled` 或 `collateralAmountFilled`，金额变化时检查付息周期规则和价值下限，金额或抵押变化时检查报价上下限。它拒绝非创建者、已接受的报价、已暂停的资产或协议、受制裁的调用者、已设置的 `parallelSaleOrderHash`、已消耗或已关联的出售载体以及抵销载体；带再融资标记的报价保持其金额和抵押。出借人的 ERC-20 报价结算 `amountMax` 的差额，以 ERC-20 作抵押的借款人 ERC-20 请求结算 `collateralAmountMax` 的差额：增加部分在钱包对 Diamond 的授权下由 `vaultDepositERC20` 从钱包拉取，减少部分以原因 `OFFER_REFUND` 经金库出账离开金库，保护模式会将其排队或扣留。修改会重新标记 `termsSetAt`，因此成交需等待 `getMinTermsAgeSec`。审核在同一区块读取 `getOffer`、`getOffersWithState`、`getOfferLinkedLoanId`、`paused()`、`getMinTermsAgeSec`、创建者的保护账户，以及在需要拉取时钱包的余额和授权；它试运行 `modifyOffer`，当拉取超过授权时在精确授权之后试运行。完成卡片将 `OfferModified` 与审核内容比对，并计量代币转账和支付记录。撮合部分的利率差距会把读者区间中对手方一侧的边界填为对方最近的边界（#3659）。

<a id="lend-auto"></a>

### Auto-lend

出借页面的选项在同一区块读取借款侧为常设出借人读取的同一组开关（`paused()`、部分成交与出借人意向开关、keeper 与聚合器暂停）以及 `getLenderIntent(wallet, lending, collateral)`；当协议暂停、某个开关关闭或该币对已有生效的意向时，Auto-lend 选项关闭。审核在同一区块读取 `getLenderIntent`、`getMinIntentFillNumeraire`（用 `getAmountForNumeraireValue` 换算并向上取整）、`getMinTermsAgeSec`、同一组开关、钱包余额与授权额度，以及该币对的风险准入要求，然后试运行 `MulticallFacet.multicall` (`setLenderIntent(lending, collateral, maxExposure, minRateBps, maxInitLtvBps, maxDurationDays, minFillAmount, false, lendUntil, acceptsProRata, true, validUntil)`, `fundLenderIntent(lending, collateral, amount)`)。授权不足以覆盖金额时，只试运行 `setLenderIntent`，在批准恰好该金额后再试运行整批。`maxExposure` 默认为注入金额，`minFillAmount` 默认为其十分之一，且不低于网络下限；`lendUntil` 是所选本地日期的结束时刻，且须不早于 `now + getMinTermsAgeSec + 1 day`。风险准入在每次成交时检查，因此审核会在设置前提供该步骤。完成卡片从回执读取 `LenderIntentSet` 和 `LenderIntentFunded`，以及代币转入钱包金库的记录。持仓页面列出 `getLenderIntentsByOwner`，含资本、在贷本金和状态：未生效即已停止，一天期贷款无法在 `lendUntil` 之前完成即已结束。成交来自 keeper 的 `matcher` 流程或任何其他成交方；协议自身的流程未运行时，审核会说明 (#3624)。 再出借即 `rollIntentLoan(loanId)`，协议仅在 `getKeeperAccess` 开启且 `getKeeperActions(wallet, keeper)` 含 `KEEPER_ACTION_AUTO_ROLL` 时才接受 keeper 的调用；审核会为网络的 keeper 读取这两项，缺失或无法读取时说明还回的资金将作为可领取款项返回。`rollIntentLoan` 会拒绝 VPFI 出借资产(`LenderIntentVpfiRollUnsupported`)，因此审核会读取 `getVPFIToken`，并且无论 keeper 设置如何都会说明这一点。高于注资额的 `minFillAmount` 会在模拟执行前被拒绝，默认值为注资额与 `maxExposure` 中较小者的十分之一。审核读取 `initRiskBounds(lending, collateral, minFill, 0)`，用 `getNumeraireValue` 为返回的下限和最小贷款估值，并拒绝高于该界限的 `maxInitLtvBps`(当下限为 `type(uint256).max` 时拒绝任何设置)，因为每次成交都按设置的上限提供抵押品，而撮合会拒绝低于下限的抵押品；未能读取的界限会被注明。Positions 把 `lenderIntentLivePrincipal` 标为计入同时出借上限的金额：它在领取或滚动时释放，部分还款不会释放。keeper 的滚动流程还会应用其 gas 下限(`ROLL_MIN_VALUE_TO_GAS`，100)：只有再出借金额至少是滚动费用一百倍的贷款才会被滚动(两者均用 `getNumeraireValue` 估值)，在无法为费用估值的链上一笔也不滚动；被跳过的贷款等待所有者领取，审核会说明这一点。Positions 在 `getLenderIntentsByOwner` 的同一区块读取与审核相同的成交闸门(`paused()`、`partialFillEnabled`、`lenderIntentEnabled`、keeper 暂停)，当有指令正在出借而网络当前不成交，或某个闸门未能读取时，会在卡片上方说明状态。 每张卡片管理其 intent。追加在恰好该金额的授权之后发送 `fundLenderIntent(lending, collateral, amount)`，当 intent 已停止或已结束，或任一资产或协议暂停时会被拒绝。取回发送 `withdrawLenderIntentCapital(wallet, lending, collateral, amount)`，上限为 `getLenderIntentCapital`；资产暂停时仍可取回，协议暂停时不可，并且付款经过金库流出规则，因此保护模式会让付款排队或留在金库中。停止发送 `cancelLenderIntent(lending, collateral)`，即使协议暂停也可进行；同时取回未出借资金的停止会把两个调用合并到 `allowFailure` 为 false 的 `multicall` 中。每张完成卡片从回执中读取 `LenderIntentFunded`、`LenderIntentCapitalWithdrawn` 和 `LenderIntentCancelled` 以及代币的转账。修改限额会在同一交易对上再次发送 `setLenderIntent`，未填写的 `maxExposure`、`minFillAmount` 和 `requiresKeeperAuth` 保留已记录的值，追加的资金随后作为 `fundLenderIntent` 放在同一个 `multicall` 中；重新启动已停止的 intent 是同一个调用，它会再次变为启用。该调用会重置 `termsSetAt`，因此 `getMinTermsAgeSec` 的等待重新开始，并取消优先路由的选择加入，审核页通过 `getLenderIntentPriority` 读取这一点，读取失败时会说明；未结束的贷款保持其条款。`maxExposure` 等于或低于 `getLenderIntentLivePrincipal` 是允许的，并会说明：在这些贷款有足够多结束之前不会发放新贷款。 在卡片上方，持仓页面按出借资产对已列出的 intent 汇总 `getLenderIntentsByOwner` 中的 `livePrincipal` 和 `availableCapital`，从不跨资产相加，贷款占比向下取整；非活动或已结束 intent 中的资金会单独列为不会被出借的资金，列表不完整时会说明数字只涵盖已列出的 intent（#3664）。 `active` 为 false 且没有预留资金的 intent 会离开 `getLenderIntentsByOwner`，而其贷款仍在继续，且链上不存在按所有者列出这些贷款的列表；因此这些数字始终说明只涵盖列出的 intent，并指出这一缺口。 出售后 `livePrincipal` 仍留在原 intent 上（`releaseIntentExposure` 只在领取时释放），因此该数字被标为计入 intent 限额的金额，并说明已出售的贷款即使钱包不再拥有也仍计入。

<a id="offers-price-guard"></a>

### 价格变动保护

对于以 ERC-20 为抵押、出借 ERC-20 的开放报价，创建者可以在报价页面设置、修改或移除价格变动保护。记录时，协议会记下两个代币的预言机价格；此后，只要抵押对本金的比率偏离该水平超过上限（0.5% 到 50%，任一方向），只要该交易对相对最近两次每小时价格检查中的任一次超出平稳界限，或者缺少当前价格或其中一次检查，每一次接受都会被拒绝。检查在创建贷款时进行，因此直接接受和撮合都在其中，页面向所有人显示上限、比率变动了多少以及现在是否允许接受。任何人都可以写入每小时检查，协议的 keeper 按设计会为开放的受保护报价的资产写入它们；在两个代币都有检查之前，任何人都无法接受该报价。对已发布报价设置的保护从记录所在的区块起生效，之前不生效；修改会重新记录价格。它不转移任何资产，也不改变任何条款。也可以在发布时于报价表单的高级选项中设置：保护与发布在同一笔交易中完成，因此报价从不会在列表上处于无保护状态；价格无法读取的交易对会同时拒绝两者。

<a id="risk-access"></a>

### Risk Access：你的风险等级

开关是 `getRiskAccessGateEnabled`。一个流程需要哪一步，由协议自身的回答决定：接受报价时，在 `previewCreatorBlock` 显示贷方未被阻挡之后，看 `previewOfferAcceptBlock`（1 = 等级过低，2 = 交易对同意，3 = 严格模式确认，4 = 过去由接受时的确认覆盖的非流动交易对；它与 2 一样构成阻止，交易对同意可解除）；发布请求时，看 `createOffer` 模拟执行返回的 `RiskTierTooLow`、`IlliquidPairNotConsented` 或 `MidTierPairNotAcknowledged`。该步骤在同一区块内读取交易对的 `pairRequiredRiskLevel`（报价则用 `acceptMidTierAckPair`）、`getVaultRiskTier`、`getEffectiveRiskTier`、对照 `getCurrentRiskTermsVersion` 的 `getVaultRiskTierVersion`、`getRiskTierUnlockAt`、`getRiskAccessUnlockCooldown` 和 `getRiskTierMutationNonce`，对交易对则读取 `isPairConsentPending` 与 `hasIlliquidPairConsent`，或 `isMidTierAckPending` 与 `midTierStrictBlocked`。提高等级使用 `setVaultRiskTierChecked(level, nonce, termsVersion)`，提高到该交易对所需的最低等级；若审核之后有其他等级写入或条款变更，交易会被拒绝且不改变任何内容。交易对步骤是 `setIlliquidPairConsent(pair, true)` 或 `setMidTierPairAck(pair)`。仍在等待中的等级提高或仍待生效的交易对步骤不会再次提供。没有任何读取接口返回待生效交易对步骤的生效时间，因此审核界面会说明无法读取该时间；只有该步骤本身的完成卡片会给出它，即收据所在区块时间加等待期。结果在收据所在区块读回。

<a id="wallet-keys"></a>

### 你的钱包及其密钥

Vaipakam 不创建也不保管钱包。你需要一个自托管钱包:一个保管你自己账户密钥的应用或设备。这里没有任何人能看到这些密钥、动用你的资金或恢复你的访问权限;如果丢失密钥,你就会失去对资金的访问权。应用会在钱包选择界面以及连接前的首页说明这一点,页脚还链接到一个关于如何保管好密钥的简短页面。该页面不推荐任何钱包品牌。

设置钱包时,它会显示一个恢复短语,即一组单词。请把它写在纸上并妥善保密。绝不要在任何网站上输入它、在线保存它或与任何人分享:Vaipakam 的任何人都不会向你索要它。在批准任何操作之前,请核对网站地址并阅读钱包显示的内容。对于较大的金额,密钥保存在独立硬件设备上的钱包更安全,建议先用小额试一试。

在电脑上,请通过钱包的浏览器扩展连接,或用手机上的钱包扫描选择界面中的二维码。在手机上,请在钱包应用自带的浏览器中打开本应用,或在选择界面中选择“Other”。没有钱包时,你仍可以阅读主要风险和数据分析。

<a id="terms-gate"></a>

### 服务条款确认

`getCurrentTos` 返回操作所在链上生效的版本和内容哈希；版本 0 表示没有条款，任何操作都不受限制。`hasAcceptedCurrentTerms` 为 false 的钱包会在新增敞口前被询问，提示中链接到 `/terms/v<N>`，这是按版本固定、文本永不改变的页面。接受会调用一次 `acceptTerms(version, hash)`。打开钱包前会重新读取这对数值，因此更新的版本会替换当前显示的版本，而在其他标签页中完成的接受会让操作继续。读取失败表示“无法确认”，可以重试，绝不等同于“未接受”。退出类操作从不受限。

在接受步骤上方，提示会列出六项主要风险（#3661）。每个开启借贷或租赁的确认页面都带有一行“如果出了问题”，按所在一方和结算方式选取：两边资产都读作流动时为出售，任一读作非流动时为实物交付；对于已发布的报价或请求以及签名订单，因协议会在成交时重新分类其资产，则使用两种情况都成立的一行。它链接到 `/risks`，这是一个公开页面，也可从页脚打开。从第 2 版起，该清单是条款正文的一部分，因此接受该版本即记录了它。

<a id="settings"></a>

### 设置

设置汇集了你只需设定一次的内容。模式和主题保存在此浏览器为本网站提供的存储中，语言保存在那里以及平台各网站共享的 `vaipakam_lang` Cookie 中；在译文发布前，页面自身的语言属性保持为英文。条款一行读取已连接网络上的 `getCurrentTos` 和钱包的接受状态：没有生效的条款；已接受，并显示版本和文本指纹；或已生效但未接受，会在第一个受限操作时询问。读取失败显示“无法确认”并可重试，绝不显示为“未接受”。手续费折扣开关是 `setVPFIDiscountConsent`，与首页的流程相同。此版本不包含任何诊断采集。浏览器还会保存已查看的提醒、提醒渠道记录、上一次签名提醒请求的时间、上一次选择的代币组合、已关闭的新手卡片以及钱包连接器的上一次连接；绝不保存密钥或签名。下载会把应用自己的记录（以 `app.` 或 `alpha05.` 开头的键，以及语言）写入一个 JSON 文件，写明这些记录所属的钱包地址，并只统计、不复制钱包连接器的会话项和此网站的数据库。清除会先断开每个钱包连接，使连接器无法写回其记录，然后删除此网站的本地存储和标签页存储，在浏览器能列出数据库时删除这些数据库，并在可能设置过 `vaipakam_lang` Cookie 的每个域上使其过期；随后重新加载，并在该标签页中显示删除了什么，以及浏览器拒绝了什么及其原因。它只写回钱包连接器的“已断开”标记，因此重新加载不会重新连接仍授权本站的钱包；如果浏览器在重新加载时不保留报告，页面会停留并直接显示报告。

风险访问在同一个区块中读取 `getVaultRiskTier`、`getEffectiveRiskTier`、等级的条款版本与 `getCurrentRiskTermsVersion` 的对比、`getRiskTierUnlockAt`、`getRiskAccessUnlockCooldown`、`getRiskStrictMode`、`getStrictModeStrictUntil` 和 `getRiskAccessGateEnabled`。它说明当前计算的等级，以及它与所选等级不同的原因：仍在等待的提高（附开始计算的时间），或条款变更（在确认之前按蓝筹计算）。等级更改是 `setVaultRiskTierChecked`，会写明读取时的更改计数器和条款版本，因此来自别处的写入或新条款会拒绝它且不做任何改变；提高需等待期限，等待期间绝不会再次提供；降低立即生效。该检查只在发起时执行，因此降低会对新的报价和请求关闭高于它的交易对（你自己尚未成交的那些将无法被接受），而不影响未结贷款。严格模式是 `setRiskStrictMode`：开启立即生效；关闭后在期限内仍然适用，页面会说明到何时为止。在检查已关闭的网络上，更改会被保存，只有在检查开启后才会计算。按交易对的同意和确认仍保留在需要它们的流程中。

授权在同一个区块中读取每个 ERC-20 的 `allowance(wallet, Diamond)`、在已部署 Permit2 的网络上读取 Permit2 的 `allowance(wallet, token, Diamond)`（已过期的不列出）、每个 NFT 系列的 `isApprovedForAll(wallet, Diamond)`，以及头寸所涉及且钱包仍持有的每个 ERC-721 代币的 `getApproved`。检查的资产包括建议的资产、`getDepositoryAssets` 中的每项资产、`getUserLoansPaginated` 中每笔贷款和 `getUserOffersPaginated` 中每个报价的双方、每个常设报价的出借资产，以及你添加的任何合约。达到或超过 2^255（通过 Permit2 为 2^159）的授权显示为无限制。撤回时发送 `approve(Diamond, 0)`、Permit2 的 `approve(token, Diamond, 0, 0)`、`setApprovalForAll(Diamond, false)` 或 `approve(0x0, tokenId)`；在打开钱包前以及在收据所在区块会再次读取该行。未读完的记录或没有响应的资产会被说明，绝不会显示为没有授权。常设报价要求的抵押资产也会被检查；钱包持有但 `getApproved` 无应答的代币计为未知。收据在与该行相同的区块读取同一资产的另一项授权（单个代币读 `isApprovedForAll`，系列读已找到代币的 `getApproved`，ERC-20 读 Permit2 的 `allowance`，Permit2 授权读 ERC-20 的 `allowance`），并说明它仍然有效，或说明其未知；钱包打开前它若发生变化，签名会被停止。

Keeper 部分在同一个区块读取 `getKeeperAccess`、`getApprovedKeepers`，以及每个已批准 keeper（最多五个）的 `getKeeperActions`。操作就是协议的位。完成出借方头寸的出售（0x01）、通过抵消完成提前结清（0x02）、发起出借方头寸的出售（0x04）、发起提前结清（0x08）以及在约定范围内展期（0x20），只有在贷款或报价也启用了该 keeper 时才作用于贷款；成交要求 keeper 的常设出借报价（0x40）、把已还款的资金重新投入常设报价（0x80）以及锁定受保护账户（0x100），一旦访问开启就作用于整个账户。位 0x10 已停用并会被拒绝。更改会发送 `setKeeperAccess`、`approveKeeper`、`setKeeperActions` 或 `revokeKeeper`；给予 keeper 更多权限的更改在有生效版本时要求接受条款，撤回则从不要求；协议暂停期间，包括移除在内的所有更改都会被拒绝。本应用的 keeper 依据部署记录给出。

应用附带一个 Web 清单（`/manifest.webmanifest`），包含这四个快捷方式和一个可遮罩图标。在设置 › 安装应用中，只有在浏览器触发其 `beforeinstallprompt` 事件之后才会出现按钮，并打开该提示；否则页面会说明情况（已安装、iOS 或未提供）。已部署的版本会注册 `/sw.js`，它由该版本的输出生成：页面第一次请求该版本某个带哈希的 `/assets/` 文件时保留一份副本，之后对该文件的请求从副本响应，接管时删除旧版本的存储，并且从不响应页面导航、对其他源的请求或不在其列表中的文件。“你在此浏览器中的数据”会统计并清除这些存储。

<a id="rent-review"></a>

### 租用：租一个 NFT

确认页用 `getOffer`（其 `rentalBufferBpsAtCreate`）读取挂单，用 `previewAccept` 读取协议的判定和日租金，只有挂单没有记录自己的缓冲金时才读取 `getRiskConfig`。总额是 `amount × durationDays` 加上该份额，按协议的方式向下取整，试运行证明两者一致。租用是带已签名 `Accept` 的 `acceptOffer`，其中把 NFT 列为已确认的非流动一侧，且没有抵押一侧；使用权在回执所在区块从所有者的金库中用 `vaultGetNFTUserOf` 读回，ERC-1155 则用 `vaultGetNFTQuantity`。

<a id="rent-risks"></a>

### 租用：风险

你永远不会拥有租来的 NFT，使用它的权利随租期结束而结束。租金和缓冲金为这次租用留在你的金库中，租用未结束时不能提取。约定的每一天都结算完后（任何人都可以结算），租用会自动结束，你可以领回缓冲金。在此之前请自己在它的持仓页面结束。在宽限期内结束要从缓冲金中扣除逾期费；超过宽限期，租用即违约，你金库中剩余的租金归所有者，缓冲金归协议，你拿不回任何东西。按全期计租时，即使提前结束也要支付整个租期。

<a id="rent-list"></a>

### 租用：把你的 NFT 挂出出租

表单用 ERC-165 `supportsInterface` 读取合集的标准，用 `getProtocolConfigBundle` 读取最长租期。确认页用 `ownerOf`、`getApproved` 和 `isApprovedForAll`（ERC-1155 用 `balanceOf`）读取代币，用 `getAssetPriceStatus` 和流动性检查读取支付代币的类别，用 `getRiskConfig` 读取缓冲金比例，用 `getEffectiveGraceSeconds` 读取宽限期，用 `getTreasuryFeeBps` 读取协议份额，然后试运行 `createOffer`：`assetType` 为 1 或 2，`amount` 和 `amountMax` 都等于日租金，所有抵押与利率字段为零，`prepayAsset` 为支付代币。发布会记录 `rentalBufferBpsAtCreate`；结果从交易的 `OfferCreated` 日志和 NFT 自身转入所有者金库的 `Transfer`（或 `TransferSingle`）日志读取。

<a id="rent-list-risks"></a>

### 租用：挂出出租的风险

挂单开放期间和出租期间，NFT 都留在你的金库中，挂单或租用结束前不能提取。在无人租用时，你可以在挂单的头五分钟过后从其页面取消。出租后，租户在租期结束前拥有使用该 NFT 的权利，你不能提前收回。每结算一个已结束的日子，扣除协议份额后的租金就转入你的金库；任何人都可以结算。约定的每一天都结算完后，租用会自动结束，租户可以领回缓冲金。在此之前，由租户结束，或在宽限期过后任何人都可以按违约结束。如果租户结束租用，你可以领取尚未结算的租金和任何逾期费（扣除协议份额），剩余缓冲金退还租户。如果违约，你可以领取剩余租金（扣除该份额），缓冲金归协议。暂停期间每日结算停止，逾期费和违约的日期顺延，但租户的使用期限不会延长。已过期的挂单会把 NFT 留在你的金库中，直到它被关闭。

<a id="rent-request"></a>

### 租用：申请租用一个 NFT

表单通过 ERC-165 `supportsInterface` 读取系列的标准，并从 `getProtocolConfigBundle` 读取最长期限。审核通过 `ownerOf` 读取代币的持有者（ERC-1155 没有持有者列表），通过 `getAssetPriceStatus` 和流动性检查读取支付代币的类别，读取钱包在支付代币上的 `balanceOf` 和 `allowance`，从 `getRiskConfig` 读取缓冲比例，从 `getEffectiveGraceSeconds` 读取宽限期，然后试运行 `createOffer`：`offerType` 为 1，`assetType` 为 1 或 2，`amount` 和 `amountMax` 均为日租金，所有抵押和利率字段为零，`prepayAsset` 为支付代币。发布会记录 `rentalBufferBpsAtCreate`，并把日租金乘以期限再加上该比例的金额拉入租户的金库；结果从交易的 `OfferCreated` 日志和支付代币转入金库的 `Transfer` 日志中读取。

<a id="rent-request-risks"></a>

### 租用：租用请求的风险

请求开放期间，租金和缓冲金留在你的金库中，在你取消请求或请求结束之前不能提取。在没有业主接受时，你可以在请求的头五分钟过后从其页面取消，两者会回到你的钱包。接受请求的业主会按完全相同的条款立即开始租用：你持有的是使用该 NFT 的权利，而从来不是 NFT 本身。约定的每一天都结算完后（任何人都可以结算），租用会自动结束，你可以领回缓冲金；在此之前，请在其仓位页面结束它。逾期结束会从缓冲金中扣除逾期费；若违约，租金归业主，缓冲金归协议。已过期的请求会把租金和缓冲金留在你的金库中，直到它被关闭。缓冲金比例取请求上链时协议的设置：若在你审阅后发生变化，当你的钱包只批准了这一确切金额时，更高的比例会被拒绝；若之前的批准足以覆盖，则会被扣取；结果会说明实际转移了什么。

<a id="rent-take"></a>

### 租用：接受租户的请求

审核通过 `getOffer` 读取请求（其 `rentalBufferBpsAtCreate`），从 `previewAccept` 读取协议的判定，读取双方的风险设置，从 `getEffectiveGraceSeconds` 读取宽限期，从 `getTreasuryFeeBps` 读取协议份额，仅对没有记录缓冲金的请求读取 `getRiskConfig`。`previewAccept` 不检查谁持有该 NFT，因此应用通过 `ownerOf`、`getApproved` 和 `isApprovedForAll`（ERC-1155 则为 `balanceOf` 和 `isApprovedForAll`）读取。接受请求即带签名 `Accept` 的 `acceptOffer`：协议把 NFT 从所有者的钱包转入其金库，并把租户登记为使用者直至期限结束。结果从交易日志（由此请求开启的租用，以及 NFT 转入所有者金库的 `Transfer` 或 `TransferSingle`）和收据所在区块的 `vaultGetNFTUserOf` 读取。每个已结束的日子由 `autoDeductDaily(loanId)` 支付，协议未暂停时任何人都可以调用，付到持有所有者头寸 NFT 的人的金库；其余在结束时领取。

<a id="rent-take-risks"></a>

### 租用：接受请求的风险

整个租期内 NFT 都留在你的金库中，租用未结束时不能提取。租户在租期结束前拥有使用它的权利，你不能提前收回。条款是请求本身的：日租金、期限、租金规则和缓冲金都不能更改。每结算一个已结束的日子，扣除协议份额后的租金就转入你的金库；任何人都可以结算。约定的每一天都结算完后，租用会自动结束，租户可以领回缓冲金。在此之前，由租户结束，或在宽限期过后任何人都可以按违约结束。如果租户结束租用，你可以领取尚未结算的租金和任何逾期费（扣除协议份额），剩余缓冲金退还租户。如果违约，你可以领取剩余租金（扣除该份额），缓冲金归协议。暂停期间每日结算停止，逾期费和违约的日期顺延，但租户的使用期限不会延长。没有记录自己缓冲比例的请求，会在租用开始时采用当天的设置。

<a id="rent-close"></a>

### 租用：结束租用

进行中的租用页面会向作为租用人的你提供“结束租用”。结束时，所欠租金和逾期费从你预先存入自己金库的租金和缓冲金中支付，所以不会从你的钱包扣款，也不需要授权。审核会显示现在结束以及稍后某一时刻结束时所欠的租金，按计租规则计算（按天计：自开始起使用的天数，不足一天按一天算，减去已结算的天数；全期：所有尚未结算的约定天数），并显示已结算的天数、逾期费、作为待领款项退还给你的金额，以及所有者收到的金额：租金和逾期费扣除协议的份额。如果预付款不足以结束，审核会在你的钱包打开前说明。然后你的钱包只请求一次结束租用，应用会先试运行。之后应用会在链上核对租用已结束、为你记录的待领款项，以及你的使用权已结束。退还的金额请在 Claims 页面领取。

审核用 `getLoanDetails` 读取租用，用 `getLoanDeadlines` 读取日期，用 `calculateRepaymentAmount` 读取逾期费；对租用而言，这个数只含逾期费。协议不公布租金数额，所以应用按 `repayLoan` 采用的规则，用 `startTime`、`lastDeductTime` 和 `durationDays` 计算。结束就是调用 `repayLoan(loanId)`，只有租用人能在宽限期结束前调用。结果从 `LoanRepaid` 日志、`getClaimable(loanId, false)` 以及回执区块上的 `vaultGetNFTUserOf` 读取。

<a id="rent-close-risks"></a>

### 租用：结束的风险

结束会立即终止你使用该 NFT 的权利，即使还有约定天数，而且无法撤销。租金按结束上链的时刻计算，所以在此之前开始的一天按整天支付；按全期计租时，无论多早结束，所有尚未结算的约定天数都要支付。租期结束后会从你的缓冲金中扣除逾期费：全部租金的 1%，每逾期一天再加 0.5%，最多 5%，且绝不超过缓冲金。超过宽限期后，协议会拒绝结束；此后租用要么在剩余天数逐日结算完时结束（任何人都可以结算），要么以违约告终，以先发生者为准。审核显示的稍后时刻既不是截止时间也不是上限：较晚上链的结束按那时计算，因此可能扣除更多租金或更高的逾期费，退还给你的会更少。退还的金额作为待领款项留在你自己的金库中，直到你领取。

<a id="rewards-programme"></a>

### 奖励：本网络上的奖励计划是否在运行？

奖励页面顶部的一句话说明奖励计划是否在你的网络上运行：正在运行且持有用于支付奖励的 VPFI；正在运行但目前没有可用于支付的资金；没有开始日期；将在指定时间开始；或者该网络已退出奖励网络，因此那里不会再有新的可领取奖励。领取只从该网络上已为奖励持有的 VPFI 中支付。在由 VPFI 主网络提供资金的网络上，为某一天发送的 VPFI 也可以支付当天的奖励；这句话不计入这部分，因此在那里它绝不会说没有任何资金可以支付。如果这句话所依据的某项信息无法读取，页面会说明，并且绝不会把计划显示为正在运行。当协议暂停时，页面也会说明：奖励领取和提取停止，而全额和部分还款以及追加抵押品仍然可用。奖励是对你自己使用协议的返利，绝不是持有 VPFI 的收益。

高级模式列出这句话所依据的信息：本网络的奖励角色（VPFI 的主网络，负责计算并资助奖励；向主网络报告并由那里资助的网络；未设置角色，因此在设置之前任何奖励日都无法最终确定；或已脱离），以及对于已永久退役的网络，其剩余奖励 VPFI 的去向和已发送的数量；计划的开始时间；领取现在可以动用的、为奖励交付的 VPFI 和从费用中回收的 VPFI，各自扣除待处理结算已预留的部分；奖励 VPFI 是存放在单独的托管合约中还是协议自身的余额中；以及未领取的奖励是否可能被移除、在多长时间之后。本网络合约不提供的信息会如实注明。页面不读取使某一天的奖励可领取的每日结算是否正在运行；任何人都可以运行它，而你的领取金额显示现在领取会支付多少。超出为奖励交付的数量、或超出计划剩余奖励池而持有的 VPFI，会显示在可支付金额旁边，不计为可支付，因为领取只在这两个限额之内支付。

<a id="rewards-vpfi"></a>

### 奖励：金库中的 VPFI

页面用 `getVPFIToken` 读取代币；零地址表示该网络未设置 VPFI。它在同一个区块读取钱包的 `balanceOf`、`getUserVaultAddress` 给出的金库、`getTrackedVPFIBalance` 给出的已计入 VPFI、`withdrawableNow` 给出的可自由提取额，以及金库自身的 `balanceOf`。占用额是已计入额减去可自由提取额；未计入额是金库余额中超出已计入额的部分。“存入 VPFI”是金库的通用 `depositToVault`，“提取 VPFI”是其 `withdrawFromVault`（协议暂停且应急通道开放时，非保护模式的账户为 `escapeWithdraw`），而不是 VPFI 专用入口：通用路径同样为等级记录 VPFI，且只有它们有应急通道。每个确认页在其自身区块读取 `getTrackedVPFIBalance` 和 `getVPFIDiscountConsent`，结果从交易中测得。同时读取 `isCanonicalVpfiChain`：只有 VPFI 主网络根据其自身已计入的 VPFI 计算等级，其他网络使用该等级的缓存副本，因此在那里页面和每张收据都会说明操作不会改变等级。

<a id="rewards-vpfi-risks"></a>

### 奖励：移动 VPFI 的风险

等级不是你今天的余额。在你当前不间断的持有达到最少天数之前，它为零；之后它跟随按近期加权的每日收盘余额平均值；并且它被限制在你当前持有期间任何一天所处的最低等级，最多回看 30 天。这是两个独立的回看。提取部分已计入的 VPFI 会降低当天的最低余额，而上限读取的正是它；全部提取会让持有时间重新计算。追加不会让它重新计算。为贷款、报价、领取或付款而占用的 VPFI 在释放之前无法提取。受保护账户的提取只有在释放时才会改变已计入的 VPFI 和你的等级，已取消的提取两者都不改变。金库中的 VPFI 不是抵押品。协议不出售 VPFI，不为其报价，也不因持有而支付任何东西。

<a id="rewards-tier"></a>

### 奖励：手续费折扣等级

卡片在同一区块读取 `getVPFIDiscountConsent`、`isCanonicalVpfiChain` 和 `getEffectiveDiscount`；后者返回手续费路径适用的等级和折扣：同意关闭时为零，上限 50%，在其他网络上为主网络发送来的副本。它还在同一区块读取 `explainTier` 和 `getTwaConfig`。无论是否同意，`explainTier` 都返回仅凭已计入 VPFI 得到的等级、每条持有规则的数值，以及把有效等级压在其下的规则；只有当该解释得出与手续费路径相同的等级时，卡片才会指出这条规则；同意关闭时，卡片会说明开启后将适用哪个等级。Advanced 列出每条规则的数值和 `getTwaConfig` 返回的设置，平均值的时间窗口与回看期作为两个不同的长度分别显示。该表在同一区块读取 `getVpfiTierThresholds`、`getVpfiTierDiscountBps`、`getLoanInitiationFee` 和 `getFeesConfig`。等级 1 至 3 从其门槛开始，等级 4 从高于其门槛处开始。每项费用等于标价费用乘以（1 − 封顶后的折扣），精确计算。该表只在确定等级的主网络上显示。

<a id="rewards-tier-elsewhere"></a>

### 奖励：你在其他网络上的等级

该部分在同一个区块读取 `getTierPushStatus(wallet)`（#1277）：最后提交待发送的推送（nonce、等级、bps、到期、表版本），以及每个广播目的地最后收到的元组、是否仍欠它已提交的推送、协议预算是否为其付费；只有当推送降低该通道授予的折扣时预算才付费。在同一区块，它读取 `getEffectiveDiscount`、来自 `getRewardReporterConfig` 的信使，以及对每个欠付通道，用已提交元组和区块时间调用信使的 `quoteSendTierUpdateTo`；报价回退时该费用保持未知，且不提供发送。当已提交等级或其按 50% 上限处理后的 bps 与实际生效值不同，记录即为落后；表版本没有读取接口，因此无论如何都提供更新。“更新你的记录”发送 `pokeMyTier()`，它重新计算并提交等级，并投递预算付费的通道。“发送到其他网络”发送 `deliverTierPush(wallet)`，附带每个欠付通道报价之和再加 20%，因为调用者的金额会按目的地顺序先支付欠付通道，包括预算付费的通道；只有在记录与当前等级一致且每个欠付通道都有报价时才提供，审核会重新读取二者并用该金额试运行调用。完成卡在收据所在区块读取每个通道已投递的 nonce，并累加带 `callerFunded` 的 `ProtocolTierBroadcastSent` 事件以说明实际支付；其余部分已在同一调用中退回。仍路由 `getTierPushSpacingSec()` 的 Diamond 早于该规则，其通道不会被读取。在不是 VPFI 主网络或没有信使的网络上，通道列表为空，此时不提供任何步骤。副本是否已到达并在其他网络上生效，要在那个网络上读取，而不是在这里。此外，每个其他网络在副本超过其自身最长有效期（除非该网络另行设置，否则为 60 天）后便不再计入，因此副本可能早于消息所带的截止时间结束。

<a id="rewards-vpfi-sign"></a>

### 奖励：以签名代替授权

审核页在自己的区块读取 Permit2 的规范地址上是否有代码，以及钱包为 VPFI 代币授予 Permit2 的 ERC-20 `allowance`。只有当 Permit2 已部署且该 allowance 覆盖金额时，才提供“以签名代替授权”；否则 Advanced 会说明缺少的是哪一项。钱包为 VPFI 代币和恰好该金额签署 Permit2 的 `PermitTransferFrom`，spender 为 Diamond，nonce 为经 `nonceBitmap` 核实未用过的随机值，期限为最新区块之后 30 分钟。应用先带签名试运行 `depositVPFIToVaultWithPermit`，再发送；协议会拒绝针对任何其他代币的 permit。结果从该入口代替 `VaultDeposited` 发出的 `VPFIDepositedToVault`，以及代币转入金库的记录中测得。两条路径对 VPFI 计入等级的方式相同。

<a id="desk-markets"></a>

### Rate desk：市场与利率阶梯

市场列表来自索引的市场汇总：在未过期的公开 ERC-20 对 ERC-20 报价中，排除出售和冲抵载体后，按借出资产、抵押资产和期限的每种组合分组，按深度从大到小排列并设上限，同时给出每一方的数量和最优利率（出借方最低的 `interestRateBps`，借款方最高的 `interestRateBpsMax`）。这些数量包含有效的签名订单，Rate desk 将其与阶梯分开列出（下一节）；当某个市场的数量与其阶梯列出的数量不同时，阶梯会同时写明两者。阶梯带着 `excludeExpired`、`excludeSaleVehicles` 和 `excludeOffsetVehicles` 从索引读取该市场的公开报价，每页 50 笔，最多四页，若市场中还有更多会说明。出借方报价位于其最低利率，借款方请求位于其上限，即其利率与最高利率中较高者。每一档的未成交金额是各报价的上限金额减去已成交部分之和。应用还会排除并按原因计数：按应用自身时钟已过期的报价、索引仍返回的载体、与开立后已移动的贷款仓位绑定的报价（#3205）、没有未成交部分的报价，以及条款不同的行。中间利率是最优卖价与最优买价的平均值，精确到十分之一个基点；当最优买价等于或高于最优卖价时，阶梯会说明两侧重叠，其下方的撮合栏会给出一对可撮合的报价（见下文相应一节）。每笔报价都链接到它自己的页面，该页面从链上读取其状态和条款。

<a id="desk-signed-book"></a>

### Rate desk：市场的签名订单

列表读取索引中该市场的 `/signed-offers`，不带 `signer`，因此包含所有挂单方的订单：每侧价格最好的 100 行，并注明 `truncated`。每一行必须能重新序列化为标准格式，其 `orderHash` 必须等于根据订单重新计算的 EIP-712 结构哈希，必须写明该市场的代币和期限，其签名必须是 65 字节的 ECDSA 签名；其他任何行都计为无法读取。asks 按 `interestRateBps` 升序排列，bids 按 `interestRateBps` 与 `interestRateBpsMax` 中较大者降序排列，利率相同时保留报价簿的顺序。每个订单的状态在同一区块按与你自己的签名订单相同的规则读取，规则见下文。在同一区块，应用对每个挂单方和抵押资产读取一次 `freeHolding(signer, ERC20, stakeAsset, 0)`，并对每个仍可成交的订单，将其与成交剩余部分会提取的金额比较：出借人为上限减去已成交量，借款人为该剩余部分按订单自身比例所需的抵押品，向上取整。读取失败时注明未知，绝不显示为零。每个订单都单独与全部空闲余额比较，因此同一挂单方的两个订单可能都显示足额，而金库只够其中一个。他人签署的开放订单可以整单成交。审阅读取 `previewSignedOfferAccept(order, signature, acceptor)`，它返回这次成交将写入的报价的接受预览，以及订单哈希、出资资产、成交将从挂单方金库提取的出资额和该金库的空闲余额；它的拒绝（其中包括 `SignedOfferMakerShort`、`SignedOfferConsumed` 和 `SignedOfferNonceUsed`）会按名称说明，并阻止同意。条款签名以订单哈希作为其 `offerKey` 绑定，发送的是 `acceptSignedOffer(order, signature, terms, termsSignature)`，它在一笔交易中消耗整个订单、从挂单方金库写入报价并开立贷款。审阅还读取 `previewSignedOfferRiskBlocks(order, acceptor)`（#3577），它以 `previewOfferAcceptBlock` 的代码返回挂单方的限制、接受方的限制以及双方据以检查的交易对。挂单方的限制会被说明，并在不提供任何步骤的情况下阻止同意；接受方的限制会在签署任何内容之前，为返回的交易对打开风险步骤。若该读取失败（没有该功能的 Diamond 以 `FunctionDoesNotExist` 回退），审阅说明由 `acceptSignedOffer` 的试运行进行检查，那里的拒绝（`RiskTierTooLow`、`IlliquidPairNotConsented`、`MidTierPairNotAcknowledged`）仅在错误指向接受方时才为订单的交易对打开风险步骤。完成卡片查找 Diamond 针对该订单哈希的 `SignedOfferFilled`，并从中读取贷款。部分撮合的订单报告 `SignedOfferConsumed`，不会提供；你自己的订单也不会。 响应中的 `awaitingReplay` 统计重组后的重建从链上重新读取成交与取消期间索引暂扣的订单数（#3411）；大于零的数会随列表说明，不是非负整数的值会说明为未知。

<a id="desk-match"></a>

### Rate desk：撮合重叠的报价

撮合栏将阶梯上重叠的档位配对：最优买价及以下的出借报价，与最优卖价及以上的借款请求配对，并排除来自同一钱包的配对，以及利率区间不相交的配对：协议只在两个下限中较高者不高于两个上限中较低者时才撮合。若两侧重叠但没有区间相交，撮合栏会说明无法撮合。它在同一区块读取 `getPartialFillEnabled`、`getLoanInitiationFee`、`getLifMatcherFeeBps` 和 `getCapacityCurve(0)`，仅当开关为开启时，才以你的钱包同时作为 matcher 和 initiator，按价格从优到次读取最多 12 对的 `previewMatch(lenderOfferId, borrowerOfferId, matcher, initiator)`。第一对预览无错误的报价会连同预览给出的金额、利率（双方都接受的区间的中点）和所需抵押品一起提供；否则会说明价格最优一对的拒绝原因。分成以上限表示，即按 `getLoanInitiationFee` 的规则计算的该对报价期限的费用 × 撮合者份额，因为费用在借款人折扣和任何受邀减免之后收取，而预览不报告这些。分成支付到你的钱包，并由 `MatcherSliceSettled` 说明；无法交付的分成留在协议中，贷款仍会开立。若曲线的免费档位大于零，表示容量限制生效，一次撮合会计为发送者的一次成交。审核每个区块重新读取设置、预览和你的金库，并在打开钱包前对 `matchOffers` 进行试运行；任何数字变化都需要重新确认。之后，应用会查找以你的钱包为 matcher 的该对报价的 `OfferMatched`，并根据出借人金库中激励类别、以借出资产支付给你的钱包或金库的 `VaultOutflow` 记录来计量分成；报价退款或贷款金额属于其他类别，绝不会被计入。先成交的竞争撮合可能让某个报价剩余更少，因此实际开立的贷款和分成可能小于审核时的数字；完成卡片会说明实际结果。阶梯读取的是索引，因此链上已撮合的一对报价可能仍会在阶梯上停留几分钟。包含已连接钱包所发布报价的配对也会被排除，横栏会说明这一点：撮合这样的配对会让该钱包成为出借人或借款人，并把它自己的资金投入贷款。

<a id="offer-terms-wait"></a>

### 报价条款的最短存续时间

协议只有在报价或请求的条款自 `getOffer` 的 `termsSetAt` 起保持 `getMinTermsAgeSec()` 秒后才会成交(默认 5 秒,管理员设置,范围 1 至 60 秒;每次修改条款都会重新计时)。在此之前,`previewAccept` 报告 `TermsTooFresh`。审核随后在同一个区块读取报价的 `termsSetAt`、最短存续时间和区块时间,说明条款需要保持多久以及该区块时还剩多久,并且不显示任何同意或签名步骤。审核每个区块都会重新读取链上数据,因此拒绝会自行解除。如果无法读取这些数值,或在读取的区块时已无剩余时间,则保留普通拒绝,说明其将在几秒内解除。

<a id="desk-tape"></a>

### Rate desk：自己的报价、成交列表与成交利率图

您的报价是利率阶梯中创建者为您钱包的报价，每个都按索引的记录显示 `amountFilled` 与其上限金额的对比。成交列表读取索引的 `/loans/recent`，限定在该市场并带上 `excludeSaleVehicles`，取最新的 20 笔贷款，显示每笔贷款开立时的快照：`initRateBps` 和 `initPrincipal`，绝不使用会被部分还款和 `LoanExtended` 改写的当前 `interestRateBps` 或 `principal`。账本不能证实的金额显示为未确认。只有索引把贷款放入某个市场时（`marketDurationDays`，账本证实的约定期限），该贷款才属于这个市场；该代币对中未归入市场的贷款只计数，绝不猜测其期限，未限定在该市场的应答会被拒绝。图表读取 `/loans/rate-candles`：7 天按 1 小时分段，30 天按 4 小时分段，90 天和全部时间按天分段。每一段包含第一笔、最高、最低和最后一笔约定利率、贷款笔数，以及对金额已确认的贷款累加的出借金额，其余的单独计数。只返回有贷款的分段。线条只连接相邻的分段，因此空的分段保持空白；当索引只扫描了最新的贷款时，图表会说明最早的分段没有画出。虚线参考是由利率阶梯推算的中间利率；不显示任何涨跌数字。

<a id="desk-history"></a>

### 利率台：进行中贷款与历史记录

进行中贷款是你自己的仓位读取（“仓位”页面背后的 `LoanSummary` 行，含每笔贷款的健康因子以及你的仓位 NFT 所持一方）中，两端均为 ERC-20 代币且与市场的代币和期限一致的行。它们从不从索引读取；读取未完成时会提示可能缺少某笔贷款。历史通过 `scope=desk` 读取索引的 `/loans/by-participant`：出借资产与抵押品均为 ERC-20 的贷款，不含出借人出售时开出的记账贷款，数据来自记录谁持有过哪一方的只追加记录（在发起时及每次仓位转移时写入，从不删除）。行按最近参与排序；读取方请求 21 行，只有第 21 行返回时，才从第 20 行的参与时间和贷款 ID 提供更早的一页，因此恰好止于边界的一页不会提供任何内容。每行都会再次按利率台范围校验，被拒绝的行会计数而不是丢弃。状态为索引的记录（`active`、`repaid`、`defaulted`、`liquidated`、`settled`、`internal_matched`、`fallback_pending` 或未知），贷款页面读取链上数据。

<a id="desk-ticket"></a>

### 利率台：下单票

下单票通过 `createOffer` 在当前市场发布：出借资产、抵押资产和 `durationDays` 来自市场，下单票提供方向（`offerType`）、以全额作为 `amountMax`，部分成交或立即成交或取消时 `amount` 为单笔最小成交额，全部或不成交时为全额（`LibOfferMatch` 将每笔撮合限定在 `amount` 与剩余额之间，因此单一金额总是整笔成交）、`collateralAmount`、单一利率（`interestRateBpsMax` 等于 `interestRateBps`）（确切利率：`LibOfferMatch` 要求两个利率区间重叠，因此票据只与区间包含该利率的一方撮合）、到期时间和 `fillMode`（部分成交、全部或不成交、立即成交或取消；最后一种需要有限的到期时间）。其余为引导流程的默认值，并写在下单票上：`useFullTermInterest` true、`allowsPartialRepay` false、`periodicInterestCadence` 0、无抵押品区间（`collateralFloor` 等于抵押品）、无费用费率表、无价格保护。打开审核时，`expiresAt` 由最新区块的时间戳确定；永不过期的报价为 0。金额按代币精度读取，绝不四舍五入；小数位多于代币精度会阻止下单票。第一个阻碍按固定顺序报告：钱包、网络、市场、读取（`readPostFormInputs`、两种代币的精度与现行条款）、期限对照 `maxDurationDays`，然后是金额、抵押品、利率（年化最高 100%）和成交方式。费用使用列示的贷款发起费和金库分成；费用折扣只会降低它们。审核即引导流程自己的发布审核，并先接受条款。签名模式下，下单票改为签署订单（见下一节）。

<a id="desk-sign"></a>

### 利率台：签署新订单

签名模式下，下单票用发布报价所发送的同一组 `createParams` 构建 `SignedOffer`，采用索引存储的格式（地址小写，数字为十进制文本），`creatorFull` 为 false，随机 128 位 `nonce`，`deadline` 等于 `expiresAt`。它只签署由金库支持的 `acceptSignedOffer` 能一次成交的订单：两侧均为 ERC-20，`fillMode` 为全部或无且 `amount` 等于 `amountMax`、抵押金额唯一（否则撮合器可能分片成交），无费率表、无价格保护；`expiresAt` 为 0 会被拒绝。订单和 nonce 在打开审核时固定，回执与签名读取的是同一订单。审核从协议读取最新区块和 `freeHolding(signer, ERC20, stakeAsset, 0)`；相对所需金额的不足会被说明，但从不阻止。钱包在域 `Vaipakam SignedOffer`、版本 `1`、本链 ID 和 Diamond 下签署 EIP-712 类型化数据。随后应用把 `{chainId, order, signature}` POST 到索引的 `/signed-offers`：201 为已上架，200 为此前已上架（两者都须返回该订单的哈希），带 `error` 代码的 4xx 为拒绝，其他任何情况或无回复为未知。上架或被拒会丢弃签名；回复未知时签名保留在应用内存中以便重发（不在浏览器存储中，刷新页面即丢失）。

<a id="desk-signed"></a>

### 利率台：签名订单与链上取消

列表读取该市场索引的 `/signed-offers`，并把 `signer` 设为你的钱包（每侧最多 500 行，并说明 `truncated`），因此其他挂单者的深度无法把你的订单挤出列表。每一行都必须能重新序列化为 31 个字段的规范传输格式，其 `orderHash` 必须等于根据订单重新计算的 EIP-712 结构哈希，并且必须指向你的钱包以及该市场的代币和期限；其他行都计为无法读取。报价簿只提供它认为有效且未过期的订单，并可能在两个方向上落后于链，因此每个订单的状态都在同一个区块读取：`signedOfferFilledAmount(orderHash)` 达到订单上限（`amountMax`，为零时为 `amount`）即为已使用（直接成交与 `cancelSignedOffer` 都写入上限），否则 `isSignedOfferNonceUsed(signer, nonce)` 为 nonce 已取消，否则当区块时间超过非零的 `expiresAt` 与 `deadline` 中较早者时为已过期，该数值大于零时为部分成交（撮合取走了一部分，其余仍可成交、可取消），其余为有效。取消单个订单发送 `cancelSignedOffer(order)`（仅签名者可调用）；按 nonce 取消发送 `invalidateSignedOfferNonce(nonce)`，在列出的有效订单中有两个或以上共用该 nonce 时提供，并在所有市场停止该钱包用该 nonce 签署的每个订单。协议暂停期间两者都会被拒绝。审核读取各订单状态和暂停状态，然后从你的钱包运行协议自身的试运行。成交本会扣取的金额：出借方为 `amountMax`（为零时为 `amount`），借款方为 `collateralAmountMax`（或 `collateralAmount`）。对部分成交的订单，审核会说明已成交的部分，以及其余部分仍可能扣取的金额：上限以下剩余的本金，或对借款方而言按订单自身比例对应的抵押品，向上取整。结果从交易自身由 Diamond 发出的 `SignedOfferCancelled` 或 `SignedOfferNonceBurned` 日志中读取，并按订单哈希或 nonce 以及你的钱包匹配。 在这个限于签名人的读取中，索引会以 `replayPending: true` 列出这些暂扣订单；该行说明在重新核对结束前订单不在共享簿中，而其状态仍来自上述链上读取；只有在最新状态仍可成交时，才补充说明签名仍可成交并继续提供取消。

<a id="console-source"></a>

### 协议控制台：快照还是链上

控制台读取索引器的 `GET /config/:chainId`。只有当 `available` 为真、`stale` 为假、`updatedAt` 已设置且按设备时钟不超过 86,400 秒（允许超前最多 300 秒），并且存在 `values` 且没有 `bundleUnreported` 时，才使用快照。否则在最新区块读取：`getProtocolConfigBundle`（仅当该区块上其选择器的 `facetAddress` 等于本构建部署记录所列的 `configFacet` 时才带名称）、共享设置读取器的每个单值 getter，以及价格守卫的 getter。低于快照 `sourceBlock` 或 `staleAtBlock` 的区块视为失败。`unreported` 中的键列为未应答。全局暂停是在同一区块读取的 `paused()` 和 `pausedUntil()`；下一次自动暂停由 `autoPauseAvailableAt` 和 `autoPauseDurationSeconds` 得出。不含 `unreported` 的快照不会被使用。当 `getPauseIntervals` 的最后一个区间仍开放（结束值为 2^64−1）时，暂停视为管理暂停，此时同一区块的 `escapeOpensAt()` 给出逃生通道开启的时间。

<a id="console-switches"></a>

### 协议控制台：读取哪些开关

从设置中读取：`partialFillEnabled`、`lenderIntentEnabled` 和 `periodicInterestEnabled`（1a 类），`autoExtendEnabled` 和 `autoRefinanceEnabled`（1b 类），以及 `keepersPaused`（4 类）。本版本只列名称、不读取的有：完整费用费率、求解器容量限制、内部撮合清算与折价清算、抵押品出售挂单、守护者奖励、风险访问门槛、费用折扣价格来源、奖励托管切换以及奖励领取期限。数值来自有效值 getter，因此治理未设置之处适用默认值；为零的利率模型、地址、符号或 id 写作未设置，为零的尘埃下限写作关闭，空的宽限期表写作内置默认值，为零的 `autoPauseAvailableAt` 写作从未。索引无法感知其变更的设置，在从快照显示时会加注。

<a id="recover-adopt"></a>

### 找回：认领如何被检查和签名

数额为 `untrackedHolding(user, asset, tokenId)`（ERC-20 用代币 0），与 `vaultBannedSource`、钱包自身的筛查、其保护模式、`paused()`、`getSanctionsOracle()`、`adoptionAckTextHash()` 和 `adoptionNonce` 在同一区块读取。标准以合约通过 ERC-165 声明的为准。钱包在域 `Vaipakam Vault Adoption`、版本 `1` 上签署 EIP-712 类型化数据：`AdoptionAcknowledgment(user, asset, kind, tokenId, declaredSource, amount, nonce, deadline, ackTextHash)`，其中 `ackTextHash` 是声明原文字节的 keccak-256；若协议绑定的是另一个哈希，应用不会请求签名。随后 `adoptUntracked` 依次检查：调用者的制裁筛查、钱包未被替换而退役、截止时间、签名能恢复为调用者（因此合约账户不能认领）、存在金库、数量不超过未计入数额，以及申报来源的筛查——未设置筛查或筛查无法应答时拒绝。被标记的来源不会回滚，而是发出 `VaultBannedFromAdoption` 并设置 `vaultBannedSource`；否则由 `UntrackedAdopted` 记录记入。完成卡片从收据中的这些事件读取结果。

<a id="recover-disown"></a>

### 找回：放弃如何被记录

`disownUntracked(kind, asset, tokenId)` 只需要一个金库和大于零的未计入数额。它没有暂停检查、制裁筛查或管理者检查，因此被替换的钱包和被禁止的金库也能使用，且不需要签名。它发出 `UntrackedDisowned(account, asset, tokenId, observedAmount, blockNumber)`，完成卡片从收据中的该事件读取记录的数额。

<a id="analytics-figures"></a>

### 数据分析：数据如何读取

页面取最新区块，并在该区块号读取每个 Diamond 视图：`getProtocolStats`、`getProtocolTVL`、`getProtocolHealth`、`getGlobalCounts`（已发布报价为 `totalOffersCreated`）、`getLifetimeLendingAssets` 及每个资产的 `getLifetimeLendingTotals`，以及 `getNumeraireSymbol`；部署的首个区块来自部署记录。每组单独确定，因此读取失败的视图会在原位说明。页面在同一区块用 `getNumeraireValue(asset, amount, false)` 对每个资产的累计本金和利息估值，这与协议总额使用的取整一致，因此估值部分相加等于 `totalVolumeLentNumeraire` 和 `totalInterestPaidNumeraire`；估值回退的资产会被列为未计入。页面不显示 `defaultRateBps`：其计数器 `terminalBadOrSettledCount` 在贷款进入 Defaulted 或 Settled 时增加，而正常还款后完成领取也会进入 Settled，因此它无法区分违约与正常结束。`getProtocolTVL` 的第三个值是以 NFT 为抵押的未结贷款数量，不是价值。利息为 `lifetimeInterestPaid`，随借款人每次付款写入；出借人回收抵押品不计入其中。

<a id="analytics-fees"></a>

### 数据分析：费用与托管如何读取

费率为 `getTreasuryFeeBps` 和 `getLoanInitiationFee`。费用数据为 `getTreasuryMetrics`：自开始以来的总额是 `feeLedgerTotal`，一天和一周的数据从费用账本末尾最多扫描 `MAX_FEE_EVENTS_ITER`（10,000）条记录，超过后即为下限。每条账本记录按尽力而为规则记载费用计提时的参考货币价值，无法估值时为 0。所显示的国库为 `getTreasury`，即当前金库代码指定的地址。从金库收取的费用会付给该金库自身代码指定的国库，而每当有费用到达 Diamond，`recordTreasuryAccrual` 都会记入 `treasuryBalances`，因此固定在旧代码上的金库或早先的配置，无论 `getTreasury` 显示什么，都可能在那里留下持有的费用。所以页面始终显示 `getTreasuryMetrics` 的持有数额，仅对未结贷款的资产求和，并附上 `getTreasuryConvertConfig` 的最近一次兑换和目标。与部署记录不一致的国库会被标出。

<a id="analytics-vpfi"></a>

### 数据分析：VPFI 信息如何读取

代币为 Diamond 的 `getVPFIToken`，主网络为其 `isCanonicalVpfiChain`，均在页面的区块读取；零地址代币视为未设置。页面从代币读取 `name`、`symbol`、`decimals`、`totalSupply`、`owner` 和 `paused`，在主网络还读取 `cap`、`INITIAL_MINT` 和 `minter`；可铸造量为 `cap` 减去 `totalSupply`，不会低于零。`mint` 只对 `minter` 开放，`setMinter` 只对 `owner` 开放，因此只有当 `owner` 是部署的 `timelock` 时，更换铸造者才需等待时间锁。跨链代币是销毁与铸造的镜像代币，其供应量为主网络资金池为其锁定的数量。地址列表为每个受支持网络在部署记录中的 `vpfiToken`，记录中没有 `vpfiMirror` 的标为主网络。与记录不一致的代币，或不等于 230,000,000 VPFI 的 `cap`，会被标出。
