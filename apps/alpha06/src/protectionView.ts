import { isAddressEqual, zeroAddress } from 'viem'
import type { Security } from './protection.ts'

export const day = 86400

export function delaySeconds(input: string, bounds: Security['bounds']) {
  if (!/^[1-9]\d{0,4}$/.test(input)) return
  const seconds = Number(input) * day
  if (seconds <= 0xffffffff && seconds >= bounds[0] && seconds <= bounds[1]) return seconds
}

export function protectionView(
  s: Pick<Security, 'owner' | 'account' | 'core' | 'claim' | 'backup' | 'pending' | 'now' | 'movable' | 'dates'>,
) {
  const [enabled, locked] = s.core
  const [active, next, , recovered] = s.backup
  const [allowed, , , , claimant, requested, from, until, pause] = s.claim
  const owner = isAddressEqual(s.owner, s.account)
  const has = active !== zeroAddress
  const changing = next !== zeroAddress
  const backup = has && isAddressEqual(active, s.account)
  const pendingBackup = changing && isAddressEqual(next, s.account)
  const open = !!requested && s.now <= until
  const canStart = backup && enabled && !recovered && allowed && !changing && !requested && pause <= s.now
  const inWindow = open && s.now >= from && isAddressEqual(s.account, claimant)
  const canRecover = enabled && has && !changing && (owner || (backup && (recovered || inWindow)))
  const changes = ([
    { id: 2, label: 'Shorter delay', at: s.pending[1] },
    { id: 4, label: 'Unlock', at: s.pending[2] },
    { id: 9, label: 'Recovery claim wait', at: s.claim[3] },
    { id: 3, label: 'Switch off protection', at: s.pending[3] },
  ] as const)
    .filter((row) => row.at > 0n)
    .map((row) => {
      const [start, until] = s.dates.get(row.id) ?? [0n,0n]
      return { ...row, until, due: start === row.at && start <= s.now && s.now <= until }
    })
  return {
    owner,
    has,
    changing,
    backup,
    pendingBackup,
    canStart,
    canRecover,
    changes,
    state: recovered ? 'Recovered' : locked ? 'Locked' : enabled ? 'Withdrawal delay on' : 'Withdrawal delay off',
    canApply: changes.some((row) => row.due),
    canProve: !owner && !backup && !changing && !recovered && !locked,
    canEnableClaims: enabled && !locked && !recovered && (has || changing) && !allowed && !s.claim[3],
  } as const
}
