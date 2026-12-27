import { isApple, modKey } from "@/platform";
import { Button, Dialog } from "@/ui/kit";
import { closeModal } from "@/ui/store";

const alt = isApple ? "⌥" : "Alt+";
const LIST: [string, string][] = [
  ["Search everything", `${modKey}K`],
  ["Search in this chat", `${modKey}F`],
  ["New message", `${modKey}N`],
  ["Settings", `${modKey},`],
  ["Chat info", `${modKey}${isApple ? "⇧" : "Shift+"}I`],
  ["Next chat", `${alt}↓`],
  ["Previous chat", `${alt}↑`],
  ["Move through the inbox", "↑, ↓ or K, J"],
  ["Select several chats", `${modKey}click`],
  ["Edit your last message", "↑ in an empty field"],
  ["Reply", "Double-click a message"],
  ["Choose a message to reply to", `${modKey}↑, ${modKey}↓`],
  ["Bold, italic", `${modKey}B, ${modKey}I`],
  ["New line", `${isApple ? "⇧" : "Shift+"}Enter`],
  ["Lock the app", `${modKey}L`],
  ["Close or go back", "Esc"],
];
export function ShortcutsDialog() {
  return (
    <Dialog title="Keyboard shortcuts" actions={<Button variant="plain" onClick={closeModal}>Done</Button>}>
      <dl className="shortcuts">{LIST.map(([what, keys]) => <div key={what}><dt>{what}</dt><dd><kbd>{keys}</kbd></dd></div>)}</dl>
    </Dialog>
  );
}
