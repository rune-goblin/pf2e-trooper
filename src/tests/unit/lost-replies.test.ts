import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { REPLY_GRACE_MS, answered, writeThroughDrops } from '@/troops/lost-replies';

const never = () => new Promise<never>(() => {});

let socket: EventEmitter;
let onServer: { id: string; _source: { hp: number } }[];
let announced: unknown[][];

function troopActor() {
  const actor = {
    id: 'troop',
    hp: 90,
    updateSource: (source: { hp: number }) => { actor.hp = source.hp; return source; },
    _onUpdate: () => {},
  };
  return actor;
}

const dropFor = async (ms: number) => {
  socket.emit('connect');
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
  vi.useFakeTimers();
  socket = new EventEmitter();
  announced = [];
  onServer = [{ id: 'other', _source: { hp: 1 } }, { id: 'troop', _source: { hp: 50 } }];
  vi.stubGlobal('game', { socket, user: { id: 'gm' } });
  vi.stubGlobal('CONFIG', { DatabaseBackend: { get: async () => onServer } });
  vi.stubGlobal('Hooks', { callAll: (...args: unknown[]) => announced.push(args) });
  vi.stubGlobal('foundry', { utils: { deepClone: structuredClone } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ['waits for a slow server while the socket stays up', false, REPLY_GRACE_MS * 10],
  ['takes a reply that arrives soon after a reconnect', true, REPLY_GRACE_MS - 1],
])('%s', async (_name, reconnects, delay) => {
  const request = answered(new Promise((resolve) => setTimeout(() => resolve('saved'), delay)));
  if (reconnects) socket.emit('connect');
  await vi.advanceTimersByTimeAsync(delay);
  await expect(request).resolves.toBe('saved');
  expect(socket.listenerCount('connect')).toBe(0);
});

it('writes again from the server copy after each lost reply', async () => {
  const actor = troopActor();
  const seen: number[] = [];
  const replies = [never, never, async () => {}];
  const write = writeThroughDrops(actor as never, { mirrored: true }, async () => {
    seen.push(actor.hp);
    await answered(replies.shift()!());
  });
  await dropFor(REPLY_GRACE_MS);
  onServer[1]._source.hp = 40;
  await dropFor(REPLY_GRACE_MS);
  await expect(write).resolves.toBe(true);
  expect(seen).toEqual([90, 50, 40]);
  expect(announced[0]).toEqual(['updateActor', actor, { hp: 50 }, { mirrored: true }, 'gm']);
});

it('gives up on an actor that was deleted meanwhile, and passes a refusal on', async () => {
  onServer = [];
  const write = vi.fn(() => answered(never()));
  const gone = writeThroughDrops(troopActor() as never, {}, write);
  await dropFor(REPLY_GRACE_MS);
  await expect(gone).resolves.toBe(true);
  expect(write).toHaveBeenCalledTimes(1);
  await expect(writeThroughDrops(troopActor() as never, {}, async () => { throw new Error('refused'); })).rejects.toThrow('refused');
});
