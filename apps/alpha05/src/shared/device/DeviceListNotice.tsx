import { useState } from 'react';
import { useCopy } from '../copy/useCopy';
import { Notice } from '../ui/Notice';
import type { DeviceRecord } from './deviceStore';

/**
 * What a list kept on this device cannot show: that the whole list cannot be
 * read, with "Start a new list" as its own step on a second press, or how many
 * rows are kept unchanged without being shown. Nothing when all of it was read.
 */
export function DeviceListNotice({ of, record, onStartNew }: { of: 'contacts' | 'lists'; record: DeviceRecord<unknown>; onStartNew: () => void }) {
  const { text, format } = useCopy();
  const [confirming, setConfirming] = useState(false);
  if (record.state === 'ok')
    return record.aside.length === 0 ? null : (
      <div data-testid={`device-${of}-aside`}>
        <Notice tone="warn" tier="A">{format(of === 'contacts' ? 'deviceList.contactsAside' : 'deviceList.listsAside', { count: String(record.aside.length) })}</Notice>
      </div>
    );
  return (
    <div data-testid={`device-${of}-unread`}>
      <Notice tone="danger" tier="A">{text(of === 'contacts' ? 'deviceList.contactsUnread' : 'deviceList.listsUnread')}</Notice>
      <p className="tier-a">{text('deviceList.startNewNote')}</p>
      <p className="actions">
        {confirming ? (
          <>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setConfirming(false);
                onStartNew();
              }}
              data-testid={`device-${of}-start-confirm`}
            >
              {text('deviceList.startNewConfirm')}
            </button>
            <button type="button" className="btn" onClick={() => setConfirming(false)}>
              {text('deviceList.keepOld')}
            </button>
          </>
        ) : (
          <button type="button" className="btn" onClick={() => setConfirming(true)} data-testid={`device-${of}-start`}>
            {text('deviceList.startNew')}
          </button>
        )}
      </p>
    </div>
  );
}
