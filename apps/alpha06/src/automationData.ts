import { askAsCloseOut } from '@vaipakam/lib/closeOutPreview'
import { reserveArgs, reserveCommitment } from '@vaipakam/lib/vaultFundingCommitment'
import { signCommitment } from './vaultCommitment.ts'
import {networkId} from './chains.ts'
import settings from '@vaipakam/contracts/abis/AutoLifecycleSettingsFacet.json'
import lifecycle from '@vaipakam/contracts/abis/AutoLifecycleFacet.json'
import borrowing from '@vaipakam/contracts/abis/BorrowingFacet.json'
import instructions from '@vaipakam/contracts/abis/StandingInstructionFacet.json'
import plan from '@vaipakam/contracts/abis/StandingInstructionPlanFacet.json'
import loans from '@vaipakam/contracts/abis/LoanFacet.json'
import clock from '@vaipakam/contracts/abis/LoanClockFacet.json'
import deployments from '@vaipakam/contracts/deployments.json'
import { parseAbi, erc20Abi, erc721Abi, isAddressEqual, type Abi, type Address, type EIP1193Provider } from 'viem'
import { assets, pairs } from './model.ts'
import { clients, diamond, sender, type Position, type Progress, type LiveLoan } from './protocol.ts'
import { cushion } from './rules.ts'
import type { Rules, Bounds, Caps } from './rules.ts'
const abi = [
  ...parseAbi(['function paused() view returns (bool)', 'function getAutoExtendEnabled() view returns (bool)']),
  ...settings,
  ...lifecycle,
  ...borrowing,
  ...instructions,
  ...plan,
  ...loans,
  ...clock,
] as Abi
type Group = {
  owner: Address
  countedLoans: bigint[]
  exitPendingAt: bigint
  settingsVersion: bigint
  instructions: Rules
  extendCapsPendingAt: bigint
  extendCapsPending: Caps
}
type Reserve = {
  paymentAsset: Address
  collateralAsset: Address
  paymentReserve: bigint
  collateralReserve: bigint
  accountSkipNow: number
  paymentsNow: unknown[]
  topUpsNow?: unknown[]
  paymentSkipsNow: unknown[]
  topUpSkipsNow?: unknown[]
}
export type Source = { account: Address; provider: EIP1193Provider; groupId: bigint } | Position
export async function snapshot(source: Source) {
  const { account, provider } = source,
    { client, guard } = clients(provider, account)
  await guard()
  const block = await client.getBlock({ blockTag: 'latest' }),
    blockNumber = block.number
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, functionName, args, blockNumber }) as Promise<T>
  const p = 'id' in source ? source : undefined,
    id = BigInt(p?.id ?? 0)
  const b = 'groupId' in source ? source.groupId : await read<bigint>('borrowingOf', id)
  const borrower = p?.borrower ?? true
  const [paused, automated, group, reserve, config, term] = await Promise.all([
    read<boolean>('paused').catch(() => undefined),
    read<boolean>('getAutoExtendEnabled').catch(() => undefined),
    b ? read<Group>('getBorrowing', b) : undefined,
    b && borrower ? read<Reserve>('getBorrowingReserve', b, account) : undefined,
    read<Bounds>('getStandingInstructionConfig'),
    b ? read<[number, boolean]>('getTermAfterContinuing', b) : ([30, true] as const),
  ])
  if (reserve && group?.instructions.topUpTriggerHf) {
    const [plan] = await askAsCloseOut({client, diamond, blockNumber}, [{id:b, kind:'TopUpPlan'}]).catch(() => [])
    if (plan?.ok && plan.view === 'previewCollateralTopUp' && Array.isArray(plan.value) &&
        plan.value.length === 2 && plan.value.every(Array.isArray)) {
      ;[reserve.topUpsNow,reserve.topUpSkipsNow] = plan.value
    }
  }
  const pair = reserve
    ? pairs.find(
        (x) =>
          isAddressEqual(assets[x.coin], reserve.paymentAsset) &&
          isAddressEqual(assets[x.pledge], reserve.collateralAsset),
      )
    : p?.pair
  if (
    !pair ||
    (group && borrower && (!isAddressEqual(group.owner, account) || (p && !group.countedLoans.includes(id))))
  )
    throw Error()
  const tokens = [assets[pair.coin], assets[pair.pledge]]
  const funds = await Promise.all(
    (borrower ? tokens : []).map(async (address) => {
      const [balance, allowance] = await Promise.all([
        client.readContract({ address, abi: erc20Abi, functionName: 'balanceOf', args: [account], blockNumber }),
        client.readContract({
          address,
          abi: erc20Abi,
          functionName: 'allowance',
          args: [account, diamond],
          blockNumber,
        }),
      ])
      return { balance, allowance }
    }),
  )
  async function active() {
    const l = await read<
      LiveLoan & { borrower: Address; principalLiquidity: number; collateralLiquidity: number; periodicInterestCadence: number }
    >('getLoanDetails', id)
    if (
      !pair ||
      l.status !== 0 ||
      l.id !== id ||
      l.assetType ||
      l.collateralAssetType ||
      !isAddressEqual(l.principalAsset, tokens[0]) ||
      !isAddressEqual(l.collateralAsset, tokens[1])
    )
      throw Error()
    const [owner, bc, lc, deadlines, window, bound, funding, preview] = await Promise.all([
      client.readContract({
        address: deployments[networkId].positionNFT as Address,
        abi: erc721Abi,
        functionName: 'ownerOf',
        args: [borrower ? l.borrowerTokenId : l.lenderTokenId],
        blockNumber,
      }),
      read<Caps>('getAutoExtendBorrowerCaps', id),
      read<Caps>('getAutoExtendLenderCaps', id),
      read<bigint[]>('getLoanDeadlines', id),
      read<[bigint, bigint, Address]>('getAutoExtendWindow', id).catch(() => undefined),
      read<bigint>('getAutoExtendLendUntil', id),
      borrower ? read<[Address, bigint, bigint, bigint, bigint, bigint]>('getExtendFunding', id, account) : undefined,
      read<[number, bigint, string]>('previewExtension', id, account).catch(() => undefined),
    ])
    if (!isAddressEqual(owner, account)) throw Error()
    return { l, bc, lc, due: deadlines[2], window, bound, funding, preview }
  }
  async function scenario() {
    if (!group?.instructions.topUpTriggerHf || !reserve || !p || group.countedLoans.length > 32) return
    const members = await Promise.all(group.countedLoans.map((n) => read<LiveLoan>('getLoanDetails', n)))
    if (members.some((m) => m.status !== 0 || m.collateralAssetType || !isAddressEqual(m.collateralAsset, tokens[1])))
      return
    return cushion(
      members.map((m) => m.collateralAmount),
      group.instructions,
      reserve.collateralReserve,
    )
  }
  return {
    cushion: await scenario().catch(() => undefined),
    source,
    paused,
    automated,
    group,
    reserve,
    b,
    config,
    term,
    borrower,
    pair,
    tokens,
    funds,
    id,
    loan: p ? await active() : undefined,
    blockNumber,
    time: block.timestamp,
  }
}
export type State = Awaited<ReturnType<typeof snapshot>>
// Reserve calldata is built once, after the owner has signed the reviewed amount.
export type Change =
  | { name: 'fundBorrowingReserve'; label: string; deposit: { kind: number; amount: bigint } }
  | { name: string; label: string; args: unknown[]; token?: Address; deposit?: never }
function fingerprint(s: State) {
  const { loan, group, b, config, term, reserve } = s
  return JSON.stringify(
    [
      b,
      s.paused,
      s.automated,
      group,
      config,
      term,
      s.cushion,
      reserve?.paymentReserve,
      reserve?.collateralReserve,
      loan?.l,
      loan?.due,
      loan?.lc,
      loan?.bc,
      loan?.bound,
      loan?.window,
    ],
    (_, v) => (typeof v === 'bigint' ? String(v) : v),
  )
}
export async function submit(s: State, c: Change, progress: Progress) {
  const { account, provider } = s.source
  const send = sender(account, provider, progress, false, undefined, abi)
  async function check() {
    const next = await snapshot(s.source)
    if (fingerprint(next) !== fingerprint(s)) throw Error()
    return next
  }
  let next = await check()
  if (c.deposit) {
    const { kind, amount } = c.deposit,
      { balance, allowance } = next.funds[kind]
    if (balance < amount || allowance !== s.funds[kind].allowance) throw Error()
    if (!allowance) {
      await send('approve', [diamond, amount], s.tokens[kind])
      next = await check()
      const updated = next.funds[kind]
      if (updated.balance < amount || updated.allowance !== amount) throw Error()
    } else if (allowance !== amount) throw Error()
    // The reserve's owner signs which tokens join which reserve. The call is
    // built from what was signed, never from the caller's own arguments.
    const fund = { asset: s.tokens[kind], amount, kind, borrowingId: s.b, loanId: s.b ? 0n : s.id }
    const proof = await signCommitment(
      clients(provider, account),
      diamond,
      next.time + 600n,
      (window) => reserveCommitment(fund, window),
      () => progress('Sign the reserve terms in your wallet'),
    )
    const latest = await check()
    if (latest.funds[kind].allowance !== amount || latest.funds[kind].balance < amount) throw Error('Reserve funding changed. Review again.')
    return send('fundBorrowingReserve', [...reserveArgs(fund), proof])
  }
  return send(c.name, c.args, c.token)
}

// Offer this only for the two parts returned by the just-confirmed route.
// Never move a loan out of a different borrowing or into configured automation.
export async function groupMixed(
  key: Pick<Position, 'account' | 'provider' | 'pair'>,
  parts: { direct: bigint; auto: bigint; group: bigint },
  progress: Progress,
) {
  const { direct, auto, group } = parts
  const position = (id: bigint) => ({ ...key, id: Number(id), borrower: true })
  const [a, d] = await Promise.all([snapshot(position(auto)), snapshot(position(direct))])
  const g = a.group
  const { client } = clients(key.provider, key.account)
  const pending = await Promise.all(
    [direct, auto].map((id) =>
      client.readContract({ address: diamond, abi, functionName: 'getPendingGather', args: [id] }) as Promise<{
        borrowingId: bigint
      }>,
    ),
  )
  if (
    !g ||
    !a.reserve ||
    !group ||
    a.b !== group ||
    d.b ||
    g.settingsVersion !== 0n ||
    g.exitPendingAt ||
    pending.some((p) => p.borrowingId !== 0n) ||
    g.extendCapsPendingAt ||
    g.countedLoans.length !== 1 ||
    g.countedLoans[0] !== auto ||
    a.reserve.paymentReserve ||
    a.reserve.collateralReserve ||
    a.pair.id !== key.pair.id ||
    a.loan?.due !== d.loan?.due
  )
    throw Error('Loan settings changed. Check both loans in Portfolio.')
  await sender(key.account, key.provider, progress)('gather', [group, direct], diamond, abi)
  const state = await snapshot(position(auto))
  const members = state.group?.countedLoans
  return state.b === group && members?.length === 2 && members.includes(auto) && members.includes(direct)
}
