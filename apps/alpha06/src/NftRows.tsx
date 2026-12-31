import { Handover } from './Handover.tsx'
import { useTransactionText } from './transactionContext.ts'
import type { Address, EIP1193Provider } from 'viem'
import { useEffect, useState } from 'react'
import { useDisplayText } from './displayContext.ts'
import { ManageItem } from './ItemPosition.tsx'
import { useRentalText } from './rentalCopy.ts'
import { useWalletProvider } from './walletContext.ts'
import { clients, diamond, portfolioAbi } from './protocol.ts'
import { visibleUnits, type NftHolding, type NftDetail } from './nftUnits.ts'

async function readPageUnits(
  rows: NftHolding[], blockNumber: bigint, account: Address, provider: EIP1193Provider,
) {
  return visibleUnits(rows, async (ids) => {
    const { client, guard } = clients(provider, account)
    await guard()
    const contracts = ids.map((id) => ({
      address: diamond, abi: portfolioAbi, functionName: 'getLoanDetails', args: [id],
    }))
    const values = contracts.length === 1
      ? [await client.readContract({ ...contracts[0], blockNumber })]
      : (await client.multicall({ contracts, blockNumber })).map((r) => r.result)
    await guard()
    return values as (NftDetail | undefined)[]
  })
}

export function NftRows({ rows, blockNumber, account }: {
  rows: NftHolding[]
  blockNumber: bigint
  account: Address
}) {
  const t = useDisplayText()
  const rental = useRentalText()
  const tx = useTransactionText()
  const provider = useWalletProvider()
  const [loaded, setLoaded] = useState<{
    rows: NftHolding[]
    blockNumber: bigint
    account: Address
    provider: EIP1193Provider
    values: (bigint | undefined)[]
  }>()
  useEffect(() => {
    if (!provider || !rows.some(row => row.standard === 2)) return
    let live = true
    void readPageUnits(rows, blockNumber, account, provider).then(values => {
      if (live) setLoaded({ rows, blockNumber, account, provider, values })
    })
    return () => { live = false }
  }, [rows, blockNumber, account, provider])
  const values = loaded?.rows === rows && loaded.blockNumber === blockNumber &&
    loaded.account === account && loaded.provider === provider ? loaded.values : undefined

  return rows.map((row, i) => {
    const quantity = row.standard === 1 ? 1n : values?.[i]
    const loading = provider && row.standard === 2 && !values
    return (
      <article key={account + row.id + String(row.borrower)} className="accountRow">
        <strong>
          {row.rent ? rental(row.borrower ? 'renting' : 'out') :
            t('NFT collateral') + ' · ' + t(row.borrower ? 'Borrowing' : 'Lending')}
        </strong>
        <div className="rowFacts">
          <span>#{row.id} · {t(['Active','Repaid','Defaulted','Settled'][row.status] ?? 'Check position')}</span>
          <small>
            {t('Token ID')} <bdi>{String(row.itemId)}</bdi> · <bdi>{row.contract.slice(0,8)}…{row.contract.slice(-6)}</bdi>
          </small>
          <small className="nftRowUnits" aria-busy={!!loading}>
            {row.standard === 1 ? 'ERC-721 · ' : row.standard === 2 ? 'ERC-1155 · ' : ''}
            {t('Quantity')} <bdi>{loading ? '…' : quantity?.toString() ?? tx('Unavailable')}</bdi>
          </small>
          {row.borrower && row.status === 0 && <Handover key={account + row.id} account={account} id={row.id} unique={!row.rent && row.standard === 1}/>}
        </div>
        <div className="rowControls"><ManageItem id={row.id} borrower={row.borrower} account={account} /></div>
      </article>
    )
  })
}
