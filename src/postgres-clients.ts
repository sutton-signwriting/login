import type { ClientBase } from "pg";

// pg-pool can resolve end() after removing idle clients but before their sockets close.
export function postgresClients() {
  const pending = new Set<Promise<void>>();
  function connected(client: ClientBase) {
    const closed = new Promise<void>(resolve => client.once("end", resolve));
    pending.add(closed);
    void closed.then(() => pending.delete(closed));
  }
  return { connected, disconnected: () => Promise.all(pending) };
}
