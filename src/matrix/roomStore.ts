/** A small database with one record for each chat of each account. */
export interface RoomStore<T> {
  put(userId: string, roomId: string, value: T): Promise<unknown>;
  get(userId: string, roomId: string): Promise<T | undefined>;
  all(userId: string): Promise<[string, T][]>;
  forget(userId: string, roomId?: string): Promise<unknown>;
}
export function roomStore<T>(name: string): RoomStore<T> {
  const STORE = "rooms";
  let db: Promise<IDBDatabase> | null = null;
  const open = () => (db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => void req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      // iOS ends the process behind it when memory runs short.
      req.result.onclose = () => (db = null);
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  }).catch((e: unknown) => {
    db = null;
    throw e;
  }));
  const rowsOf = (userId: string) => IDBKeyRange.bound([userId], [userId, []]);
  const run = async <R>(mode: IDBTransactionMode, ask: (s: IDBObjectStore) => IDBRequest<R>): Promise<R> => {
    const store = (await open()).transaction(STORE, mode).objectStore(STORE);
    return new Promise((resolve, reject) => {
      const req = ask(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  };
  return {
    put: (userId, roomId, value) => run("readwrite", (s) => s.put(value, [userId, roomId])),
    get: (userId, roomId) => run("readonly", (s) => s.get([userId, roomId]) as IDBRequest<T | undefined>),
    all: async (userId) => {
      const [keys, values] = await Promise.all([run("readonly", (s) => s.getAllKeys(rowsOf(userId))), run("readonly", (s) => s.getAll(rowsOf(userId)) as IDBRequest<T[]>)]);
      return keys.map((k, i) => [(k as string[])[1]!, values[i]!]);
    },
    forget: (userId, roomId) => run("readwrite", (s) => s.delete(roomId ? [userId, roomId] : rowsOf(userId))),
  };
}
