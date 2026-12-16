/**
 * #4431 (Security, #4636 r2) — in the chain-only copy, the routed screens
 * are keyed on the read-again generation. When the read source changes (a
 * wallet connects, leaves or switches network) or the user reads again,
 * every screen under the router remounts: forms and other component state
 * holding a figure read earlier are dropped with the query cache, and
 * re-filled from reads through the current source. The wallet connection,
 * the route and the language sit above the key and survive.
 *
 * If the user had typed into the screen since the last read-again, a
 * one-line notice says the figures were read again and the form was reset.
 * The hosted app renders its children unchanged.
 */
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { copy } from '../content/copy';
import { StandingApprovalNotice } from './StandingApprovalNotice';
import { onReadAgain, subscribeWalletReadSource, walletReadGeneration } from './walletReads';

export function ReadSourceRemount({ children }: { children: ReactNode }) {
  if (!__CHAIN_ONLY__) return <>{children}</>;
  return <ChainOnlyRemount>{children}</ChainOnlyRemount>;
}

/** Exported for its test; the app reaches it through `ReadSourceRemount`. */
export function ChainOnlyRemount({ children }: { children: ReactNode }) {
  const generation = useSyncExternalStore(subscribeWalletReadSource, walletReadGeneration);
  const { pathname } = useLocation();
  const typed = useRef(false);
  const shownOn = useRef(pathname);
  // The route the notice was raised on; it shows only while that route is open.
  const [resetOn, setResetOn] = useState<string | null>(null);
  useEffect(() => {
    shownOn.current = pathname;
  }, [pathname]);

  // Typing anywhere on the page marks the screen as holding the user's own
  // text; the mark is read, then cleared, at each read-again.
  useEffect(() => {
    const mark = () => {
      typed.current = true;
    };
    document.addEventListener('input', mark, true);
    return () => document.removeEventListener('input', mark, true);
  }, []);
  useEffect(
    () =>
      onReadAgain(() => {
        if (typed.current) setResetOn(shownOn.current);
        typed.current = false;
      }),
    [],
  );
  // The notice belongs to the screen it was shown on.
  const formReset = resetOn !== null && resetOn === pathname;

  return (
    <>
      {formReset ? (
        <div className="banner banner-info" role="status" data-testid="chain-only-form-reset">
          {copy.chainOnlyCopy.formReset}
        </div>
      ) : null}
      <StandingApprovalNotice />
      <Fragment key={generation}>{children}</Fragment>
    </>
  );
}
