import assert from 'node:assert/strict'
import { settings, permission, changeSettings } from '../src/marketSettings.ts'
import { strictState } from '../src/riskPolicy.ts'
import { collectible, collections } from '../src/collectibles.ts'
import { sender, pairId } from '../src/protocol.ts'
import type { Visit } from './direct.ts'

export async function checkAccess({ account, provider }: Parameters<Visit>[1]) {
  const read = () => settings(account, provider)
  const advance = async (until: bigint) => {
    const now = (await read()).now
    if (until > now) {
      await provider.request({ method: 'evm_setNextBlockTimestamp', params: [Number(until) + 1] } as never)
      await provider.request({ method: 'evm_mine', params: [] } as never)
    }
  }
  const first = await read()
  assert.equal(first.effective, 0)
  await changeSettings(first, { level: 2 }, console.log)
  const armed = await read()
  assert.equal(armed.chosen, 2)
  await assert.rejects(changeSettings(armed, { level: 2 }, console.log))
  await assert.rejects(changeSettings(first, { level: 1 }, console.log))
  await advance(armed.unlock)
  const high = await read()
  assert.equal(high.effective, 2)
  await changeSettings(high, { strict: true }, console.log)
  const on = await read()
  assert.equal(strictState(on), 'On')
  await changeSettings(on, { strict: false }, console.log)
  const off = await read()
  if (off.delay) assert.equal(strictState(off), 'Turning off')
  await advance(off.until)
  assert.equal(strictState(await read()), 'Off')
  const pair = collectible(collections[0], 22n, false)
  await sender(account, provider, console.log)('setIlliquidPairConsent', [pairId({ pair }), true])
  const consent = await read()
  const revoke = await permission(consent, pair)
  assert.ok(revoke.active || revoke.pending)
  await changeSettings(consent, { revoke }, console.log)
  const revoked = await read()
  const result = await permission(revoked, pair)
  assert.ok(!result.active && !result.pending)
  await changeSettings(revoked, { level: 0 }, console.log)
  assert.equal((await read()).effective, 0)
  console.log('Market access verified')
}
