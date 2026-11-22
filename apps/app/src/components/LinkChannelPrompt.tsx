/**
 * #3719 — asks a user with no linked alert channel to link one, the first
 * time their inbox holds a step above a small value.
 *
 * The inbox rows are the platform's own record of what the user did, built
 * from the chain whichever website they used; a linked channel carries the
 * same record while this site is closed. The prompt never blocks anything:
 * it is a line in the notification panel with a link to Settings and a
 * "Not now" that hides it for this wallet on this network.
 *
 * "Above a small value" is the triggering step's own amount (the newest loan
 * or offer row's principal), valued by the Diamond's own numeraire rule
 * (`getNumeraireValue`, rounding down) at {@link SMALL_VALUE_NUMERAIRE} or
 * more (design ruling 2026-11-22). A protection step always qualifies: it has
 * no amount, and it is the step a channel matters most for. An asset with no
 * price counts as ABOVE the small value, since an unknown value must not hide
 * the ask: an NFT leg, and an amount the Diamond's valuation refuses. A
 * read that fails for another reason looks the same from here, so it asks
 * too; the ask never blocks anything. A slot's rate terms carry no amount
 * and do not qualify on their own.
 *
 * "No linked channel" is this device's own record (`telegramLinked` /
 * `pushEnabled` in the saved alert preferences): the agent has no read-back
 * of a link, so the copy says what this device shows, not what is true
 * everywhere.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { copy } from '../content/copy';
import { loadAlertPrefs } from '../data/alerts';
import type { IndexedNotification } from '../data/indexer';
import { hasProtectionRow, newestStatedAmount } from '../lib/termsNotification';
import { SMALL_VALUE_NUMERAIRE } from '@vaipakam/lib/termsAlertNotifications';

/** The small value: the shared library's one figure, an owner-changeable
 *  Default; re-exported for this component's readers. */
export { SMALL_VALUE_NUMERAIRE };

const dismissKey = (chainId: number, wallet: string) => `app.notif.linkPrompt.${chainId}.${wallet.toLowerCase()}`;

function readDismissed(chainId: number, wallet: string): boolean {
  try {
    return window.localStorage.getItem(dismissKey(chainId, wallet)) === '1';
  } catch {
    return false;
  }
}

function writeDismissed(chainId: number, wallet: string): void {
  try {
    window.localStorage.setItem(dismissKey(chainId, wallet), '1');
  } catch {
    // Storage blocked: the prompt hides for this session only.
  }
}

export function LinkChannelPrompt({ rows, onNavigate }: { rows: readonly IndexedNotification[]; onNavigate: () => void }) {
  const { readChain, address } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const [dismissed, setDismissed] = useState(() => (address ? readDismissed(readChain.chainId, address) : true));
  const linked = address ? (() => {
    const prefs = loadAlertPrefs(readChain.chainId, address);
    return prefs.telegramLinked || prefs.pushEnabled;
  })() : true;
  const protection = hasProtectionRow(rows);
  const stated = protection ? null : newestStatedAmount(rows);

  const value = useQuery({
    queryKey: [
      'notifLinkPromptValue',
      readChain.chainId,
      stated?.kind === 'erc20' ? stated.asset : null,
      stated?.kind === 'erc20' ? stated.amount.toString() : null,
    ],
    enabled: !dismissed && !linked && stated?.kind === 'erc20' && Boolean(client),
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async (): Promise<bigint> => {
      if (stated?.kind !== 'erc20') throw new Error('no amount to value');
      return (await (client as PublicClient).readContract({
        address: readChain.diamondAddress as Address,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getNumeraireValue',
        args: [stated.asset, stated.amount, false],
      })) as bigint;
    },
  });

  if (!address || dismissed || linked) return null;
  const qualifies =
    protection ||
    stated?.kind === 'unpriced' ||
    (stated?.kind === 'erc20' && (value.isError || (value.data !== undefined && value.data >= SMALL_VALUE_NUMERAIRE)));
  if (!qualifies) return null;

  return (
    <div className="notif-link-prompt" data-testid="notif-link-prompt">
      <p className="notif-row-sub">{copy.notifications.linkPrompt.body}</p>
      <div className="notif-link-prompt-actions">
        <Link to="/settings" onClick={onNavigate}>
          {copy.notifications.linkPrompt.cta}
        </Link>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            writeDismissed(readChain.chainId, address);
            setDismissed(true);
          }}
        >
          {copy.notifications.linkPrompt.dismiss}
        </button>
      </div>
    </div>
  );
}
