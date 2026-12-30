import { IndexedDBStoreWorker } from "matrix-js-sdk/lib/indexeddb-worker";
import "./forgetDeleted";
import { abortsAreErrors, keepDatabasesOpen } from "../lastingDb";

keepDatabasesOpen();
abortsAreErrors();
const worker = new IndexedDBStoreWorker(postMessage as never);
self.onmessage = worker.onMessage;
