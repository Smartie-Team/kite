import { tr } from "@/i18n";
import { create } from "zustand";
import { useLocked, type Slot } from "@/lock";
import { activeAccount, listAccounts, type Account } from "@/matrix/session";
import { biometrics } from "@/platform";
import { toast, useUi } from "@/ui/store";
import { openSettings } from "./Settings";

export interface Choosing { slot: Slot; title: string; text?: string; /** The account it opens, if it's for a certain one. A name alone doesn't say which server it's on. */ opens?: string }
/** What comes after a passcode while someone sets up several accounts: the next one, the question about Face ID, or how it all works. */
type Step = Choosing | "face" | "how";
interface Pages { asked: boolean; choosing: Choosing | null; then: Step[] }
const NOTHING: Pages = { asked: false, choosing: null, then: [] };
/** Whoever has the phone in their hands for a moment shouldn't change it, or see which passcodes there are. */
export const usePages = create<Pages>(() => NOTHING);
const PAGES = ["passcode", "newPasscode", "passcodeFace", "passcodeHow"];
const forget = () => usePages.setState(NOTHING);
useLocked.subscribe((s) => s.locked && forget());
useUi.subscribe((s, prev) => s.settingsPage !== prev.settingsPage && !PAGES.includes(s.settingsPage ?? "") && forget());

export const nameOf = (a: Account | undefined) => a?.displayName ?? a?.userId ?? "";

export function choose(slot: Slot, title: string, text?: string, then: Step[] = [], opens = slot.for === "main" || slot.for === "wipe" ? undefined : slot.userId): void {
  usePages.setState({ choosing: { slot, title, text, opens }, then });
  openSettings("newPasscode");
}
export const chooseWipe = (then?: Step[]) => choose({ for: "wipe" }, tr`Delete everything`, tr`Whoever enters this passcode deletes all accounts, messages and keys from this device, at once and without asking. Without your recovery key you can't read your encrypted messages again.`, then);
export const chooseOnly = (a: Account, then?: Step[]) => choose({ for: "only", userId: a.userId }, tr`Keep only ${nameOf(a)}`, tr`Whoever enters this passcode opens ${a.userId} and deletes every other account from this device, with its messages and keys. Kite does it at once, without asking. If you sign out of this account, the passcode deletes everything.`, then);

/** The first passcode, and one for each of the other accounts if someone wants that. The main one opens the account that's open now. */
export async function setUp(each: boolean): Promise<void> {
  const face = (await biometrics.type()) !== "none";
  const now = activeAccount();
  const several = listAccounts().length > 1;
  const others = each ? listAccounts().filter((a) => a.userId !== now?.userId) : [];
  choose({ for: "main" }, several ? tr`Main passcode` : tr`Set a passcode`, !several ? undefined : each ? tr`You also need it to change your passcodes.` : tr`It opens the account you used last.`, [
    ...others.map((a): Step => ({ slot: { for: "own", userId: a.userId }, title: tr`Another passcode` })),
    ...(face ? ["face" as const] : []),
    "how",
  ], several && each ? now?.userId : undefined);
}
/** Goes on to whatever comes next, or back to the settings. */
export function advance(): void {
  const [next, ...then] = usePages.getState().then;
  usePages.setState({ asked: true, then });
  if (next === "face") openSettings("passcodeFace");
  else if (next === "how") openSettings("passcodeHow");
  else if (next) choose(next.slot, next.title, next.text, then, next.opens);
  else {
    openSettings("passcode");
    toast(tr`Passcode set`);
  }
}
