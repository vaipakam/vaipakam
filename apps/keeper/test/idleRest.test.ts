import { describe, expect, it, vi } from 'vitest';
import { IDLE_REST_MS, IdleRest } from '../src/idleRest';

const MINUTE = 60_000;
const chain = { id: 84532, diamond: '0xAb' };
const tick = (ms: number) => ({ scheduledTimeMs: ms, deadlineMs: ms + 30_000 });

describe('a pass rests on a network only when it knows nothing waits', () => {
  it('rests for half an hour after a look that found nothing, then looks again', async () => {
    const rest = new IdleRest();
    const look = vi.fn(async () => true);
    for (let at = 0; at < 2 * IDLE_REST_MS; at += MINUTE) await rest.run(tick(at), chain, look);
    expect(look).toHaveBeenCalledTimes(2);
  });

  it('looks every tick while work waits', async () => {
    const rest = new IdleRest();
    const look = vi.fn(async () => false);
    for (let i = 0; i < 5; i++) await rest.run(tick(i * MINUTE), chain, look);
    expect(look).toHaveBeenCalledTimes(5);
  });

  it('looks again the next tick after a look that failed, and lets the failure out', async () => {
    const rest = new IdleRest();
    await expect(rest.run(tick(0), chain, async () => { throw new Error('down'); })).rejects.toThrow('down');
    const look = vi.fn(async () => true);
    await rest.run(tick(MINUTE), chain, look);
    expect(look).toHaveBeenCalledTimes(1);
  });

  it('keeps each network, and each Diamond on it, apart', async () => {
    const rest = new IdleRest();
    await rest.run(tick(0), chain, async () => true);
    const look = vi.fn(async () => true);
    await rest.run(tick(MINUTE), { ...chain, id: 97 }, look);
    await rest.run(tick(MINUTE), { ...chain, diamond: '0xcd' }, look);
    await rest.run(tick(MINUTE), { ...chain, diamond: '0xaB' }, look);
    expect(look).toHaveBeenCalledTimes(2);
  });
});
