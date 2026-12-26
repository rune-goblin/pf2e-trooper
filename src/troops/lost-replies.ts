import type { NPCPF2e } from 'foundry-pf2e';

// Foundry keeps the page open through a socket drop under 5 seconds, and a reply lost in
// the drop leaves its write pending for good. The server may have saved that write, and it
// answers later ones with what differs from its own copy, so the client has to take on the
// server's copy before it writes again.

/** Socket.io sends what it buffered during a drop once it is back; those replies need time to arrive. */
export const REPLY_GRACE_MS = 5000;

export class ReplyLost extends Error {}

interface Socket {
  on(event: 'connect', listener: () => void): void;
  off(event: 'connect', listener: () => void): void;
}

interface ServerDocument {
  id: string;
  _source: object;
  delta?: { _source: object };
}

type AdoptsSource = { updateSource(changes: object, options: object): object };
type AnnouncesUpdate = { _onUpdate(changed: object, options: object, userId: string): void };

/** Rejects with ReplyLost once a reconnect has left `request` unanswered. */
export async function answered<T>(request: Promise<T>): Promise<T> {
  const socket = game.socket as unknown as Socket;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onReconnect = (): void => {};
  const lost = new Promise<never>((_resolve, reject) => {
    onReconnect = () => {
      clearTimeout(timer);
      timer = setTimeout(() => reject(new ReplyLost()), REPLY_GRACE_MS);
    };
    socket.on('connect', onReconnect);
  });
  return Promise.race([request, lost]).finally(() => {
    clearTimeout(timer);
    socket.off('connect', onReconnect);
  });
}

/**
 * Runs `write`, which passes each of its requests through `answered`. After a lost reply it
 * runs again from the server's copy of `target`, so `write` must plan from the target's
 * current state. `options` mark the update that announces that copy. Resolves to whether a
 * reply was lost.
 */
export async function writeThroughDrops(target: NPCPF2e, options: object, write: () => Promise<void>): Promise<boolean> {
  for (let lost = false; ; lost = true) {
    try {
      await write();
      return lost;
    } catch (error) {
      if (!(error instanceof ReplyLost)) throw error;
    }
    if (!(await adoptServerCopy(target, options))) return true;
  }
}

/** False when the server no longer holds the actor. */
async function adoptServerCopy(target: NPCPF2e, options: object): Promise<boolean> {
  const { token } = target;
  const server = await readFromServer(token ?? target, token?.parent);
  const source = token ? server?.delta?._source : server?._source;
  if (!source) return false;

  const document = (token ? token.delta : target) as unknown as AdoptsSource & AnnouncesUpdate;
  const changed = document.updateSource(foundry.utils.deepClone(source), { recursive: false });
  document._onUpdate(changed, options, game.user.id);
  // An ActorDelta raises the hook for its synthetic actor itself.
  if (!token) Hooks.callAll('updateActor', target, changed, options, game.user.id);
  return true;
}

async function readFromServer(document: object & { id: string }, parent?: object | null): Promise<ServerDocument | undefined> {
  const backend = (CONFIG as unknown as {
    DatabaseBackend: { get(type: unknown, operation: object, user: unknown): Promise<ServerDocument[]> };
  }).DatabaseBackend;
  for (;;) {
    try {
      const query = { _id: document.id };
      const found = await answered(backend.get(document.constructor, { query, ...(parent && { parent }) }, game.user));
      // For an embedded document the server ignores the query and returns the whole collection.
      return found.find((d) => d.id === document.id);
    } catch (error) {
      if (!(error instanceof ReplyLost)) throw error;
    }
  }
}
