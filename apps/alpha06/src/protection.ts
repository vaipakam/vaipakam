import { vaultFact } from './vaultFacts.ts'
import type { Language } from './language.ts'
import { indexed } from './indexAgreement.ts'
import { networkId, network } from './chains.ts'
import { indexer } from './network.ts'
import { observation } from './keeperScans.ts'
import protection from '@vaipakam/contracts/abis/ProtectedAccountFacet.json'
import factory from '@vaipakam/contracts/abis/VaultFactoryFacet.json'
import vaultAbi from '@vaipakam/contracts/abis/VaipakamVaultImplementation.json'
import reads from '@vaipakam/contracts/abis/VaultProtectionReads.json'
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
  const coverage = !scan ? 'Coverage unknown.' : scan.scanned
    ? 'Recent alert scan. Subscription and delivery are unverified.'
    : 'Owner alerts off.'
  return {
    coverage,
    alerts: network.name + ' recovery claim alerts · ' + coverage[0].toLowerCase() + coverage.slice(1) +
      ' Alpha06 browser alerts do not cover claims. An open claim can be canceled before execution.',
  } as const
}
export async function security(owner: Address, account: Address, provider: EIP1193Provider) {
  const { client, guard } = clients(provider, account)
  await guard()
  const block = await client.getBlock({ blockTag: 'latest' }),
    now = block.timestamp
  const read = <T>(functionName: string, args: unknown[], address: Address = diamond) =>
    client.readContract({
      address,
      abi: address === diamond ? abi : ([...vaultAbi,...reads] as Abi),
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
    read<[bigint[], Address, boolean, boolean[]]>('recoveryMovable', [owner, inventory]).catch(() => undefined),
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
  const dates = new Map<number, [bigint,bigint]>()
  for (const [kind, at] of [[2,pending[1]], [3,pending[3]], [4,pending[2]], [9,claim[3]]] as const) {
    if (!at) continue
    const window = await read<[bigint,bigint]>('changeDates', [kind,zeroAddress], vault).catch(() => undefined)
    if (!window || window[0] !== at || window[1] < at) continue
    dates.set(kind, window)
  }
  const key = JSON.stringify([vault, core, pending, backup, claim, epoch, bounds, [...dates]], (_, v) =>
    typeof v === 'bigint' ? String(v) : v,
  )
  return {
    ...await alertCoverage(),
    owner,
    account,
    provider,
    vault,
    cosign,
    cosignOffAt,
    roles,
    core,
    pending, dates,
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
// A missing change window, balance, or notification service must not block a lock.
export async function lockTarget(account: Address, provider: EIP1193Provider) {
  const { client, guard, latest } = clients(provider, account)
  await guard()
  const { number: blockNumber } = await latest()
  const vault = await client.readContract({
    address: diamond, abi: factory as Abi, functionName: 'getUserVaultAddress', args: [account], blockNumber,
  }) as Address
  if (vault === zeroAddress) return
  const [, locked, , owner, retired] = await client.readContract({
    address: vault, abi: vaultAbi as Abi, functionName: 'protectionCore', blockNumber,
  }) as [boolean, boolean, number, Address, boolean]
  await guard()
  if (!locked && !retired && isAddressEqual(owner, account)) return vault
}

export function emergencyLock(account: Address, provider: EIP1193Provider, vault: Address, label: string): Task {
  return {
    label: label + ' · ' + isolate(account) + ' · ' + isolate(vault),
    run: async report => {
      const next = await lockTarget(account, provider)
      if (!next || !isAddressEqual(next, vault)) throw Error('Check the vault and lock status again.')
      const data = encodeFunctionData({
        abi: protect as Abi, functionName: 'lock', args: [{ key: account, expiry: 0n, sig: '0x' }],
      })
      return sender(account, provider, report, false, undefined, abi)('protect', [data], vault, vaultAbi as Abi)
    },
  }
}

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
  language?: Language,
): Task {
  return {
    label:
      label +
      (name === 'setRecoveryClaim' || name === 'requestRecoveryClaim' ? ' ' + s.alerts : '') +
      (language ? ' · ' + vaultFact(language, 'Original wallet') + ' · ' + isolate(s.owner) : ' Account ' + s.owner) +
      '.' +
      (s.claim[5] && s.account === s.owner ? ' ' + vaultFact(language ?? 'en', 'An owner action can cancel the open recovery claim.') : ''),
    run: async (report) => {
      const next = await security(s.owner, s.account, s.provider)
      if (
        !next ||
        next.key !== s.key ||
        (name === 'setRecoveryClaim' && args[0] && next.alerts !== s.alerts) ||
        next.now > s.now + 300n
      )
        throw Error()
      if (name === 'applyChange') {
        const window = next.dates.get(Number(args[0]))
        if (!window || next.now < window[0] || next.now > window[1]) throw Error('Refresh the pending change.')
      }
      const auth = { key: s.account, expiry: 0n, sig: '0x' }
      const send = sender(s.account, s.provider, report, false, undefined, abi)
      if (name === 'sweepRecovered') return send(name, [s.owner, inventory])
      const data = encodeFunctionData({
        abi: [...protect, ...recovery] as Abi,
        functionName: name,
        args: proof ? [...args, auth, proof] : [...args, auth],
      })
      return send('protect', [data], s.vault, vaultAbi as Abi)
    },
  }
}
// Isolate exact account and amount strings from the surrounding RTL review.
const isolate = (value: string) => '\u2066' + value + '\u2069'

export function recoverTask(s: Security, asBackup: boolean, language: Language) {
  const fact = (key: Parameters<typeof vaultFact>[1]) => vaultFact(language, key)
  const name = s.backup[3] ? 'sweepRecovered' : asBackup ? 'runRecoveryClaim' : 'clawback'
  return setting(
    s,
    [
      fact('Network snapshot'),
      ...names.map((name, i) => {
        const amount = s.movable?.[0][i]
        return amount !== undefined && s.movable?.[3][i] ? isolate(name + ' ' + exact(amount)) : isolate(name) + ' ' + fact('Unknown')
      }),
      fact('Transfer available amounts at execution.'),
      fact('Vault'), isolate(s.vault),
      fact('Destination wallet'), isolate(s.backup[0]),
      fact(s.backup[3] ? "Later releases go to the same address." : "Recovery permanently locks this account and cancels queued payouts and pending changes. This cannot be undone, even if nothing moves. Outstanding loans still need attention."),
    ].join(' · '),
    name,
    name === 'clawback' ? [s.backup[0], inventory] : [inventory],
    undefined,
    language,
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
