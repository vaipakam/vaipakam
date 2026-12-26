import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }
const now = Date.parse('2026-12-23T12:00:00Z'),
  m = deployments[84532].testnetMocks
const offers = [7, 10, 7, 14, 6].map((days, i) => ({
  chainId: 84532,
  offerId: i + 1,
  creator: '0x' + String(i + 1).repeat(40),
  status: 'active',
  makerTerms: { state: 'current' },
  offerType: 0,
  assetType: 0,
  collateralAssetType: 0,
  lendingAsset: m.liquidToken2,
  collateralAsset: m.mWeth,
  amount: '10000000000000000000',
  amountMax: String(BigInt(i + 1) * 10000000000000000000n),
  amountFilled: '0',
  durationDays: days,
  collateralAmount: '10000000000000000',
  interestRateBps: 510 + 20 * i,
  interestRateBpsMax: 510 + 20 * i,
  expiresAt: now / 1000 + 4 * 86400,
  allowsPartialRepay: true,
  useFullTermInterest: i === 2 || i === 3,
  dueBy: 0,
}))
const requests = [6, 7, 10].map((days, i) => ({
  ...offers[0],
  offerType: 1,
  offerId: 10 + i,
  durationDays: i === 0 ? 30 : days,
  dueBy: i === 0 ? Date.parse('2026-12-29T23:59:59Z') / 1000 : 0,
  amountMax: String(BigInt(i + 1) * 10000000000000000000n),
}))
export {now, m, offers, requests}
