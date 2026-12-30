import { tr } from "@/i18n";

/** Someone changed their mind. That's neither a success nor something to report. */
export class CancelledError extends Error {
  override name = "CancelledError";
  constructor() {
    super(tr`Cancelled`);
  }
}
export const isCancelled = (e: unknown): boolean => e instanceof CancelledError || (e instanceof DOMException && e.message === "Cancelled");
