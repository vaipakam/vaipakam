/** #4533 — which of the wallet's borrowings a move can join. */
import { ASSET_ERC20, LOAN_STATUS_ACTIVE, type LiveLoanRow } from '../positions/model';

/** The borrowings a move can help: any open one of tokens for tokens. */
export const canTake = (r: LiveLoanRow) => r.borrowerSide && r.loan.assetType === ASSET_ERC20 && r.loan.collateralAssetType === ASSET_ERC20;
/** The borrowings collateral can be taken from: the running ones of those. */
export const canGive = (r: LiveLoanRow) => canTake(r) && r.loan.status === LOAN_STATUS_ACTIVE;
/** Whether there is a pair to move between at all. */
export const canMove = (rows: readonly LiveLoanRow[]) => rows.some(canGive) && rows.filter(canTake).length > 1;
