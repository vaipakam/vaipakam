import assert from 'node:assert/strict'
import { hashTypedData } from 'viem'
import { offerPostCommitment, offerStake, signatureProofTypedData } from '@vaipakam/lib/offerPostCommitment'
import { acceptTypedData } from '@vaipakam/lib/acceptCommitment'
import { reserveCommitment, lendingBalanceCommitment, NO_RENEWAL } from '@vaipakam/lib/vaultFundingCommitment'
import vectors from '../tests/fixtures/wave10.json' with { type: 'json' }

// Reconstruct the typed data from actual call arguments, independently of
// the message included with each example. Keep the same check on regenerated data.
for (const c of vectors.calls) {
  const x = vectors.signing.find((s) => s.name === c.name)
  if (!x || x.primaryType === 'PermitWitnessTransferFrom') continue
  const { chainId, verifyingContract } = x.domain
  const a = JSON.parse(JSON.stringify(c.args), (_, v) => (typeof v === 'string' && /^\d+$/.test(v) ? BigInt(v) : v))
  const w = a.proof
  let typed
  switch (c.function) {
    case 'createOffer':
      typed = signatureProofTypedData(
        offerPostCommitment(a.params, offerStake(a.params, { rentalBufferBps: 500 }), w),
        chainId,
        verifyingContract,
      )
      break
    case 'acceptOffer':
      typed = acceptTypedData(a.terms, chainId, verifyingContract)
      break
    case 'addLendingBalance':
      assert.deepEqual([a.renewCeiling, a.renewInterest, a.renewUntil], [0n, false, 0n])
      typed = signatureProofTypedData(
        lendingBalanceCommitment(
          { ...a, renewal: NO_RENEWAL },
          w,
        ),
        chainId,
        verifyingContract,
      )
      break
    case 'fundBorrowingReserve':
      typed = signatureProofTypedData(
        reserveCommitment({ ...a, asset: x.message.setAsideAsset }, w),
        chainId,
        verifyingContract,
      )
      break
    default:
      continue
  }
  assert.equal(hashTypedData(typed), x.digest, c.name)
  console.log('Confirmed shared builder', c.name)
}
