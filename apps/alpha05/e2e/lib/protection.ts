/**
 * #3379 B2 — protected mode through the account's vault, for the specs that
 * set it up through the protocol's public entry points: the vault's
 * `protect(bytes)` runs a `VaultProtection` write authorized directly by the
 * sending wallet. A posture change applies the Diamond's side in the same
 * transaction (#3489 r16), so no separate `applyProtection` is sent.
 */
import fs from 'node:fs';
import { encodeFunctionData, type Abi } from 'viem';
import type { Party, ScenarioChain } from '@vaipakam/anvil-harness/scenarioChain';
import type { VaultProtectionRecovery, VaultProtectionState } from '@vaipakam/lib/protectedAccountView';
import { directAuth } from '@vaipakam/lib/vaultProtectionAuth';
import { increaseTime, mine } from './anvil';
import { accountFor, type Role } from './wallets';

type Hex = `0x${string}`;

/** The vault and `VaultProtection` ABIs, read from the exported files rather
 *  than imported: the `@vaipakam/contracts/abis` barrel imports JSON without
 *  an import attribute, which Playwright's native-ESM loader refuses (the
 *  anvil harness reads the Diamond ABI the same way). Same files, same
 *  entries. */
const readAbi = (name: string): Abi =>
  JSON.parse(fs.readFileSync(new URL(`../../../../packages/contracts/src/abis/${name}.json`, import.meta.url), 'utf8')) as Abi;
const VAULT = readAbi('VaipakamVaultImplementation');
/** The vault's own protection reads, answered at the vault's address. */
const VAULT_READS = readAbi('VaultProtectionReads');
const VAULT_PROTECTION = readAbi('VaultProtection');
/** The recovery address and clawback, which `protect(bytes)` runs from
 *  `VaultRecovery` (#3246 part 2). */
const VAULT_RECOVERY = readAbi('VaultRecovery').filter((e) => e.type === 'function' && !VAULT_PROTECTION.some((o) => o.type === 'function' && o.name === e.name));

/** The `data` of `vault.protect(bytes)`: one encoded `VaultProtection` call
 *  (what `protectionCall` of `@vaipakam/lib/protectedAccountView` builds). */
function protectionCall(functionName: string, args: readonly unknown[]): Hex {
  return encodeFunctionData({ abi: [...VAULT_PROTECTION, ...VAULT_RECOVERY], functionName, args } as never);
}
const ZERO = /^0x0{40}$/i;
/** `VaultProtection.PURPOSE_RECOVERY_PROOF`. */
const PURPOSE_RECOVERY_PROOF = 9;

/** `account`'s vault, created (permissionlessly) when it has none. */
export async function vaultOf(sc: ScenarioChain, account: Hex, create = false): Promise<Hex> {
  let vault = await sc.read<Hex>('getUserVaultAddress', [account]);
  if (ZERO.test(vault) && create) {
    await sc.diamondWrite('lender', 'getOrCreateUserVault', [account]);
    vault = await sc.read<Hex>('getUserVaultAddress', [account]);
  }
  return vault;
}

/** One `VaultProtection` write on `account`'s vault, sent and authorized by
 *  `who`; `auth: false` when `args` already carries every authorization. */
export async function protect(sc: ScenarioChain, who: Party, account: Hex, functionName: string, args: readonly unknown[] = [], auth = true): Promise<void> {
  const vault = await vaultOf(sc, account);
  const data = protectionCall(functionName, auth ? [...args, directAuth(sc.address(who))] : args);
  await sc.write(who, vault, VAULT, 'protect', [data]);
}

/** #3246 part 2 — ask for `recovery`'s wallet as the recovery address of
 *  `who`'s own account (the vault must exist): protected mode can be switched
 *  on only once one is set, pending or in force. The owner asks, by its direct
 *  call; the second test wallet proves control by signing `RecoveryProof`
 *  with its next proof nonce, as the app's recovery step has it do. The
 *  default is the `recovery` role, which holds no account and is no signer or
 *  destination anywhere. Returns the address asked for. */
export async function requestRecovery(sc: ScenarioChain, who: Party, recovery: Role = 'recovery'): Promise<Hex> {
  const account = sc.address(who);
  const vault = await vaultOf(sc, account);
  const key = accountFor(recovery);
  const [chainId, block, nonce] = await Promise.all([
    sc.pub.getChainId(),
    sc.pub.getBlock(),
    sc.pub.readContract({ address: vault, abi: VAULT, functionName: 'protectionNonce', args: [key.address, PURPOSE_RECOVERY_PROOF] }) as Promise<bigint>,
  ]);
  const expiry = block.timestamp + 3600n;
  const sig = await key.signTypedData({
    domain: { name: 'Vaipakam Vault', version: '1', chainId, verifyingContract: vault },
    types: {
      RecoveryProof: [
        { name: 'account', type: 'address' },
        { name: 'diamond', type: 'address' },
        { name: 'nonce', type: 'uint256' },
        { name: 'expiry', type: 'uint64' },
      ],
    },
    primaryType: 'RecoveryProof',
    message: { account, diamond: sc.diamond, nonce, expiry },
  });
  await protect(sc, who, account, 'requestRecoveryAddress', [key.address, directAuth(account), { key: key.address, expiry, sig }], false);
  return key.address;
}

/** Move the chain past the account's pending recovery address, so it is IN
 *  FORCE (a first address waits twice the shortest delay while protected
 *  mode is off). Making a signer active needs one in force, not just pending. */
export async function recoveryInForce(sc: ScenarioChain, account: Hex): Promise<void> {
  const vault = await vaultOf(sc, account);
  const [, pending, pendingAt] = (await sc.pub.readContract({ address: vault, abi: VAULT, functionName: 'protectionRecovery' })) as VaultProtectionRecovery;
  if (ZERO.test(pending)) return;
  const now = (await sc.pub.getBlock()).timestamp;
  if (pendingAt > now) await increaseTime(Number(pendingAt - now) + 60);
  await mine();
}

/** Protected mode on for `who`'s own account with `delaySeconds` (what the
 *  retired `enableProtectedMode(delay, false)` did), after asking for the
 *  recovery address the switch-on needs (#3246 part 2). It stays pending,
 *  which is all the switch-on needs; a spec that makes a signer active calls
 *  {@link recoveryInForce} too. */
export async function enableProtection(sc: ScenarioChain, who: Party, delaySeconds: number): Promise<void> {
  const account = sc.address(who);
  await vaultOf(sc, account, true);
  await requestRecovery(sc, who);
  await protect(sc, who, account, 'enable', [delaySeconds]);
}

/** The account's protected record as its vault holds it. */
export async function protectionMode(sc: ScenarioChain, account: Hex): Promise<{ enabled: boolean; locked: boolean; delaySeconds: number }> {
  const vault = await vaultOf(sc, account);
  if (ZERO.test(vault)) return { enabled: false, locked: false, delaySeconds: 0 };
  const s = (await sc.pub.readContract({ address: vault, abi: VAULT, functionName: 'protectionState' })) as VaultProtectionState;
  return { enabled: s[0], locked: s[1], delaySeconds: Number(s[2]) };
}

/** The account's active payout destinations, as its vault holds them. */
export async function allowlistOf(sc: ScenarioChain, account: Hex): Promise<readonly Hex[]> {
  const vault = await vaultOf(sc, account);
  if (ZERO.test(vault)) return [];
  const s = (await sc.pub.readContract({ address: vault, abi: VAULT, functionName: 'protectionState' })) as VaultProtectionState;
  return s[6] as readonly Hex[];
}

/** The account's active secondary signers, as its vault holds them. */
export async function signersOf(sc: ScenarioChain, account: Hex): Promise<readonly Hex[]> {
  const vault = await vaultOf(sc, account);
  if (ZERO.test(vault)) return [];
  const s = (await sc.pub.readContract({ address: vault, abi: VAULT, functionName: 'protectionState' })) as VaultProtectionState;
  return s[5] as readonly Hex[];
}

/** The wallets asked to become a signer and still waiting (the vault's
 *  current list). */
export async function pendingSignersOf(sc: ScenarioChain, account: Hex): Promise<readonly Hex[]> {
  const vault = await vaultOf(sc, account);
  if (ZERO.test(vault)) return [];
  const [, signers] = (await sc.pub.readContract({ address: vault, abi: VAULT_READS, functionName: 'pendingAdditions' })) as readonly [readonly Hex[], readonly Hex[]];
  return signers;
}
