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

import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis'
import errorRaisers from '@vaipakam/contracts/error-raisers.json' with { type: 'json' }
import { toFunctionSelector, zeroAddress, zeroHash } from 'viem'
import { predictVaultAddress } from '@vaipakam/lib/offerPostCommitment'
import { versionedSteps, serviceSteps } from '../src/vaultVersion.ts'
import { verifyVault, walletUnits } from '../src/vaultDestination.ts'

const owner = '0x1111111111111111111111111111111111111111'
const target = predictVaultAddress(zeroAddress, owner, zeroHash)
const record = { diamond: zeroAddress, vaultProxyInitCodeHash: zeroHash }
verifyVault(84532, zeroAddress, owner, target, record)
assert.throws(() => verifyVault(84532, zeroAddress, owner, owner, record))
assert.throws(() => verifyVault(1, zeroAddress, owner, owner, { diamond: zeroAddress }))
assert.equal(walletUnits(5n, 2n, false), 3n)
assert.equal(walletUnits(5n, 2n, true), 5n)
assert.equal(walletUnits(1n, 1n, false), 0n)
assert.equal(walletUnits(1n, 1n, true), 1n)

const writes = new Map(DIAMOND_ABI_VIEM
  .filter(f => f.type === 'function' && !['view','pure'].includes(f.stateMutability))
  .map(f => [toFunctionSelector(f), f.name]))
const selectors = errorRaisers.raisers[toFunctionSelector('function SettingsChanged(address,uint256,uint256)')]
const checked = new Set(selectors.map(s => writes.get(s.slice(-11, -1)))
  .filter(n => n && n !== 'nameSettingsVersion' && !n.startsWith('onERC')))
for (const name of serviceSteps) assert.ok(versionedSteps.has(name))
// Signed, internal, or not exposed in Alpha06. Classify every new settings-sensitive entry.
const other = [
  'acceptBasketOffer',
  'acceptOffer',
  'acceptOfferInternal',
  'acceptOfferWithPermit',
  'acceptSignedBasketOffer',
  'acceptSignedOffer',
  'acceptSignedOfferWithPermit',
  'acceptStoredInternal',
  'addBasketCollateral',
  'addBasketCollateralFromVault',
  'addCollateralFromVaultFor',
  'addRateAuctionCollateral',
  'adoptUntracked',
  'agreeLoanChange',
  'bidRateAuction',
  'createBasketOffer',
  'createCollectionOffer',
  'createCollectionParent',
  'createCollectionSlice',
  'createOfferInternal',
  'createSignedBasketOfferVault',
  'createSignedCollectionSlice',
  'createSignedOfferVault',
  'createSignedOfferWallet',
  'createTakeoverOffer',
  'creditNftArrival',
  'depositVPFIToVault',
  'depositVPFIToVaultWithPermit',
  'fillBasketSlot',
  'fillCollectionOffer',
  'fillInstant',
  'fillSignedCollectionOffer',
  'improveRateAuctionBid',
  'matchBasketOffers',
  'matchBasketSlot',
  'matchCollectionOffer',
  'matchCoreInternal',
  'matchCoreValues',
  'matchSignedOffer',
  'openRateAuction',
  'recordVaultDepositERC20',
  'runSafetyAddCollateral',
  'settleAuctionBid',
  'settleRateAuction',
  'takeBasketCollateralIn',
  'takeSignedMatchSlice',
  'vaultDepositERC20',
  'verifyAndBindAccept',
  'verifyAndBindBasketAccept',
]
assert.deepEqual(checked, new Set([...versionedSteps, ...other]))

import { nftSendData } from '@vaipakam/lib/offerPostCommitment'
const send = vectors.calls.find(c => c.name === 'NFT post by a send: 2 the post')
const prepared = JSON.parse(JSON.stringify(send.args), (_, v) =>
  typeof v === 'string' && /^\d+$/.test(v) ? BigInt(v) : v)
const post = offerPostCommitment(prepared.params, offerStake(prepared.params), prepared.proof)
assert.equal(nftSendData(post, 0n), vectors.nftSend.dataVersion0)
assert.equal(nftSendData(post, 7n), vectors.nftSend.dataVersion7)
assert.equal(nftSendData(null, 0n), vectors.nftSend.plainAddVersion0)
assert.equal(nftSendData(null, 7n), vectors.nftSend.plainAddVersion7)
