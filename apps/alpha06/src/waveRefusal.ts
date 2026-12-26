import { extractRevertName, extractRevertSelector } from '@vaipakam/lib/revertData'
import { toFunctionSelector } from 'viem'
import vault from '@vaipakam/contracts/abis/VaultCommitments.json' with { type: 'json' }

const errors = new Map<string, string>(
  vault
    .filter((x) => x.type === 'error')
    .map((x) => [toFunctionSelector(x.name + '(' + x.inputs.map((i) => i.type).join(',') + ')'), x.name!]),
)
errors.set(toFunctionSelector('OfferTermsMismatch(uint8)'), 'OfferTermsMismatch')
errors.set(toFunctionSelector('OpeningStampBelowBound(uint256,uint256,uint256,uint256)'), 'OpeningStampBelowBound')
errors.set(toFunctionSelector('SignedOfferTakerNotListed(address,bytes32)'), 'SignedOfferTakerNotListed')
errors.set(toFunctionSelector('BasketOfferNeedsBasketAccept(uint256)'), 'BasketOfferNeedsBasketAccept')

export function refusal(error: unknown) {
  const name = errors.get(extractRevertSelector(error) ?? '') ?? extractRevertName(error)
  switch (name) {
    case 'OfferTermsMismatch':
      return 'The signed terms no longer match. The repayment term can change before funding. Close this review and check the order again.'
    case 'CommitmentExpired':
      return 'The vault authorization expired. A new review and signature are required.'
    case 'CommitmentUsedAlready':
      return 'This vault authorization was already used or revoked.'
    case 'CommitmentNotFree':
      return 'The vault has insufficient available funds for this authorization.'
    case 'CommitmentPullShort':
      return 'The vault received less than the authorized amount.'
    case 'CommitmentNotProven':
      return 'The vault could not verify the owner’s authorization.'
    case 'OpeningStampBelowBound':
      return 'The liquidation threshold or discount changed beyond your limits. The loan did not open.'
    case 'SignedOfferTakerNotListed':
      return 'This wallet is outside the offer’s eligible list.'
    case 'BasketOfferNeedsBasketAccept':
      return 'This offer requires multiple collateral assets and cannot be filled here.'
    default:
      if (name?.startsWith('Commitment')) return 'The vault refused the authorization for these terms.'
  }
}
