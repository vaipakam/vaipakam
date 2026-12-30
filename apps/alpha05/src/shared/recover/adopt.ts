/**
 * ACC-24, ACC-25, ACC-26, NFT-33 — an asset that reached the wallet's own
 * vault outside the protocol (a plain transfer, a mint that skipped the
 * vault's hooks) is not counted as the wallet's, so it raises nothing and
 * cannot be withdrawn. The owner can adopt it: declare where it came from,
 * sign the protocol's acknowledgement, and have it credited to the counted
 * holding (`VaultDepositoryFacet.adoptUntracked`). Nothing moves: the asset
 * is already in the vault, and it leaves later only through an ordinary
 * withdrawal (with protected mode's delay where the account runs it). Or
 * the owner can disown it (`disownUntracked`), a public record that it is
 * not claimed, which moves and credits nothing.
 *
 * What the adoption stands on, read through the wallet's connection at one
 * block: the wallet's vault, the protocol's figure for what of this asset
 * sits there uncounted (`untrackedHolding`), whether an earlier adoption's
 * declared source barred the vault (`vaultBannedSource`, with the screen's
 * answer for that source now: the protocol keeps the record after a
 * de-listing and bars the vault only while the source is flagged), the wallet's own
 * standing with the sanctions screen, whether a replacement retired the
 * wallet (a replaced wallet lost every right over its account: adopting and
 * disowning are the new wallet's; a contract wallet signs the
 * acknowledgement like a key wallet, and the protocol asks it), the
 * protocol pause (adoption is closed while paused; disowning is not), the
 * sanctions screen itself, and whether the acknowledgement the protocol
 * binds is the text this app shows.
 *
 * The declared source is screened the way the protocol screens it, in two
 * questions to the sanctions list, and fail-closed: no list set, or one that
 * cannot answer, refuses the adoption. `listedByOwnList` is the platform's
 * own list: a source it flags makes the adoption credit nothing and bar the
 * vault until the source is de-listed (the protocol records it rather than
 * reverting, so the bar holds). `isSanctioned` adds the second screen where
 * the network has one: a source only that one flags is refused outright,
 * with nothing recorded and no bar. A dry run passes for a source the own
 * list flags, so the app asks
 * the screen itself before the signature and again after it, as the last
 * read before sending, and sends only while it reads clean. A flag that
 * lands after that is the protocol's to find when it confirms, and the
 * transaction's record says which happened.
 */
import { parseAbi, parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { AdminFacetABI, ProfileFacetABI, VaultDepositoryFacetABI, VaultFactoryFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { ASSET_TYPE } from '../nft/nft';
import { readProtection, type Protection } from '../protection/payout';
import { answerOrNull } from '../reads/answer';
import { readOpeningState, type OpeningState } from '../sanctions/posture';
import { ADOPTION_ACK_HASH, adoptAmount, subjectTokenId, type AdoptDraft, type RecoverSubject } from './adoption';

export * from './adoption';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const DEPOSITORY = VaultDepositoryFacetABI as Abi;
const FACTORY = VaultFactoryFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;
const PROFILE = ProfileFacetABI as Abi;
const SCREEN = parseAbi(['function isSanctioned(address addr) view returns (bool)', 'function listedByOwnList(address who) view returns (bool)']);
const ZERO = '0x0000000000000000000000000000000000000000';

/** How the sanctions screen answers for a source: no screen set, a part of
 *  it cannot answer, the platform's own list flags it (an adoption would bar
 *  the vault), only the second screen does (an adoption is refused and
 *  nothing is recorded), or clean. */
export type ScreenRead = 'unset' | 'unavailable' | 'flagged' | 'refused' | 'clean';

/** An earlier adoption's flagged source, and the screen's answer for it at
 *  the facts' block. */
export interface BanRecord {
  source: Hex;
  screen: ScreenRead;
}

/** The facts the page and both actions stand on, at one block. */
export interface RecoverFacts {
  subject: RecoverSubject;
  block: bigint;
  /** The wallet's vault; null when it has none. */
  vault: Hex | null;
  /** The protocol's figure for what of this asset sits in the vault
   *  uncounted; null when unread. */
  untracked: bigint | null;
  /** The source an earlier adoption declared from a flagged address, with
   *  the screen's answer for it now; null when no adoption ever did;
   *  'unread' when the view gave no answer. The protocol keeps the record
   *  after a de-listing and bars the vault only while its own list still
   *  flags that source, so the record alone is not the bar. */
  ban: BanRecord | null | 'unread';
  /** Whether the sanctions screen lets this wallet adopt. */
  opening: OpeningState;
  /** The account's protected mode (whether a replacement retired it, and
   *  whether the mode is on); null when unread. */
  protection: Protection | null;
  /** The protocol pause; null when unread. */
  paused: boolean | null;
  /** Whether a sanctions screen is set on this network; null when unread. */
  screenSet: boolean | null;
  /** Whether the acknowledgement the protocol binds is this app's text;
   *  null when unread. */
  ackMatches: boolean | null;
  /** The wallet's next adoption nonce; null when unread. */
  nonce: bigint | null;
  readAt: number;
}

export async function readRecoverFacts(c: PublicClient, diamond: Hex, account: Hex, subject: RecoverSubject): Promise<RecoverFacts> {
  const block = await c.getBlockNumber({ cacheTime: 0 });
  const at = { blockNumber: block };
  const read = <T>(abi: Abi, functionName: string, args: readonly unknown[] = []) =>
    answerOrNull(c.readContract({ address: diamond, abi, functionName, args, ...at }) as Promise<T>);
  const kind = ASSET_TYPE[subject.standard];
  const id = subjectTokenId(subject);
  const [vault, untracked, banned, opening, protection, paused, oracle, ackHash, nonce] = await Promise.all([
    c.readContract({ address: diamond, abi: FACTORY, functionName: 'getUserVaultAddress', args: [account], ...at }) as Promise<Hex>,
    read<bigint>(DEPOSITORY, 'untrackedHolding', [account, kind, subject.asset, id]),
    read<Hex>(DEPOSITORY, 'vaultBannedSource', [account]),
    readOpeningState(c, diamond, account, block),
    readProtection(c, diamond, account, block),
    read<boolean>(ADMIN, 'paused'),
    read<Hex>(PROFILE, 'getSanctionsOracle'),
    read<Hex>(DEPOSITORY, 'adoptionAckTextHash'),
    read<bigint>(DEPOSITORY, 'adoptionNonce', [account]),
  ]);
  const ban: RecoverFacts['ban'] =
    banned === null ? 'unread' : banned.toLowerCase() === ZERO ? null : { source: banned, screen: await readSourceScreen(c, diamond, banned, block) };
  return {
    subject,
    block,
    vault: vault.toLowerCase() === ZERO ? null : vault,
    untracked,
    ban,
    opening,
    protection,
    paused,
    screenSet: oracle === null ? null : oracle.toLowerCase() !== ZERO,
    ackMatches: ackHash === null ? null : ackHash.toLowerCase() === ADOPTION_ACK_HASH.toLowerCase(),
    nonce,
    readAt: Date.now(),
  };
}

/** The screen's answer for `source` at `block`, asked the way the protocol
 *  asks it: its own list first, then the whole screen, with no list set and
 *  a question that reverts both refusing. A source that fails to answer at all is
 *  thrown, so the own rail tries its next one. */
export async function readSourceScreen(c: PublicClient, diamond: Hex, source: Hex, block?: bigint): Promise<ScreenRead> {
  const at = block === undefined ? {} : { blockNumber: block };
  const oracle = await answerOrNull(c.readContract({ address: diamond, abi: PROFILE, functionName: 'getSanctionsOracle', ...at }) as Promise<Hex>);
  if (oracle === null) return 'unavailable';
  if (oracle.toLowerCase() === ZERO) return 'unset';
  const ask = (functionName: 'listedByOwnList' | 'isSanctioned') =>
    answerOrNull(c.readContract({ address: oracle, abi: SCREEN, functionName, args: [source], ...at }) as Promise<boolean>);
  const [own, whole] = await Promise.all([ask('listedByOwnList'), ask('isSanctioned')]);
  if (own) return 'flagged';
  if (own === null || whole === null) return 'unavailable';
  return whole ? 'refused' : 'clean';
}

/** The earlier adoption's source while the own list still flags it, which is
 *  when the protocol bars the vault; null otherwise. */
export const barredBy = (f: Pick<RecoverFacts, 'ban'>): Hex | null =>
  f.ban !== null && f.ban !== 'unread' && f.ban.screen === 'flagged' ? f.ban.source : null;

/** The earlier adoption's source once the screen reads it clean: the
 *  protocol keeps the record but the bar is lifted. Null otherwise. */
export const banLifted = (f: Pick<RecoverFacts, 'ban'>): Hex | null => (f.ban !== null && f.ban !== 'unread' && f.ban.screen === 'clean' ? f.ban.source : null);

/** What the screen's answer for a declared source means for an adoption,
 *  in words; null when it reads clean, the one answer that lets it go. */
export function sourceScreenStop(screen: ScreenRead, copy: Pick<CopyAccess, 'text'>): string | null {
  if (screen === 'unset') return copy.text('recover.screenUnset');
  if (screen === 'unavailable') return copy.text('recover.sourceUnavailable');
  if (screen === 'flagged') return copy.text('recover.sourceFlagged');
  if (screen === 'refused') return copy.text('recover.sourceRefused');
  return null;
}

/** What stops this wallet adopting this asset, in words, most fundamental
 *  first (empty when nothing the page reads does). The amount and the
 *  declared source are the review's, not the page's. */
export function adoptStops(f: RecoverFacts, copy: Copy): string[] {
  const { text } = copy;
  if (f.vault === null) return [text('recover.noVault')];
  if (f.protection === null) return [text('recover.modeUnread')];
  if (f.protection.retired) return [text('recover.retired')];
  if (f.ban === 'unread') return [text('recover.banUnread')];
  if (barredBy(f) !== null) return [text('recover.barred')];
  if (f.ban !== null && f.ban.screen === 'unavailable') return [text('recover.banScreenUnread')];
  if (f.ban !== null && f.ban.screen === 'refused') return [text('recover.banSourceRefused')];
  if (f.opening === 'flagged') return [text('recover.flagged')];
  if (f.opening !== null) return [text('recover.selfScreenUnread')];
  if (f.screenSet === false) return [text('recover.screenUnset')];
  if (f.screenSet === null) return [text('recover.screenUnread')];
  if (f.paused === null) return [text('recover.pauseUnread')];
  if (f.paused) return [text('recover.paused')];
  if (f.ackMatches === null) return [text('recover.ackUnread')];
  if (!f.ackMatches) return [text('recover.ackMismatch')];
  if (f.untracked === null) return [text('recover.untrackedUnread')];
  if (f.untracked === 0n) return [text(f.subject.standard === 'erc721' ? 'recover.nftNotUntracked' : 'recover.nothingUntracked')];
  if (f.nonce === null) return [text('recover.nonceUnread')];
  return [];
}

/** What stops this wallet disowning this asset (empty when nothing does).
 *  Disowning needs the wallet that manages the account, a vault and an
 *  uncounted amount; a barred vault may still disown. */
export function disownStops(f: RecoverFacts, copy: Copy): string[] {
  const { text } = copy;
  if (f.vault === null) return [text('recover.noVault')];
  if (f.protection === null) return [text('recover.modeUnread')];
  if (f.protection.retired) return [text('recover.retired')];
  if (f.untracked === null) return [text('recover.untrackedUnread')];
  if (f.untracked === 0n) return [text(f.subject.standard === 'erc721' ? 'recover.nftNotUntracked' : 'recover.nothingUntracked')];
  return [];
}

export interface AdoptReview {
  identity: string;
  draft: AdoptDraft;
  facts: RecoverFacts;
  /** The screen's answer for the declared source, at the facts' block. */
  sourceScreen: ScreenRead;
  readAt: number;
}

export async function readAdoptReview(own: OwnStateClient, diamond: Hex, draft: AdoptDraft, identity: string): Promise<AdoptReview> {
  const { facts, sourceScreen } = await own
    .read(async (c: PublicClient) => {
      const facts = await readRecoverFacts(c, diamond, own.account, draft.subject);
      const sourceScreen = await readSourceScreen(c, diamond, draft.source, facts.block);
      return { facts, sourceScreen };
    })
    .then((x) => x.value);
  return { identity, draft, facts, sourceScreen, readAt: facts.readAt };
}

/** What stops the review, in words (empty when nothing does). */
export function adoptBlockers(r: AdoptReview, copy: Copy, amountText: (v: bigint) => string): string[] {
  const { format } = copy;
  const stops = adoptStops(r.facts, copy);
  if (stops.length > 0) return stops;
  const want = adoptAmount(r.draft);
  if (r.facts.untracked !== null && want > r.facts.untracked) return [format('recover.overUntracked', { untracked: amountText(r.facts.untracked) })];
  const screen = sourceScreenStop(r.sourceScreen, copy);
  return screen === null ? [] : [screen];
}

/** What a re-read found changed, in words, or null when nothing the review
 *  states moved. */
export function adoptChanged(a: AdoptReview, b: AdoptReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  const fa = a.facts;
  const fb = b.facts;
  if ((fa.vault ?? '').toLowerCase() !== (fb.vault ?? '').toLowerCase()) return text('vaultWithdraw.changedVault');
  if (fa.untracked !== fb.untracked) return text('recover.changedUntracked');
  if (a.sourceScreen !== b.sourceScreen) return text('recover.changedScreen');
  const stopped = (r: AdoptReview) => adoptStops(r.facts, { text, format: () => '' }).join('|');
  if (stopped(a) !== stopped(b)) return text('repay.changedVerdict');
  if ((fa.protection?.enabled ?? null) !== (fb.protection?.enabled ?? null)) return text('payout.changed');
  return null;
}

/** The call an adoption sends, with the wallet's signature. */
export function adoptCall(account: Hex, d: AdoptDraft, deadline: bigint, signature: Hex) {
  return {
    abi: DEPOSITORY,
    functionName: 'adoptUntracked' as const,
    args: [account, ASSET_TYPE[d.subject.standard], d.subject.asset, subjectTokenId(d.subject), adoptAmount(d), d.source, deadline, signature] as const,
  };
}

/** The call a disowning sends. */
export function disownCall(account: Hex, s: RecoverSubject) {
  return { abi: DEPOSITORY, functionName: 'disownUntracked' as const, args: [account, ASSET_TYPE[s.standard], s.asset, subjectTokenId(s)] as const };
}

/** What the transaction's record says an adoption did for `account` and
 *  this asset: credited (with the amount), barred the vault (with the
 *  source), or neither. */
export type AdoptRecord = { kind: 'adopted'; amount: bigint; source: Hex } | { kind: 'barred'; source: Hex } | { kind: 'none' };

export function adoptRecorded(logs: readonly Log[], diamond: Hex, account: Hex, s: RecoverSubject): AdoptRecord {
  const ours = (e: { address: string; args: unknown }) => {
    const a = e.args as { account?: Hex; asset?: Hex; tokenId?: bigint };
    return (
      e.address.toLowerCase() === diamond.toLowerCase() &&
      a.account?.toLowerCase() === account.toLowerCase() &&
      a.asset?.toLowerCase() === s.asset.toLowerCase() &&
      a.tokenId === subjectTokenId(s)
    );
  };
  for (const e of parseEventLogs({ abi: DEPOSITORY, logs: logs as Log[], eventName: 'VaultBannedFromAdoption', strict: false })) {
    const a = e.args as { declaredSource?: Hex };
    if (ours(e) && a.declaredSource) return { kind: 'barred', source: a.declaredSource };
  }
  for (const e of parseEventLogs({ abi: DEPOSITORY, logs: logs as Log[], eventName: 'UntrackedAdopted', strict: false })) {
    const a = e.args as { kind?: number | bigint; amount?: bigint; declaredSource?: Hex };
    if (ours(e) && Number(a.kind) === ASSET_TYPE[s.standard] && a.amount !== undefined && a.declaredSource)
      return { kind: 'adopted', amount: a.amount, source: a.declaredSource };
  }
  return { kind: 'none' };
}

/** What the transaction's record says a disowning observed: the amount it
 *  recorded as disowned, or null when it records none for this asset. */
export function disownRecorded(logs: readonly Log[], diamond: Hex, account: Hex, s: RecoverSubject): bigint | null {
  for (const e of parseEventLogs({ abi: DEPOSITORY, logs: logs as Log[], eventName: 'UntrackedDisowned', strict: false })) {
    const a = e.args as { account?: Hex; asset?: Hex; tokenId?: bigint; observedAmount?: bigint };
    if (e.address.toLowerCase() !== diamond.toLowerCase()) continue;
    if (a.account?.toLowerCase() !== account.toLowerCase() || a.asset?.toLowerCase() !== s.asset.toLowerCase()) continue;
    if (a.tokenId !== subjectTokenId(s)) continue;
    if (a.observedAmount !== undefined) return a.observedAmount;
  }
  return null;
}
