/**
 * Keeps databases usable when the device closes them.
 *
 * iOS ends WebKit's network process when it needs the memory, and every open database closes with it. The page can open them
 * again within a millisecond, but the SDK and its encryption hold on to the dead connection for good. So each connection
 * gets a successor here, and whoever still has the old one works with the new one without knowing.
 */
interface Line { now: IDBDatabase; closed: boolean }
const lines = new WeakMap<IDBDatabase, Line>();
const opening = new Set<Promise<unknown>>();

let open: IDBFactory["open"];
let close: IDBDatabase["close"];

/** Only the device causes this event. Closing a database on purpose doesn't. */
function follow(line: Line, db: IDBDatabase, first: IDBDatabase): void {
  db.addEventListener("close", (e) => {
    if (line.closed || line.now !== db) return;
    e.stopImmediatePropagation();
    opening.add(reopen(line, db, first));
  });
}
function reopen(line: Line, dead: IDBDatabase, first: IDBDatabase): Promise<void> {
  const done = new Promise<void>((resolve) => {
    const giveUp = () => {
      // Whoever asked to hear of it decides what to do then.
      line.closed = true;
      first.dispatchEvent(new Event("close"));
      resolve();
    };
    try {
      const req = open.call(indexedDB, dead.name, dead.version);
      // What was in it is gone. An empty one in its place would only hide that.
      req.onupgradeneeded = () => req.transaction!.abort();
      req.onerror = giveUp;
      req.onsuccess = () => {
        const next = req.result;
        if (line.closed) return close.call(next), resolve();
        line.now = next;
        // Someone wants to delete or change it, and the first owner only listens to the old connection.
        next.onversionchange = () => first.dispatchEvent(new Event("versionchange"));
        follow(line, next, first);
        resolve();
      };
    } catch {
      giveUp();
    }
  });
  void done.then(() => opening.delete(done));
  return done;
}

/** Resolves once no database is being opened again. */
export async function databasesOpen(): Promise<void> {
  while (opening.size) await Promise.all(opening);
}
/** An error that comes from a connection the device has closed. */
export const isClosed = (e: unknown): boolean => /IDBDatabase|database connection|Indexed ?D(ata)?B(ase)? server/i.test(String(e));

/**
 * The SDK only listens for "complete" and "error". When the device ends a save after its last write went through, there's only an
 * "abort", and the SDK would wait forever, with every later save waiting for this one.
 */
export function abortsAreErrors(): void {
  const { transaction } = IDBDatabase.prototype;
  IDBDatabase.prototype.transaction = function (...args) {
    const txn = transaction.apply(this, args);
    txn.addEventListener("abort", (e) => txn.onerror?.(e));
    return txn;
  };
}

/** Call it before anything opens a database, in the page as well as in workers. */
export function keepDatabasesOpen(): void {
  open = IDBFactory.prototype.open;
  close = IDBDatabase.prototype.close;
  const { transaction } = IDBDatabase.prototype;
  IDBFactory.prototype.open = function (...args) {
    const req = open.apply(this, args);
    // Before whoever asked for it, so that their own listeners come later.
    req.addEventListener("success", () => {
      const db = req.result;
      const line = { now: db, closed: false };
      lines.set(db, line);
      follow(line, db, db);
    });
    return req;
  };
  IDBDatabase.prototype.transaction = function (...args) {
    return transaction.apply(lines.get(this)?.now ?? this, args);
  };
  IDBDatabase.prototype.close = function () {
    const line = lines.get(this);
    if (line) line.closed = true;
    close.call(line?.now ?? this);
  };
}
