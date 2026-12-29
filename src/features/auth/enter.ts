import { faceAccount, mainAccount, noteLast, stayOpen, unlock, type Answer } from "@/lock";
import { beforeRestart, leaving } from "@/platform";
import { sealedWritten } from "@/sealed";
import { erase } from "@/matrix/erase";
import { activeAccount, setActiveAccount } from "@/matrix/session";

export async function openAccount(userId: string | undefined): Promise<void> {
  if (!userId || userId === activeAccount()?.userId) return unlock();
  leaving();
  await beforeRestart();
  await sealedWritten();
  noteLast();
  setActiveAccount(userId);
  stayOpen();
  location.reload();
}
/** Does what a passcode is for, wherever it was entered. */
export async function enter(answer: Exclude<Answer, { is: "wrong" }>): Promise<void> {
  if (answer.is === "wipe") return erase();
  if (answer.is === "only") return erase(answer);
  return openAccount(answer.is === "own" ? answer.userId : mainAccount());
}
export const enterWithFace = () => openAccount(faceAccount());
