import { tr } from "@/i18n";
import { useEffect, useState } from "react";
import { biometrics } from "@/platform";
import { useLock } from "@/lock";
import { useClientStore } from "@/matrix/client";
import { activeAccount, listAccounts } from "@/matrix/session";
import { confirmSignOut } from "../crypto/Recovery";
import { Button, IconButton } from "@/ui/kit";
import { attempt, toast } from "@/ui/store";
import { enter, enterWithFace } from "./enter";
import { KiteMark } from "./KiteMark";
import { AskCode } from "./Passcode";

export function LockScreen() {
  const withFace = useLock((s) => s.biometrics);
  const [face, setFace] = useState<"face" | "touch" | "none">("none");
  const others = listAccounts().some((a) => !a.ended && a.userId !== activeAccount()?.userId);
  const tryFace = async () => void ((await biometrics.authenticate()) && (await enterWithFace()));
  useEffect(() => {
    if (!withFace) return;
    void biometrics.type().then(setFace);
    void tryFace();
  }, []);
  return (
    <div className="auth lock" data-tauri-drag-region>
      <main className="auth-card">
        <KiteMark size={64} />
        <h1>{tr`Enter your passcode`}</h1>
        <AskCode button={tr`Unlock`} onAnswer={enter} extra={face !== "none" && <IconButton icon={face === "face" ? "face" : "finger"} size={30} label={face === "face" ? tr`Use Face ID` : tr`Use Touch ID`} onClick={() => attempt(tryFace)} />} />
        <Button variant="plain" onClick={() => (useClientStore.getState().client ? confirmSignOut(undefined, tr`Signing out removes a passcode you've forgotten, and deletes the messages on this device.${others ? tr` Kite stays locked until you've signed out of all your accounts.` : ""}`) : toast(tr`Wait until Kite has finished loading`))}>{tr`Forgot passcode?`}</Button>
      </main>
    </div>
  );
}
