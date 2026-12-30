/**
 * The suite's chain as a scenario (`@vaipakam/anvil-harness`): the node
 * global setup spawned, the fixture it deployed, and this run's ephemeral
 * role wallets acting as the scenario's lender and borrower, so a spec can
 * open, repay and pause through the protocol's public entry points as the
 * same wallets the app is connected with.
 */
import fs from 'node:fs';
import { parseAbi, type Hex } from 'viem';
import { anvilControl } from '@vaipakam/anvil-harness/rpc';
import { stampFixtureConfidence } from '@vaipakam/anvil-harness/fixture';
import { txValidUntil } from '@vaipakam/lib/txDeadline';
import { ScenarioChain, type ChainFixture, type Party } from '@vaipakam/anvil-harness/scenarioChain';
import { vaultOf } from '@vaipakam/anvil-harness/offerPost';
import { ANVIL_URL } from './anvil';
import { FIXTURE_FILE } from './artifacts';
import { CHAIN_ID } from './wallet';
import { accountFor, type Role } from './wallets';

/** The scenario chain, with the harness's lender and borrower played by the
 *  suite's `lender` and `borrower` wallets unless `cast` names other roles
 *  (a spec that needs wallets with no history casts the fresh ones). */
export function scenario(cast: { lender?: Role; borrower?: Role } = {}): ScenarioChain {
  const saved = JSON.parse(fs.readFileSync(FIXTURE_FILE, 'utf8')) as { diamond: Hex; adminKey: Hex; artifact: Record<string, unknown> };
  const fixture: ChainFixture = {
    diamond: saved.diamond,
    adminKey: saved.adminKey,
    artifact: saved.artifact,
    // Read only by the reward-day helpers, which this suite does not drive.
    rewards: { interactionLaunchTimestamp: 0 },
  };
  return new ScenarioChain({ url: ANVIL_URL, control: anvilControl(ANVIL_URL) }, fixture, CHAIN_ID, {
    name: 'alpha05-e2e',
    accounts: { lender: accountFor(cast.lender ?? 'lender'), borrower: accountFor(cast.borrower ?? 'borrower') },
  });
}

/** #3412 — the `validUntil` a price-exposed write carries (posting or
 *  changing an offer or a standing intent, a sale, a swap-to-repay, an
 *  offset, a handover): the shared thirty-minute window
 *  (`@vaipakam/lib/txDeadline`) measured from the chain's latest block,
 *  never the host clock, since the suite moves the chain's time on its own.
 *  Read it right before the write it goes into. */
export async function txDeadline(sc: ScenarioChain): Promise<bigint> {
  const block = await sc.pub.getBlock({ blockTag: 'latest' });
  return txValidUntil(block.timestamp);
}

/**
 * The fee-discount setting exists only where a platform token is installed;
 * without one, every fee screen says no holding discount applies and offers
 * no toggle. The fixture installs none, so a test that drives the setting
 * installs a stand-in first: a mintable test token, unless one is given.
 */
export async function installPlatformToken(sc: ScenarioChain, token?: Hex): Promise<void> {
  const standIn = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).illiquidToken!;
  await sc.diamondWrite('admin', 'setVPFIToken', [token ?? standIn]);
}

/**
 * #4083 — hold `token` below the tiers the first risk level admits, for a
 * spec about the risk access level a pair needs. Global setup proves the
 * fixture's tokens at the top tier, and the first level admits an asset at
 * either of the top two (`RiskAccessFacet.assetRiskLevel`, PRC-661), so every
 * vault's level covers WETH/tLIQ. Held and proven at tier 1, tLIQ is a liquid
 * asset the first level leaves out, so the pair needs the second. Returns the
 * effective tier read back (1). The chain is reverted after each test,
 * so no other spec sees it; a clock move in the same test stamps the top
 * tier again (`lib/anvil.ts`), so call it after any.
 */
export async function holdBelowBlueChip(sc: ScenarioChain, token: Hex): Promise<number> {
  await stampFixtureConfidence(sc.node.url, sc.diamond, [token], 1);
  const tier = Number(await sc.read('getEffectiveLiquidityTier', [token]));
  if (tier !== 1) throw new Error(`[e2e] ${token} reads effective tier ${tier}, not a liquid asset the first risk level leaves out`);
  return tier;
}

const SEND_721 = parseAbi(['function safeTransferFrom(address from, address to, uint256 tokenId)']);
const SEND_1155 = parseAbi(['function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes data)']);

/** `who` puts an NFT it holds into its own vault the one way there is: its
 *  own send. `quantity` makes it a multi-token's. It then rests there free,
 *  and an offer posted with a signature sets it aside. */
export async function sendNftToVault(sc: ScenarioChain, who: Party, nft: Hex, tokenId: bigint, quantity?: bigint): Promise<Hex> {
  const vault = await vaultOf(sc, who);
  const from = sc.address(who);
  if (quantity === undefined) await sc.write(who, nft, SEND_721, 'safeTransferFrom', [from, vault, tokenId]);
  else await sc.write(who, nft, SEND_1155, 'safeTransferFrom', [from, vault, tokenId, quantity, '0x']);
  return vault;
}
