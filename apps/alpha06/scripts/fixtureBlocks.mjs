// Advance height for block lookbacks without ageing the rehearsal clock.
// Anvil may use wall time for the first block. Compare only within the batch.
export async function mineFixtureBlocks(control) {
  const start = BigInt(await control.rpc('eth_blockNumber', []))
  await control.rpc('anvil_mine', ['0x400', '0x0'])
  const block = tag => control.rpc('eth_getBlockByNumber', [tag, false])
  const first = await block('0x' + (start + 1n).toString(16))
  const last = await block('latest')
  if (BigInt(last.number) !== start + 1024n) throw Error('Unexpected fixture height')
  if (BigInt(first.timestamp) !== BigInt(last.timestamp)) throw Error('Fixture mining advanced the clock')
}
