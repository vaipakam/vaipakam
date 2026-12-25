import { indexed } from './indexAgreement.ts'
import { networkId, network } from './chains.ts'
import { indexer } from './network.ts'
import { observation } from './keeperScans.ts'
import protection from '@vaipakam/contracts/abis/ProtectedAccountFacet.json'
import factory from '@vaipakam/contracts/abis/VaultFactoryFacet.json'
import vaultAbi from '@vaipakam/contracts/abis/VaipakamVaultImplementation.json'
import protect from '@vaipakam/contracts/abis/VaultProtection.json'
import recovery from '@vaipakam/contracts/abis/VaultRecovery.json'
import clawback from '@vaipakam/contracts/abis/RecoveryClawbackFacet.json'
import {
  encodeFunctionData,
  isAddressEqual,
  zeroAddress,
  type Address,
  type Abi,
  type Hex,
  type EIP1193Provider,
} from 'viem'
import { clients, diamond, sender } from './protocol.ts'
import { assets, names, exact } from './model.ts'
import type { Task } from './replaceLoan.ts'
const abi = [...protection, ...factory, ...clawback] as Abi
const inventory = names.map((name) => ({ kind: 0, asset: assets[name], tokenId: 0n }))
async function alertCoverage() {
  const result = await indexed(networkId, indexer + '/keeper/steps?chainId=' + networkId, {
    cache: 'no-store',
    signal: AbortSignal.timeout(3500),
  }).catch(() => undefined)
  const scan = result?.ok
    ? observation(await result.json().catch(() => undefined), diamond, 'owner alerts', Math.floor(Date.now() / 1000))
    : undefined
  return (
    '' +
    network.name +
    ' recovery claim alerts · ' +
    (!scan
      ? 'coverage unknown.'
      : scan.scanned
        ? 'recent alert scan. Subscription and delivery are unverified.'
        : 'owner alerts off.') +
    ' Alpha06 browser alerts do not cover claims. An open claim can be canceled before execution.'
  )
}
export async function security(owner: Address, account: Address, provider: EIP1193Provider) {
  const { client, guard } = clients(provider, account)
  await guard()
  const block = await client.getBlock({ blockTag: 'latest' }),
    now = block.timestamp
  const read = <T>(functionName: string, args: unknown[], address: Address = diamond) =>
    client.readContract({
      address,
      abi: address === diamond ? abi : (vaultAbi as Abi),
      functionName,
      args,
      blockNumber: block.number,
    }) as Promise<T>
  const [vault, cosign, cosignOffAt] = await read<[Address, boolean, bigint]>('getProtection', [owner])
  if (vault === zeroAddress) return null
  const [creator, platform, core, pending, backup, claim, epoch, bounds, movable, roles] = await Promise.all([
    read<Address>('vaultCreationOwner', [], vault),
    read<Address>('vaultDiamond', [], vault),
    read<[boolean, boolean, number, Address, boolean]>('protectionCore', [], vault),
    read<[number, bigint, bigint, bigint, bigint]>('protectionPending', [], vault),
    read<[Address, Address, bigint, boolean, bigint]>('protectionRecovery', [], vault),
    read<[boolean, number, number, bigint, Address, bigint, bigint, bigint, bigint]>(
      'protectionRecoveryClaim',
      [],
      vault,
    ),
    read<bigint>('protectionEpoch', [], vault),
    read<[bigint, bigint]>('getProtectedDelayBounds', []),
    read<[bigint[], Address, boolean]>('recoveryMovable', [owner, inventory]).catch(() => undefined),
    read<[boolean, boolean, number, bigint, Address, Address[], Address[]]>('protectionState', [], vault).catch(
      () => undefined,
    ),
  ])
  if (
    !isAddressEqual(owner, creator) ||
    !isAddressEqual(platform, diamond) ||
    core[4] ||
    !isAddressEqual(core[3], owner)
  )
    throw Error()
  const key = JSON.stringify([vault, core, pending, backup, claim, epoch, bounds], (_, v) =>
    typeof v === 'bigint' ? String(v) : v,
  )
  return {
    alerts: await alertCoverage(),
    owner,
    account,
    provider,
    vault,
    cosign,
    cosignOffAt,
    roles,
    core,
    pending,
    backup,
    claim,
    now,
    bounds,
    key,
    read,
    movable,
    client,
    guard,
  }
}
export type Security = NonNullable<Awaited<ReturnType<typeof security>>>
export function createVault(account: Address, provider: EIP1193Provider): Task {
  return {
    label: 'Create your protocol vault. This pays network gas only.',
    run: (report) => sender(account, provider, report, false, undefined, abi)('getOrCreateUserVault', [account]),
  }
}
export function setting(
  s: Security,
  label: string,
  name: string,
  args: unknown[] = [],
  proof?: { key: Address; expiry: bigint; sig: Hex },
): Task {
  return {
    label:
      label +
      (name === 'setRecoveryClaim' || name === 'requestRecoveryClaim' ? ' ' + s.alerts : '') +
      ' Account ' +
      s.owner +
      '.' +
      (s.claim[5] && s.account === s.owner ? ' An owner action can cancel the open recovery claim.' : ''),
    run: async (report) => {
      const next = await security(s.owner, s.account, s.provider)
      if (
        !next ||
        next.key !== s.key ||
        (name === 'setRecoveryClaim' && args[0] && next.alerts !== s.alerts) ||
        next.now > s.now + 300n
      )
        throw Error()
      const auth = { key: s.account, expiry: 0n, sig: '0x' }
      const send = sender(s.account, s.provider, report, false, undefined, abi)
      if (name === 'sweepRecovered') return send(name, [s.owner, inventory])
      const data = encodeFunctionData({
        abi: [...protect, ...recovery] as Abi,
        functionName: name,
        args: name === 'finalizeSettings' ? [] : proof ? [...args, auth, proof] : [...args, auth],
      })
      return send('protect', [data], s.vault, vaultAbi as Abi)
    },
  }
}
export function recoverTask(s: Security, asBackup: boolean) {
  const name = s.backup[3] ? 'sweepRecovered' : asBackup ? 'runRecoveryClaim' : 'clawback'
  return setting(
    s,
    'Snapshot · ' +
      names
        .map((name, i) => name + ' ' + (s.movable?.[0][i] ? exact(s.movable[0][i]) : 'zero or unreadable'))
        .join(' · ') +
      '. Transfer available amounts of these assets at execution from vault ' +
      s.vault +
      ' to ' +
      s.backup[0] +
      '. ' +
      (s.backup[3]
        ? ''
        : 'This permanently locks the account, cancels queued payouts and pending changes, and marks it recovered. Outstanding loans still need attention.'),
    name,
    [inventory],
  )
}
export async function proofData(s: Security, backup: Address, expiry: bigint) {
  const nonce = await s.read<bigint>('protectionNonce', [backup, 9], s.vault)
  return {
    domain: { name: 'Vaipakam Vault', version: '1', chainId: networkId, verifyingContract: s.vault },
    primaryType: 'RecoveryProof',
    types: {
      RecoveryProof: [
        { name: 'account', type: 'address' },
        { name: 'diamond', type: 'address' },
        { name: 'nonce', type: 'uint256' },
        { name: 'expiry', type: 'uint64' },
      ],
    },
    message: { account: s.owner, diamond, nonce, expiry },
  } as const
}
export async function signProof(s: Security) {
  const expiry = s.now + 1800n,
    data = await proofData(s, s.account, expiry)
  await s.guard()
  const sig = await clients(s.provider, s.account).wallet.signTypedData(data)
  return expiry + '.' + sig
}
export async function register(s: Security, backup: Address, code: string) {
  if (!/^\d{1,12}\.0x([0-9a-fA-F]{2}){1,2048}$/.test(code)) throw Error()
  const [at, signature] = code.split('.'),
    expiry = BigInt(at),
    sig = signature as Hex
  if (expiry <= s.now || expiry > s.now + 3600n || isAddressEqual(backup, s.owner) || backup === zeroAddress)
    throw Error()
  const proof = await proofData(s, backup, expiry)
  if (!(await s.client.verifyTypedData({ ...proof, address: backup, signature: sig }))) throw Error()
  return setting(
    s,
    'Request ' +
      backup +
      ' as your recovery address. It can receive your available funds during recovery. The first address waits at least four days. A replacement waits 30 days. Verify the full address independently.',
    'requestRecoveryAddress',
    [backup],
    { key: backup, expiry, sig },
  )
}
