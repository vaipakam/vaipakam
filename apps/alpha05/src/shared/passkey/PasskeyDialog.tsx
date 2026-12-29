import { useEffect, useRef, useState } from 'react';
import { formatEther, getAddress, type EIP1193Provider, type PublicClient } from 'viem';
import { useAccount, useConnect, useDisconnect, usePublicClient } from 'wagmi';
import { checkAccount } from '../../chain/passkey/accountCheck';
import { bundlerRoutes } from '../../chain/passkey/bundler';
import { confirmer } from '../../chain/passkey/confirm';
import { injectedSecond, PASSKEY_CONNECTOR_ID } from '../../chain/passkey/connector';
import { assertPasskey, candidatePlans, createPasskey, passkeyRpId, randomSalt } from '../../chain/passkey/credential';
import type { OperationDraft } from '../../chain/passkey/operation';
import { accountAddress, type AccountPlan } from '../../chain/passkey/safeSetup';
import { planOf, readPending, readRecord, recordOf, withAdded, writePending, writeRecord, type PasskeyAccountRecord } from '../../chain/passkey/store';
import { readAddedOwner } from './ownerChange';
import { requireKnownDelegation } from '../tx/delegation';
import { isMainnetChain, rpcProxyOrigin } from '../../chain/endpoints';
import { getSupportedChain, SUPPORTED_CHAINS } from '../../chain/chains';
import { useCopy, type CopyKey } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import { useScreenChain } from '../reads/chainRead';
import { Notice } from '../ui/Notice';
import { deployAccount, deployDraft, findAccount, funded, passkeyControls, type Choice } from './setup';
import { usePasskeySignupGate } from './signupGate';
import { useTheme } from '../../app/ThemeContext';

/** The weak points, in reading order (before creation and in Settings). */
export const WEAK_POINTS: readonly CopyKey[] = [
  'passkey.weakSync',
  'passkey.weakNoSync',
  'passkey.weakDomain',
  'passkey.weakBlind',
  'passkey.weakNoRecovery',
  'passkey.weakFees',
  'passkey.weakRelay',
];

const CHOICES: readonly { choice: Choice; key: CopyKey }[] = [
  { choice: 'alone', key: 'passkey.choiceAlone' },
  { choice: 'protected', key: 'passkey.choiceProtected' },
  { choice: 'second', key: 'passkey.choiceSecond' },
];

type Step =
  | { kind: 'menu' }
  | { kind: 'choose' }
  | { kind: 'fund'; plan: AccountPlan; credentialId: string; draft: OperationDraft; balance: bigint | null }
  | { kind: 'deploying' }
  | { kind: 'done'; choice: Choice | null }
  | { kind: 'owner-found'; record: PasskeyAccountRecord; owner: `0x${string}`; threshold: 1n | 2n }
  | { kind: 'error'; message: string };

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * #4203 — signing in with a passkey: continue with the account this device
 * knows, find one with a synced passkey, or create one. Creation asks for one
 * of three controls (none pre-selected), states the weak points before the
 * passkey is made, shows the account's address and the most its creation can
 * cost, waits for that coin, deploys, and uses the account only once the
 * chain's own state passes the check.
 */
export function PasskeyDialog({ onClose }: { onClose: () => void }) {
  const { text, format } = useCopy();
  const { resolved } = useTheme();
  const screen = useScreenChain();
  const known = readRecord();
  const pending = readPending();
  // The network every step here reads and connects on: the one this device's
  // account was last used on, else the screen's; the menu lets the person
  // pick another (an account exists only on the networks it was created on).
  const [chainId, setChainId] = useState(() => (getSupportedChain(known?.chainId ?? pending?.chainId) ?? screen).chainId);
  const chain = getSupportedChain(chainId) ?? screen;
  const client = usePublicClient({ chainId: chain.chainId }) as PublicClient | undefined;
  const { connectAsync, connectors } = useConnect();
  const { connector: current } = useAccount();
  const { disconnectAsync } = useDisconnect();
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<Step>({ kind: 'menu' });
  const [choice, setChoice] = useState<Choice | null>(null);
  const [second, setSecond] = useState<`0x${string}` | null>(null);
  const [ticked, setTicked] = useState(false);
  const [busy, setBusy] = useState(false);
  // The service's sign-up switch: it decides only whether a NEW account is
  // offered. Continue, find and resume never read it.
  const signup = usePasskeySignupGate();
  const routes = bundlerRoutes(chain.chainId, import.meta.env.VITE_PASSKEY_BUNDLERS, rpcProxyOrigin(import.meta.env), isMainnetChain(chain.chainId));

  useEffect(() => {
    const el = dialog.current;
    if (el && typeof el.showModal === 'function' && !el.open) el.showModal();
  }, []);

  const close = () => {
    dialog.current?.close();
    onClose();
  };
  const fail = (e: unknown) => setStep({ kind: 'error', message: format('passkey.failed', { reason: refusalFromError(e).reason }) });
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const connect = async () => {
    const c = connectors.find((x) => x.id === PASSKEY_CONNECTOR_ID);
    if (!c) throw new Error('The passkey sign-in is not available in this build.');
    // A passkey account already connected is let go first: wagmi will not
    // connect the same connector twice, and the record must never name one
    // account while another is connected.
    if (current?.id === PASSKEY_CONNECTOR_ID) await disconnectAsync({ connector: current });
    await connectAsync({ connector: c, chainId: chain.chainId });
  };
  /** Makes `next` this device's account and connects it; on any failure the
   *  record goes back to what it was, so it never names an account that is
   *  not the connected one. */
  const adopt = async (next: PasskeyAccountRecord) => {
    const before = readRecord();
    writeRecord({ ...next, chainId: chain.chainId });
    try {
      await connect();
    } catch (e) {
      writeRecord(before);
      throw e;
    }
  };

  const find = () =>
    run(async () => {
      if (!client) throw new Error('No network client.');
      const assertion = await assertPasskey(`0x${crypto.getRandomValues(new Uint8Array(32)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '')}`, null);
      const found = await findAccount(client, assertion);
      // Nothing is decided from an account that could not be read: neither
      // that none exists nor that a setup is waiting to be resumed.
      const unread = () => setStep({ kind: 'error', message: format('passkey.findUnread', { chain: chain.name }) });
      if (found.kind === 'unreadable') return unread();
      if (found.kind !== 'match') {
        let refused: string | null = found.kind === 'not-ours' ? found.why : null;
        // An account with an added owner (#4217) is found from the chain
        // too, in the one shape the app makes, and shown before it is used.
        for (const plan of candidatePlans(assertion)) {
          const chainOwner = await readAddedOwner(client, { account: accountAddress(plan), plan, diamond: chain.diamondAddress });
          if (chainOwner.kind === 'found') {
            setStep({ kind: 'owner-found', record: recordOf(accountAddress(plan), assertion.credentialId, plan), owner: chainOwner.added.owner, threshold: chainOwner.added.threshold });
            return;
          }
          if (chainOwner.kind === 'refused' && chainOwner.why === 'unreadable') return unread();
          if (chainOwner.kind === 'refused' && chainOwner.why !== 'no-account') refused = chainOwner.why;
        }
        // Not created yet: an address of this passkey that holds coin and has
        // no code is a setup to resume (the other candidate's address is
        // empty). It is resumed, never taken as an account.
        for (const plan of candidatePlans(assertion)) {
          const address = accountAddress(plan);
          const [code, balance] = await Promise.all([client.getCode({ address }), client.getBalance({ address })]);
          if ((code === undefined || code === '0x') && balance > 0n) {
            await resumeFunding(plan, assertion.credentialId);
            return;
          }
        }
        setStep({ kind: 'error', message: refused === null ? format('passkey.findNone', { chain: chain.name }) : format('passkey.refused', { why: refused }) });
        return;
      }
      await adopt(recordOf(found.account, assertion.credentialId, found.plan));
      setStep({ kind: 'done', choice: null });
    });

  const pickSecond = () =>
    run(async () => {
      const eth = (globalThis as { ethereum?: EIP1193Provider }).ethereum;
      if (!eth) {
        setStep({ kind: 'error', message: text('passkey.secondNone') });
        return;
      }
      const [a] = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
      if (a) setSecond(getAddress(a));
    });

  const create = () =>
    run(async () => {
      if (!client || choice === null) return;
      if (choice === 'second' && second === null) return;
      // The switch may have closed while the choices were open: no new
      // passkey is made then (nothing has been created or funded yet).
      if (signup !== 'open') {
        setStep({ kind: 'menu' });
        return;
      }
      const salt = randomSalt();
      const made = await createPasskey({ salt, second: choice === 'second' ? second : null, label: `Vaipakam ${chain.name}` });
      const plan: AccountPlan = { key: made.key, salt, second: choice === 'second' ? second : null };
      if (plan.second !== null && (await passkeyControls(client, plan.second, accountAddress(plan), plan.key)) !== null) {
        setStep({ kind: 'error', message: text('passkey.secondRefused') });
        return;
      }
      // Kept before the address is shown, so funding it is never lost track of.
      writePending(recordOf(accountAddress(plan), made.credentialId, plan, chain.chainId));
      await resumeFunding(plan, made.credentialId);
    });

  async function resumeFunding(plan: AccountPlan, credentialId: string): Promise<void> {
    if (!client) throw new Error('No network client.');
    writePending(recordOf(accountAddress(plan), credentialId, plan, chain.chainId));
    const draft = await deployDraft(client, chain.chainId, plan, routes);
    setStep({ kind: 'fund', plan, credentialId, draft, balance: null });
  }
  const resume = () =>
    run(async () => {
      if (pending === null) return;
      if (!client) throw new Error('No network client.');
      const plan = planOf(pending);
      const code = await client.getCode({ address: pending.account });
      // Already created (on this network): the account check decides, as for Find.
      if (code !== undefined && code !== '0x') {
        const check = await checkAccount(client, pending.account, plan);
        if (!check.ok) {
          setStep({ kind: 'error', message: format('passkey.refused', { why: check.refusal.why }) });
          return;
        }
        await adopt(pending);
        writePending(null);
        setStep({ kind: 'done', choice: null });
        return;
      }
      await resumeFunding(plan, pending.credentialId);
    });

  // While funding: read the balance until it covers the most creation can cost.
  useEffect(() => {
    if (step.kind !== 'fund' || !client) return;
    let live = true;
    void (async () => {
      while (live) {
        try {
          const f = await funded(client, step.draft);
          if (live) setStep((s) => (s.kind === 'fund' ? { ...s, balance: f.balance } : s));
        } catch {
          // A failed read is retried; the balance shown stays the last read.
        }
        await pause(5_000);
      }
    })();
    return () => {
      live = false;
    };
  }, [step.kind, client]); // eslint-disable-line react-hooks/exhaustive-deps

  const deploy = () =>
    run(async () => {
      if (step.kind !== 'fund' || !client) return;
      const { plan, credentialId } = step;
      // Fees move while the coin arrives: the operation is built again now.
      const draft = await deployDraft(client, chain.chainId, plan, routes);
      // #3434: no signature from a co-signer delegated to a contract not
      // confirmed here; one whose code could not be read is stated in the
      // confirmation.
      const second = plan.second;
      const unreadDelegation = second !== null && (await requireKnownDelegation((a) => client.getCode(a), chain.chainId, second)) ? [second] : [];
      if (!(await confirmer().operation({ draft, relayAvailable: routes.length > 0, second: plan.second, unreadDelegation }))) return;
      setStep({ kind: 'deploying' });
      const outcome = await deployAccount({
        client,
        chainId: chain.chainId,
        plan,
        draft,
        routes,
        signers: {
          passkey: async (h) => (await assertPasskey(h, credentialId)).signature,
          second:
            plan.second === null
              ? null
              : await injectedSecond(plan.second).then((s) => ({ address: s.address, signTypedData: (td) => s.signTypedData(td as never) })),
        },
        selfSend: (req) => confirmer().selfSend({ chainId: chain.chainId, ...req }),
      });
      if (outcome.kind === 'refused') {
        setStep({ kind: 'error', message: format('passkey.refused', { why: outcome.refusal.why }) });
        return;
      }
      if (outcome.kind === 'failed') {
        setStep({ kind: 'error', message: text(outcome.reason === 'expired' ? 'passkey.expired' : 'passkey.callFailed') });
        return;
      }
      await adopt(recordOf(accountAddress(plan), credentialId, plan));
      writePending(null);
      setStep({ kind: 'done', choice });
    });

  const coin = chain.nativeGasSymbol;
  return (
    <dialog ref={dialog} className="terms-prompt" aria-labelledby="passkey-title" data-testid="passkey-dialog" onCancel={() => onClose()}>
      {/* The stacked brand logo heads the sign-in card in the resolved
          theme's colourway; the title below stays the dialog's name. */}
      <img src={resolved === 'dark' ? '/logo-stacked-dark.svg' : '/logo-stacked-light.svg'} alt="" className="signin-logo" width={120} height={103} />
      <h2 id="passkey-title">{text('passkey.title')}</h2>
      {step.kind === 'menu' && (
        <>
          <p className="tier-a">{text('passkey.lead')}</p>
          {pending && pending.account !== known?.account && <p className="tier-a">{text('passkey.pendingNote')}</p>}
          <label className="tier-b">
            {text('passkey.network')}{' '}
            <select value={chainId} disabled={busy} onChange={(e) => setChainId(Number(e.target.value))} data-testid="passkey-network">
              {SUPPORTED_CHAINS.map((c) => (
                <option key={c.chainId} value={c.chainId}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <p className="actions">
            {known && (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(async () => (await adopt(known), setStep({ kind: 'done', choice: null })))} data-testid="passkey-continue">
                {text('passkey.continue')}
              </button>
            )}
            {pending && pending.account !== known?.account && (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void resume()} data-testid="passkey-resume">
                {text('passkey.resume')}
              </button>
            )}
            <button type="button" className="btn" disabled={busy} onClick={() => void find()} data-testid="passkey-find">
              {text('passkey.find')}
            </button>
            {signup === 'open' && (
              <button type="button" className="btn" disabled={busy} onClick={() => setStep({ kind: 'choose' })} data-testid="passkey-create">
                {text('passkey.create')}
              </button>
            )}
          </p>
          {signup === 'checking' && <p className="tier-b" data-testid="passkey-signup-checking">{text('passkey.signupChecking')}</p>}
          {signup === 'closed' && <p className="tier-a" data-testid="passkey-signup-closed">{text('passkey.signupClosed')}</p>}
          {signup === 'unknown' && <p className="tier-a" data-testid="passkey-signup-unknown">{text('passkey.signupUnknown')}</p>}
        </>
      )}
      {step.kind === 'choose' && (
        <>
          <fieldset data-testid="passkey-choices">
            <legend>{text('passkey.chooseTitle')}</legend>
            <p className="tier-b">{text('passkey.chooseLead')}</p>
            {CHOICES.map((c) => (
              <label key={c.choice} className="passkey-choice">
                <input type="radio" name="passkey-choice" checked={choice === c.choice} onChange={() => setChoice(c.choice)} data-testid={`passkey-choice-${c.choice}`} />
                <span>
                  {c.choice === 'protected' && <strong>{text('passkey.recommended')}. </strong>}
                  {text(c.key)}
                </span>
              </label>
            ))}
          </fieldset>
          {choice === 'second' && (
            <p className="tier-b">
              {second ? format('passkey.secondIs', { address: second }) : null}{' '}
              <button type="button" className="btn" disabled={busy} onClick={() => void pickSecond()} data-testid="passkey-second-connect">
                {text('passkey.secondConnect')}
              </button>
            </p>
          )}
          <h3>{text('passkey.weakTitle')}</h3>
          <ul className="consequences tier-a" data-testid="passkey-weak-points">
            {WEAK_POINTS.map((k) => (
              <li key={k}>{k === 'passkey.weakDomain' ? format(k, { host: passkeyRpId() }) : text(k)}</li>
            ))}
          </ul>
          <p>
            <label>
              <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} data-testid="passkey-weak-tick" /> {text('passkey.tick')}
            </label>
          </p>
          <p className="actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !ticked || choice === null || (choice === 'second' && second === null)}
              onClick={() => void create()}
              data-testid="passkey-make"
            >
              {busy ? text('passkey.waitingPasskey') : text('passkey.createPasskey')}
            </button>
          </p>
        </>
      )}
      {step.kind === 'fund' && (
        <>
          <h3>{text('passkey.fundTitle')}</h3>
          <p className="tier-a">{format('passkey.fundLead', { amount: formatEther(step.draft.maxCost), coin, chain: chain.name })}</p>
          <p className="tier-b">
            {text('passkey.fundAddress')}: <code data-testid="passkey-fund-address">{step.draft.op.sender}</code>
          </p>
          <p className="tier-b" role="status">
            {step.balance === null ? text('passkey.fundWaiting') : format('passkey.fundBalance', { amount: formatEther(step.balance), coin })}
          </p>
          <p className="actions">
            <button type="button" className="btn btn-primary" disabled={busy || step.balance === null || step.balance < step.draft.maxCost} onClick={() => void deploy()} data-testid="passkey-deploy">
              {format('passkey.deploy', { chain: chain.name })}
            </button>
          </p>
        </>
      )}
      {step.kind === 'deploying' && (
        <p className="tier-b" role="status">
          {text('passkey.deploying')}
        </p>
      )}
      {step.kind === 'done' && (
        <>
          <Notice tone="ok" tier="B">
            {text('passkey.ready')}
          </Notice>
          {step.choice === 'protected' && <p className="tier-a">{text('passkey.protectedNext')}</p>}
        </>
      )}
      {step.kind === 'owner-found' && (
        <div data-testid="passkey-owner-found">
          <p className="tier-a">
            {format('passkey.foundOwner', { chain: chain.name, owner: step.owner, threshold: String(step.threshold) })}{' '}
            {text(step.threshold === 1n ? 'passkey.ownerThreshold1' : 'passkey.ownerThreshold2')}
          </p>
          <p className="actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await adopt(withAdded(step.record, chain.chainId, { owner: step.owner, threshold: step.threshold }));
                  setStep({ kind: 'done', choice: null });
                })
              }
              data-testid="passkey-owner-found-continue"
            >
              {text('passkey.continue')}
            </button>
          </p>
        </div>
      )}
      {step.kind === 'error' && (
        <Notice tone="danger" tier="A">
          {step.message}
        </Notice>
      )}
      <p className="actions">
        <button type="button" className="btn" onClick={close}>
          {text('passkey.close')}
        </button>
      </p>
    </dialog>
  );
}
