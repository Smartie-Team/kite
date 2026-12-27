import { IndexedDBStoreWorker } from "matrix-js-sdk/lib/indexeddb-worker";
import { keepDatabasesOpen } from "../lastingDb";

keepDatabasesOpen();
const worker = new IndexedDBStoreWorker(postMessage as never);
self.onmessage = worker.onMessage;
