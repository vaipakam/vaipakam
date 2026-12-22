import { useEffect, useState } from 'react';
import { toString as qrSvg } from 'qrcode';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { Notice } from '../ui/Notice';

/**
 * A link that carries its content in the fragment (a private order, #4204; a
 * shared list, #4811), with a copy button and a scannable code of the same
 * link. The code is drawn here, from the link alone; nothing is sent
 * anywhere to draw it. `id` names the content, so the link is written once
 * per item even when its object is rebuilt each render.
 */
export function LinkShare({
  id,
  make,
  failedKey,
  testId,
  copy,
}: {
  id: string;
  make: () => Promise<string>;
  failedKey: CopyKey;
  testId: string;
  copy: Pick<CopyAccess, 'text'>;
}) {
  const { text } = copy;
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  const [made, setMade] = useState<{ hash: string; link: string | null; svg: string | null } | null>(null);
  const hash = id;

  // The link is written (compressed) and its code drawn here, once per order.
  useEffect(() => {
    let live = true;
    make().then(
      (link) =>
        qrSvg(link, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#000000', light: '#ffffff' } }).then(
          (svg) => live && setMade({ hash, link, svg }),
          () => live && setMade({ hash, link, svg: null }),
        ),
      () => live && setMade({ hash, link: null, svg: null }),
    );
    return () => {
      live = false;
    };
    // The id names the content; its object may be rebuilt each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hash]);
  const drawn = made !== null && made.hash === hash ? made : null;
  const link = drawn?.link ?? null;

  const doCopy = () => {
    if (link === null) return;
    const clip = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (!clip) {
      setCopied('failed');
      return;
    }
    clip.writeText(link).then(
      () => setCopied('yes'),
      () => setCopied('failed'),
    );
  };

  if (drawn === null) return <p className="tier-b">{text('privateLink.making')}</p>;
  if (link === null) {
    return (
      <Notice tone="danger" tier="A">
        {text(failedKey)}
      </Notice>
    );
  }
  return (
    <div className="private-link" data-testid={`${testId}`}>
      <label className="field">
        <span>{text('privateLink.linkLabel')}</span>
        <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} spellCheck={false} data-testid={`${testId}-url`} />
      </label>
      <p className="actions">
        <button type="button" className="btn btn-primary" onClick={doCopy} data-testid={`${testId}-copy`}>
          {text('privateLink.copy')}
        </button>
        {copied !== null && (
          <span className="tier-b" aria-live="polite" data-testid={`${testId}-copied`}>
            {text(copied === 'yes' ? 'privateLink.copied' : 'privateLink.copyFailed')}
          </span>
        )}
      </p>
      {drawn.svg !== null && (
        <img
          className="private-link-qr"
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawn.svg)}`}
          alt={text('privateLink.qrAlt')}
          width={220}
          height={220}
          data-testid={`${testId}-qr`}
        />
      )}
      {drawn.svg === null && <p className="tier-b">{text('privateLink.qrFailed')}</p>}
      <p className="tier-b">{text('privateLink.fragmentNote')}</p>
    </div>
  );
}
