import { tr } from "@/i18n";
import { isApple, modKey } from "@/platform";
import { Button, Dialog } from "@/ui/kit";
import { closeModal } from "@/ui/store";

const alt = isApple ? "⌥" : "Alt+";
const LIST: [string, string][] = [
  [tr`Search everything`, `${modKey}K`],
  [tr`Search in this chat`, `${modKey}F`],
  [tr`New message`, `${modKey}N`],
  [tr`Settings`, `${modKey},`],
  [tr`Chat info`, `${modKey}${isApple ? "⇧" : "Shift+"}I`],
  [tr`Next chat`, `${alt}↓`],
  [tr`Previous chat`, `${alt}↑`],
  [tr`Move through the inbox`, tr`↑, ↓ or K, J`],
  [tr`Select several chats`, `${modKey}click`],
  [tr`Edit your last message`, tr`↑ in an empty field`],
  [tr`Reply`, tr`Double-click a message`],
  [tr`Choose a message to reply to`, `${modKey}↑, ${modKey}↓`],
  [tr`Bold, italic`, `${modKey}B, ${modKey}I`],
  [tr`New line`, `${isApple ? "⇧" : "Shift+"}Enter`],
  [tr`Lock the app`, `${modKey}L`],
  [tr`Close or go back`, "Esc"],
];
export function ShortcutsDialog() {
  return (
    <Dialog title={tr`Keyboard shortcuts`} actions={<Button variant="plain" onClick={closeModal}>{tr`Done`}</Button>}>
      <dl className="shortcuts">{LIST.map(([what, keys]) => <div key={what}><dt>{what}</dt><dd><kbd>{keys}</kbd></dd></div>)}</dl>
    </Dialog>
  );
}
