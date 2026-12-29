/**
 * #2733 — the loan fields the liquidator reads, taken from `getLoanDetails` BY
 * NAME and checked for type, so a change to the loan's return shape stops the
 * liquidator from acting on a loan instead of silently feeding it a different
 * field.
 *
 * Reading a struct by POSITION once fed the liquidator the wrong number when a
 * field was dropped upstream. `test/liquidationLoan.test.ts` pins every field
 * below to the compiled `getLoanDetails` ABI.
 */
import type { Address } from 'viem';

/** The loan as the liquidator uses it. */
export interface LiquidationLoan {
  collateralAsset: Address;
  /** `AssetType` of the collateral; 0 = ERC20 (#4537: only an ERC-20
   *  collateral can be a basket, whose single fields stay empty). */
  collateralAssetType: number;
  collateralAmount: bigint;
  principalAsset: Address;
  /** The lender's position token, whose accepted sale stops a settlement in
   *  kind. */
  lenderTokenId: bigint;
  /** `LoanStatus`; 0 = Active. */
  status: number;
  /** `AssetType` of the principal; 0 = ERC20. */
  assetType: number;
}

/** Each field's name on the `getLoanDetails` struct, with the JavaScript type
 *  viem decodes its Solidity type to. The test checks this table against the
 *  compiled ABI, so it is the one list to edit when the liquidator needs
 *  another field. */
export const LIQUIDATION_LOAN_FIELDS = {
  collateralAsset: 'address',
  collateralAssetType: 'number',
  collateralAmount: 'bigint',
  principalAsset: 'address',
  lenderTokenId: 'bigint',
  status: 'number',
  assetType: 'number',
} as const satisfies Record<keyof LiquidationLoan, 'address' | 'bigint' | 'number'>;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Read the liquidator's fields out of a decoded `getLoanDetails` result.
 *  Returns null when any field is missing or decoded to another type: the
 *  struct is not the shape this keeper was built against, and no figure from
 *  it can be trusted. */
export function parseLiquidationLoan(raw: unknown): LiquidationLoan | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  for (const [name, kind] of Object.entries(LIQUIDATION_LOAN_FIELDS)) {
    const v = rec[name];
    const ok =
      kind === 'address'
        ? typeof v === 'string' && ADDRESS.test(v)
        : kind === 'bigint'
          ? typeof v === 'bigint'
          : typeof v === 'number' && Number.isInteger(v);
    if (!ok) return null;
  }
  return {
    collateralAsset: rec.collateralAsset as Address,
    collateralAssetType: rec.collateralAssetType as number,
    collateralAmount: rec.collateralAmount as bigint,
    principalAsset: rec.principalAsset as Address,
    lenderTokenId: rec.lenderTokenId as bigint,
    status: rec.status as number,
    assetType: rec.assetType as number,
  };
}
