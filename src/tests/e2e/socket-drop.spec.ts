import type { Page } from '@playwright/test';
import { test, expect } from 'foundry-test';

/**
 * Foundry reloads a client whose socket was gone for 5 seconds. A shorter drop leaves the page
 * open, and the reply to a write that was under way never comes, though the server saved it.
 */
type Ids = { sceneId: string; actorId: string };

async function deployTroop(gmPage: Page): Promise<Ids> {
  const ids = await gmPage.evaluate(async () => {
    const scene = await CONFIG.Scene.documentClass.create({
      name: '__e2e_drop_scene', width: 4000, height: 3000, grid: { type: 1, size: 100 }, padding: 0,
    });
    const actor = await CONFIG.Actor.documentClass.create({
      name: '__e2e_drop_troop',
      type: 'npc',
      system: {
        traits: { value: ['troop'], rarity: 'common', size: { value: 'grg' } },
        attributes: { hp: { value: 90, max: 90, temp: 0, details: '' }, speed: { value: 25, otherSpeeds: [] } },
        details: { level: { value: 5 } },
      },
      prototypeToken: { actorLink: true },
    });
    const tokenDoc = await actor.getTokenDocument({ x: 1000, y: 1000 });
    await scene.createEmbeddedDocuments('Token', [tokenDoc.toObject()]);
    await scene.activate();
    return { sceneId: scene.id, actorId: actor.id };
  });
  await gmPage.waitForFunction(
    ({ sceneId }) => canvas?.ready && canvas.scene?.id === sceneId && canvas.scene.tokens.size === 4,
    ids,
    { timeout: 20_000 },
  );
  return ids;
}

/** Drops the socket for a moment once the next write that raises `hook` has left for the server. */
const dropAfter = (gmPage: Page, hook: string, mirrored: boolean) =>
  gmPage.evaluate(({ hook, mirrored }) => {
    const { socket } = game;
    (window as any).__e2eDropped = new Promise<void>((resolve) => {
      const id = Hooks.on(hook, (...args: any[]) => {
        if (!!args.at(-2).pf2eTrooperSync !== mirrored) return;
        Hooks.off(hook, id);
        socket.io.engine.once('flush', () => {
          socket.once('disconnect', () => setTimeout(() => socket.connect(), 300));
          socket.once('connect', () => resolve());
          socket.io.engine.close();
        });
      });
    });
  }, { hook, mirrored });

const dropped = (gmPage: Page) => gmPage.evaluate(() => (window as any).__e2eDropped);

const onFirstSegment = (gmPage: Page, ids: Ids, change: { condition?: string; hp?: number }) =>
  gmPage.evaluate(({ sceneId, change }) => {
    const { actor } = game.scenes.get(sceneId).tokens.contents[0];
    // A lost reply leaves the caller's own promise pending, so nothing here waits for it.
    if (change.condition) void actor.increaseCondition(change.condition);
    if (change.hp !== undefined) void actor.update({ 'system.attributes.hp.value': change.hp });
  }, { ...ids, change });

const summary = (gmPage: Page, ids: Ids, from: 'client' | 'server') =>
  gmPage.evaluate(async ({ sceneId, actorId, from }) => {
    const read = async (cls: any, id: string) => (await (CONFIG as any).DatabaseBackend.get(cls, { query: { _id: id } }, game.user))[0];
    const scene = from === 'client' ? game.scenes.get(sceneId) : await read(CONFIG.Scene.documentClass, sceneId);
    const base = from === 'client' ? game.actors.get(actorId) : await read(CONFIG.Actor.documentClass, actorId);
    return [base, ...scene.tokens.contents.map((t: any) => t.actor)].map((actor: any) => ({
      hp: actor.system.attributes.hp.value,
      items: actor.items.map((i: any) => i.slug).sort(),
    }));
  }, { ...ids, from });

const everyPeer = (hp: number, ...items: string[]) => Array.from({ length: 5 }, () => ({ hp, items: items.sort() }));

async function expectConverged(gmPage: Page, ids: Ids, expected: ReturnType<typeof everyPeer>): Promise<void> {
  await expect.poll(() => summary(gmPage, ids, 'client'), { timeout: 15_000 }).toEqual(expected);
  expect(await summary(gmPage, ids, 'server')).toEqual(expected);
}

test.describe('A short socket drop during a troop sync', () => {
  test.afterEach(async ({ gmPage }) => {
    await gmPage.evaluate(async () => {
      for (const s of [...game.scenes].filter((s: any) => s.name.startsWith('__e2e_drop'))) await s.delete();
      for (const a of [...game.actors].filter((a: any) => a.name.startsWith('__e2e_drop'))) await a.delete();
    });
  });

  test('a lost copy of a condition still reaches every segment, and later changes sync', async ({ gmPage }) => {
    const ids = await deployTroop(gmPage);
    await dropAfter(gmPage, 'preCreateItem', true);
    await onFirstSegment(gmPage, ids, { condition: 'sickened' });
    await dropped(gmPage);
    await expectConverged(gmPage, ids, everyPeer(90, 'sickened'));

    await onFirstSegment(gmPage, ids, { condition: 'clumsy' });
    await expectConverged(gmPage, ids, everyPeer(90, 'sickened', 'clumsy'));
  });

  test('a lost copy of damage reaches the world actor', async ({ gmPage }) => {
    const ids = await deployTroop(gmPage);
    await dropAfter(gmPage, 'preUpdateActor', true);
    await onFirstSegment(gmPage, ids, { hp: 80 });
    await dropped(gmPage);
    await expectConverged(gmPage, ids, everyPeer(80));
  });

  test('a lost Troop Reduced effect lands once on every segment', async ({ gmPage }) => {
    const ids = await deployTroop(gmPage);
    await dropAfter(gmPage, 'preCreateItem', false);
    await onFirstSegment(gmPage, ids, { hp: 50 });
    await dropped(gmPage);
    await expectConverged(gmPage, ids, everyPeer(50, 'troop-reduced-3-segments'));
  });
});
