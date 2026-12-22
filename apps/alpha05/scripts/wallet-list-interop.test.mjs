// Import the two app boundaries only in tests. Neither app ships the other's UI or storage.
import { expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  checkListSignature,
  listFileText,
  listLink,
  parseListFragment,
  readListFile,
  sharedListTypedData,
  newListId,
  listStanding,
} from '../src/shared/contacts/sharedList.ts';
import { checked, draft, verified, saveRevision } from '../../alpha06/src/listModel.ts';
import * as wire from '@vaipakam/wallet-lists';

it('Alpha05 file and link open in Alpha06, then an Alpha06 revision opens in Alpha05', async () => {
  const owner = privateKeyToAccount(generatePrivateKey());
  const wallet = privateKeyToAccount(generatePrivateKey()).address;
  const original = {
    owner: owner.address,
    name: 'Shared',
    listId: newListId(),
    version: 1,
    issuedAt: 1800000000,
    wallets: [{ wallet, nickname: 'Ravi' }],
  };
  const s = { list: original, signature: await owner.signTypedData(sharedListTypedData(original)) };
  const link = new URL(await listLink(s, 'https://example.test'));
  for (const parsed of [wire.readListFile(listFileText(s)), await wire.parseListFragment(link.hash)]) {
    const incoming = await verified(checked(parsed), null);
    const book = saveRevision({ contacts: [], lists: [], sent: [] }, incoming);
    const list = draft(owner.address, 'Revised', original.wallets, book.shared[0].list);
    const next = { list, signature: await owner.signTypedData(wire.sharedListTypedData(list)) };
    for (const result of [
      readListFile(wire.listFileText(next)),
      await parseListFragment('#' + (await wire.listFragment(next))),
    ]) {
      expect(result).toEqual(next);
      expect(await checkListSignature(null, result)).toBe('valid');
      expect(listStanding(result.list, [{ ...s, savedAt: 1 }]).kind).toBe('newer');
    }
  }
});
