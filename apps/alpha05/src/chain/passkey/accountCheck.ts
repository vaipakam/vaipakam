/**
 * #4203 — whether an address on a network is the passkey account this app
 * would build, read from the chain (Security condition C3). Run after the
 * deploy lands and every time a device adopts the account; never answered
 * from the app's own record.
 *
 * The account passes only when all of these hold:
 * - every pinned contract on the network has its pinned code (C1);
 * - the address has the pinned proxy's code, and the address equals the one
 *   derived from the plan (so its setup, including which contracts the setup
 *   delegatecalled, is the one this app built: CREATE2 binds the
 *   initializer);
 * - its singleton is the pinned Safe 1.4.1 (storage slot 0);
 * - its modules are exactly the 4337 module;
 * - its fallback handler is the 4337 module, and it has no guard;
 * - its owners and threshold are the plan's, plus the owner this device
 *   recorded adding on this network (#4217), with the threshold it chose;
 * - the shared signer's configuration for it is the passkey's x and y with
 *   the pinned verifiers (the precompile plus the fallback).
 *
 * Anything else is refused with the first reason, and the app then does not
 * treat the address as a passkey account.
 */
import { getAddress, keccak256, pad, type Hex, type PublicClient } from 'viem';
import { PINNED, SAFE_ABI, SAFE_PROXY_CODE_HASH, SHARED_SIGNER_ABI, VERIFIERS, pinnedCodeMismatches } from './published';
import { accountAddress, expectedOwners, expectedThreshold, type AccountPlan, type AddedOwner } from './safeSetup';

type Address = `0x${string}`;

/** Why an address is not the passkey account the plan describes. */
export type AccountRefusal =
  | { why: 'pinned-code'; roles: string[] }
  | { why: 'not-derived' }
  | { why: 'no-account' }
  | { why: 'proxy-code' }
  | { why: 'singleton'; found: Address }
  | { why: 'modules'; found: Address[] }
  | { why: 'fallback-handler'; found: Address }
  | { why: 'guard'; found: Address }
  | { why: 'owners'; found: Address[] }
  | { why: 'threshold'; found: bigint }
  | { why: 'key' }
  | { why: 'unreadable'; detail: string };

export type AccountCheck = { ok: true } | { ok: false; refusal: AccountRefusal };

/** `keccak256("fallback_manager.handler.address")` and
 *  `keccak256("guard_manager.guard.address")`, the Safe's own slots. */
const FALLBACK_HANDLER_SLOT = '0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5';
const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8';
const SENTINEL = '0x0000000000000000000000000000000000000001' as Address;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const slotAddress = (word: Hex | undefined): Address => getAddress(`0x${(word ?? '0x').slice(2).padStart(64, '0').slice(24)}`);

type Reader = Pick<PublicClient, 'getCode' | 'getStorageAt' | 'readContract'>;

export async function checkAccount(c: Reader, account: Address, plan: AccountPlan, added: AddedOwner | null = null): Promise<AccountCheck> {
  const refuse = (refusal: AccountRefusal): AccountCheck => ({ ok: false, refusal });
  try {
    if (!same(accountAddress(plan), account)) return refuse({ why: 'not-derived' });
    const mismatched = await pinnedCodeMismatches(c);
    if (mismatched.length > 0) return refuse({ why: 'pinned-code', roles: mismatched });
    const code = await c.getCode({ address: account });
    if (code === undefined || code === '0x') return refuse({ why: 'no-account' });
    if (!same(keccak256(code), SAFE_PROXY_CODE_HASH)) return refuse({ why: 'proxy-code' });

    const [slot0, handlerWord, guardWord] = await Promise.all([
      c.getStorageAt({ address: account, slot: pad('0x0') }),
      c.getStorageAt({ address: account, slot: FALLBACK_HANDLER_SLOT }),
      c.getStorageAt({ address: account, slot: GUARD_SLOT }),
    ]);
    const singleton = slotAddress(slot0);
    if (!same(singleton, PINNED.safeSingleton.address)) return refuse({ why: 'singleton', found: singleton });

    const read = <T>(functionName: string, args: readonly unknown[] = []) =>
      c.readContract({ address: account, abi: SAFE_ABI, functionName: functionName as never, args: args as never }) as Promise<T>;
    const [modules, next] = await read<readonly [readonly Address[], Address]>('getModulesPaginated', [SENTINEL, 10n]);
    if (modules.length !== 1 || !same(modules[0]!, PINNED.module4337.address) || !same(next, SENTINEL))
      return refuse({ why: 'modules', found: [...modules] });

    const handler = slotAddress(handlerWord);
    if (!same(handler, PINNED.module4337.address)) return refuse({ why: 'fallback-handler', found: handler });
    const guard = slotAddress(guardWord);
    if (BigInt(guard) !== 0n) return refuse({ why: 'guard', found: guard });

    const [owners, threshold] = await Promise.all([read<readonly Address[]>('getOwners'), read<bigint>('getThreshold')]);
    const want = expectedOwners(plan, added);
    if (owners.length !== want.length || !want.every((w) => owners.some((o) => same(o, w)))) return refuse({ why: 'owners', found: [...owners] });
    if (threshold !== expectedThreshold(plan, added)) return refuse({ why: 'threshold', found: threshold });

    const config = (await c.readContract({
      address: PINNED.sharedSigner.address,
      abi: SHARED_SIGNER_ABI,
      functionName: 'getConfiguration',
      args: [account],
    })) as { x: bigint; y: bigint; verifiers: bigint };
    if (config.x !== plan.key.x || config.y !== plan.key.y || config.verifiers !== VERIFIERS) return refuse({ why: 'key' });
    return { ok: true };
  } catch (e) {
    return refuse({ why: 'unreadable', detail: e instanceof Error ? e.message : String(e) });
  }
}
