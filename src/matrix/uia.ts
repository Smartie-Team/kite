import type { AuthDict, MatrixClient } from "matrix-js-sdk";
import { create } from "zustand";

/** Bridges "the server wants your password" from async code to a dialog. */
interface PasswordPrompt {
  message: string;
  resolve(password: string): void;
  reject(e: Error): void;
}
export const usePasswordPrompt = create<{ prompt: PasswordPrompt | null }>(() => ({ prompt: null }));

export function requestPassword(message: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    usePasswordPrompt.setState({ prompt: { message, resolve, reject } });
  }).finally(() => usePasswordPrompt.setState({ prompt: null }));
}

export class CancelledError extends Error {
  constructor() {
    super("Cancelled");
  }
}

/** Runs a request that may need interactive password confirmation. */
export async function withPasswordAuth<T>(client: MatrixClient, message: string, run: (auth?: AuthDict) => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    const data = (e as { data?: { session?: string; flows?: { stages: string[] }[] } }).data;
    if (!data?.flows) throw e;
    if (!data.flows.some((f) => f.stages.includes("m.login.password"))) {
      throw new Error("Your server handles this on its own account page.");
    }
    const password = await requestPassword(message);
    return run({
      type: "m.login.password",
      identifier: { type: "m.id.user", user: client.getSafeUserId() },
      password,
      session: data.session,
    } as AuthDict);
  }
}
