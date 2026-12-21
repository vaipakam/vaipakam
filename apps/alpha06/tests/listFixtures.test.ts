import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { hashTypedData } from 'viem'
import { listFileText, parseListFragment, readListFile, sharedListTypedData } from '@vaipakam/wallet-lists'
import { checked, verified, saveRevision } from '../src/listModel.ts'

const fixtures = JSON.parse(
  readFileSync(new URL('../../alpha05/src/shared/contacts/sharedList.fixtures.json', import.meta.url), 'utf8'),
)
for (const example of fixtures.valid) {
  test('Reference file and link · ' + example.case, async () => {
    for (const input of [
      readListFile(example.fileText),
      await parseListFragment(new URL(example.link, 'https://example.test').hash),
    ]) {
      const s = await verified(checked(input), null)
      const data = sharedListTypedData(s.list)
      assert.equal(hashTypedData(data), example.digest)
      assert.equal(data.message.walletsHash, example.walletsHash)
      assert.equal(listFileText(s), example.fileText)
    }
  })
}
test('Reference refusals apply to both import paths', async () => {
  for (const { wire, problem } of fixtures.refused) {
    const file = JSON.stringify({ format: 'vaipakam-shared-list', ...wire })
    const link = '#l=' + deflateRawSync(JSON.stringify(wire)).toString('base64url')
    for (const result of [readListFile(file), await parseListFragment(link)]) {
      assert.deepEqual(result, { problem })
      assert.throws(() => checked(result))
    }
  }
})
test('Reference version decisions apply under the local wallet lock', () => {
  const base = checked(readListFile(fixtures.valid[0].fileText))
  for (const row of fixtures.standing) {
    const item = (version: number) => ({
      ...base,
      list: { ...base.list, owner: row.owner, listId: row.keptListId, version },
    })
    const current = item(row.keptVersion)
    const apply = () =>
      saveRevision({ contacts: [], sent: [], lists: [], shared: [current] }, item(row.incomingVersion), current)
    if (row.standing === 'newer') assert.equal(apply().shared[0].list.version, row.incomingVersion)
    else assert.throws(apply, /already saved/)
  }
})
