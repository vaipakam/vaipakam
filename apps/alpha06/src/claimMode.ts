export function claimMode(account: string, [owner, eligible, enabled]: readonly [string, boolean, boolean]) {
  if (!eligible || owner.toLowerCase() !== account.toLowerCase()) return 'manual'
  return enabled ? 'enabled' : 'off'
}
