import { tr } from "@/i18n";
import { useEffect, useState, type ReactNode } from "react";
import { faceAccount, hasOwn, useCodes, useLock } from "@/lock";
import { listAccounts } from "@/matrix/session";
import { biometrics } from "@/platform";
import { Icon, type IconName } from "@/ui/Icon";
import { Avatar, Button } from "@/ui/kit";
import { anchorOf, attempt, openMenu } from "@/ui/store";
import { advance, chooseOnly, chooseWipe, nameOf, setUp, usePages } from "./passcodeFlow";
import { openSettings } from "./Settings";

const list = (names: string[]) => (names.length < 2 ? names.join() : tr`${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
export function useBiometrics() {
  const [bio, setBio] = useState<"face" | "touch" | "none">("none");
  useEffect(() => void biometrics.type().then(setBio), []);
  return { bio, face: bio === "face" ? "Face ID" : "Touch ID" };
}
/** These pages show which passcodes there are. Locked meanwhile, someone has to go through the front again. */
function useAsked(): boolean {
  const asked = usePages((s) => s.asked);
  useEffect(() => void (asked || openSettings("passcode")), [asked]);
  return asked;
}

function Choice({ icon, title, text, onClick }: { icon: ReactNode; title: string; text?: string; onClick: () => void }) {
  return <button type="button" className="way" onClick={onClick}>{icon}<span><b dir="auto">{title}</b>{text && <small>{text}</small>}</span><Icon name="right" size={18} /></button>;
}
/** Before the first passcode. With several accounts it matters how they open, so that comes first. */
export function PasscodeIntro() {
  const several = listAccounts().length > 1;
  return (
    <div className="code-intro">
      <span className="code-mark"><Icon name="lock" size={44} stroke={1.6} /></span>
      <h3>{tr`Keep your chats to yourself`}</h3>
      <p>{tr`The passcode hides them from people who pick up this device. It isn't sent anywhere. If you forget it, you have to sign out.`}</p>
      {several ? (
        <div className="ways">
          <Choice icon={<Icon name="lock" />} title={tr`One passcode for all accounts`} text={tr`It opens the account you used last`} onClick={() => void setUp(false)} />
          <Choice icon={<Icon name="user" />} title={tr`One for each account`} text={tr`Each opens its own account`} onClick={() => void setUp(true)} />
        </div>
      ) : <Button onClick={() => void setUp(false)}>{tr`Set a passcode`}</Button>}
    </div>
  );
}
export function PasscodeFace() {
  const asked = useAsked();
  const { bio, face } = useBiometrics();
  const use = (opens: string | null) => attempt(async () => {
    if (!(await biometrics.authenticate())) throw new Error(tr`${face} didn't work`);
    useLock.setState({ biometrics: true, opens });
    advance();
  });
  if (!asked || bio === "none") return null;
  return (
    <div className="code-intro">
      <span className="code-mark"><Icon name={bio === "face" ? "face" : "finger"} size={48} stroke={1.5} /></span>
      <h3>{hasOwn() ? tr`What should ${face} open?` : tr`Use ${face} too?`}</h3>
      <p>{hasOwn() ? tr`${face} can't tell which account you want, so it always opens the same one. For the others you enter their passcode.` : listAccounts().length > 1 ? tr`${face} opens the account you used last, without a passcode.` : tr`${face} opens Kite without a passcode. The passcode still works.`}</p>
      <div className="ways">
        {hasOwn() ? listAccounts().map((a) => <Choice key={a.userId} icon={<Avatar id={a.userId} name={nameOf(a)} size={34} />} title={nameOf(a)} text={a.userId} onClick={() => use(a.userId)} />)
          : <Button onClick={() => use(null)}>{tr`Use`} {face}</Button>}
        <Button variant="plain" onClick={advance}>{hasOwn() ? tr`Don't use ${face}` : tr`Not now`}</Button>
      </div>
    </div>
  );
}

function Fact({ icon, title, children }: { icon: IconName | ReactNode; title: string; children: ReactNode }) {
  return <li>{typeof icon === "string" ? <span className="fact-icon"><Icon name={icon as IconName} size={22} /></span> : icon}<div><b dir="auto">{title}</b><p>{children}</p></div></li>;
}
/** What to enter for which account, as it is set up right now. */
export function PasscodeHow() {
  const asked = useAsked();
  const codes = useCodes((s) => s.codes);
  const { biometrics: withFace, opens } = useLock();
  const { bio, face } = useBiometrics();
  if (!asked || !codes) return null;
  const accounts = listAccounts();
  const own = accounts.filter((a) => codes.own[a.userId]);
  const several = accounts.length > 1;
  const shared = accounts.filter((a) => !codes.own[a.userId]).map((a) => a.userId);
  const faced = faceAccount();
  return (
    <div className="code-how">
      <h2>{tr`How it works`}</h2>
      <ul>
        <Fact icon="lock" title={several ? tr`Main passcode` : tr`Your passcode`}>{!several ? tr`Opens Kite.` : shared.length > 1 ? tr`Opens ${list(shared)}, whichever you used last. In Kite you switch between them without a passcode.` : shared.length ? tr`Opens ${shared[0]}.` : tr`Opens the account that's on the screen when Kite locks.`} {several ? tr`You also need it to change your passcodes.` : tr`You also need it to change these settings.`}</Fact>
        {own.map((a) => <Fact key={a.userId} icon={<Avatar id={a.userId} name={nameOf(a)} size={40} />} title={tr`Passcode for ${nameOf(a)}`}>{tr`Opens ${a.userId} from the lock screen. In Kite, switching to this account asks for it too.`}</Fact>)}
        {bio !== "none" && <Fact icon={bio === "face" ? "face" : "finger"} title={face}>{!withFace ? tr`Off, so only a passcode opens Kite.` : opens || own.length ? tr`Always opens ${faced}.` : several ? tr`Opens the account you used last.` : tr`Opens Kite.`} {tr`It never deletes anything.`}</Fact>}
        <Fact icon="trash" title={tr`A passcode that deletes everything`}>
          {tr`If someone makes you unlock Kite, enter this one instead.`} {several ? tr`All accounts, messages and keys are gone from this device at once.` : tr`Your account, messages and keys are gone from this device at once.`} {tr`Your chats stay on the server, and your recovery key opens the encrypted ones again.`}
          {codes.wipe ? <em>{tr`You've set one.`}</em> : <button type="button" className="link" onClick={() => chooseWipe(["how"])}>{tr`Set one`}</button>}
        </Fact>
        {several && (
          <Fact icon="user" title={tr`A passcode that keeps one account`}>
            {tr`Opens one account that you choose, and deletes the others from this device.`}
            {codes.only ? <em>{tr`You've set one.`}</em> : <button type="button" className="link" onClick={(e) => openMenu(accounts.map((a) => ({ label: a.userId, onSelect: () => chooseOnly(a, ["how"]) })), anchorOf(e))}>{tr`Set one`}</button>}
          </Fact>
        )}
      </ul>
      <footer><Button onClick={() => openSettings("passcode")}>{tr`Done`}</Button></footer>
    </div>
  );
}
