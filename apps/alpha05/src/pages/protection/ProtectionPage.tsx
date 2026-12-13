import { Link, useSearchParams } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { useOwnStateClient } from '../../chain/ownRail';
import { getSupportedChain } from '../../chain/chains';
import { AddressBookSection, useAddressBook } from '../../shared/address/AddressBook';
import { useKnownAddresses } from '../../shared/address/knownAddresses';
import { ProveControl } from '../../shared/address/ProveControl';
import { useCopy } from '../../shared/copy/useCopy';
import { AcceptSigner } from '../../shared/protection/AcceptSigner';
import { DestinationsSection } from '../../shared/protection/Destinations';
import { readDestinationFacts } from '../../shared/protection/destinations';
import { SignersSection } from '../../shared/protection/Signers';
import { SignRecovery } from '../../shared/protection/SignRecovery';
import { parseRecoveryRequest } from '../../shared/protection/recovery';
import { readSignerFacts } from '../../shared/protection/signers';
import { ProtectionLevel } from '../../shared/protection/ProtectionLevel';
import { ReadySection } from '../../shared/protection/ReadySection';
import { readReadyPosture } from '../../shared/protection/presetRead';
import { readSafetyFacts } from '../../shared/protection/safety';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { OwnStamp } from '../../shared/ui/OwnStamp';

type Hex = `0x${string}`;
const NO_BOOK_ACCOUNT = '0x0000000000000000000000000000000000000000' as Hex;

/**
 * Protection (ACC-41, #3415, RB-ADDRESS-GUARD): where the connected wallet's
 * protected payouts may go, and the saved addresses a destination is chosen
 * from, and the secondary signers. A link with `?prove=` opens the signing
 * side of an address proof, for the wallet that holds the address; a link
 * with `?signer=` opens the accepting side of a signer request, for the
 * wallet that was asked; a link with `rr_*` opens the signing side of a
 * recovery address request (#3246 part 2). Protected mode itself and locking stay on the
 * Vault page. The protection level (#3345) opens the page: the preset the
 * account meets now and the steps toward the one the reader picks.
 */
export function ProtectionPage() {
  const { text } = useCopy();
  const [params] = useSearchParams();
  const prove = params.get('prove');
  const signerFor = params.get('signer');
  const recoveryAsked = params.has('rr_chain') || params.has('rr_account') || params.has('rr_recovery');
  const { status, chainId } = useAccount();
  const connected = status === 'connected';
  const chain = connected ? getSupportedChain(chainId) : null;
  const own = useOwnStateClient();
  const ready = chain !== null && own !== null;
  const diamond = chain?.diamondAddress ?? NO_BOOK_ACCOUNT;
  const facts = useOwnRead(['protection', 'destinations', diamond], (c) => readDestinationFacts(c, diamond, own!.account), { enabled: ready });
  const signers = useOwnRead(['protection', 'signers', diamond], (c) => readSignerFacts(c, diamond, own!.account), { enabled: ready });
  const safety = useOwnRead(['protection', 'safety', diamond], (c) => readSafetyFacts(c, diamond, own!.account), { enabled: ready });
  const readyBalance = useOwnRead(['protection', 'ready', diamond], (c) => readReadyPosture(c, diamond, own!.account), { enabled: ready });
  const book = useAddressBook(chain?.chainId ?? 0, own?.account ?? NO_BOOK_ACCOUNT);
  const known = useKnownAddresses({
    chainId: chain?.chainId ?? 0,
    chainName: chain?.name ?? '',
    diamond,
    account: own?.account ?? NO_BOOK_ACCOUNT,
    book,
    enabled: ready,
  });
  return (
    <main className="page protection" aria-labelledby="protection-title">
      <h1 id="protection-title">{text('protection.title')}</h1>
      <p className="tier-b">{text('protection.lead')}</p>
      {prove !== null && <ProveControl code={prove} />}
      {recoveryAsked && <SignRecovery request={parseRecoveryRequest(params)} />}
      {signerFor !== null && <AcceptSigner accountParam={signerFor} chainParam={params.get('chain')} />}
      {!connected && <p className="tier-b">{text('protection.connectPrompt')}</p>}
      {connected && chain === null && <p className="tier-b">{text('positions.unsupportedChain')}</p>}
      {ready && (
        <>
          <OwnStamp reads={[facts, signers, safety, readyBalance]} />
          <ProtectionLevel safety={safety} signers={signers} ready={readyBalance} destinations={facts} />
          <DestinationsSection chain={chain} own={own} facts={facts} book={book} />
          <SignersSection chain={chain} own={own} facts={signers} book={book} />
          <ReadySection chain={chain} own={own} ready={readyBalance} safety={safety} />
          <AddressBookSection chain={chain} own={own} known={known} />
          <p className="tier-b">
            <Link to="/vault">{text('protection.backToVault')}</Link>
          </p>
          <p className="tier-b">{text('protection.later')}</p>
        </>
      )}
    </main>
  );
}
