import type { PlayerState } from './state.js';

type Listeners = PlayerState['listeners'];
type Listener = (event: never) => void;

// Stepping only reads size until a topic has a subscriber. A subscribed topic
// keeps its own Set, including during delivery and after the last removal.
const empty = new Set<never>();

export function createListeners(): Listeners {
  return { event: empty, complete: empty };
}

export function subscribe(listeners: Listeners, type: keyof Listeners, listener: Listener): () => void {
  if (listeners[type] === empty) listeners[type] = new Set<never>();
  const set = listeners[type] as Set<Listener>;
  set.add(listener);
  return () => set.delete(listener);
}
