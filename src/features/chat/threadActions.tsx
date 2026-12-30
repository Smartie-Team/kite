import { tr } from "@/i18n";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { canMarkDone, canRenameThread, marksOf, renameThread, setThreadDone } from "@/matrix/threadMarks";
import { LONGEST_NAME } from "@/matrix/threadRules";
import { isQuiet, setThreadLevel, threadLevel, type ThreadLevel } from "@/matrix/threadNotify";
import { aboutOf } from "@/suggest";
import { promptDialog } from "@/ui/confirm";
import { Icon } from "@/ui/Icon";
import { attempt, openModal, toast, type MenuItem } from "@/ui/store";
import { ThreadName } from "./ThreadName";

export const DoneIcon = ({ size = 16 }: { size?: number }) => <span className="done-mark" role="img" aria-label={tr`Done`}><Icon name="ok" size={size} stroke={2.2} /></span>;

export const toggleDone = (room: Room, root: MatrixEvent) => {
  const done = !marksOf(room, root).done;
  attempt(() => setThreadDone(room, root, done), done ? tr`Marked as done` : tr`Open again`);
};

/** What can be done with a thread as a whole. */
export function threadItems(room: Room, root: MatrixEvent): MenuItem[] {
  const { name, done } = marksOf(room, root);
  const items: MenuItem[] = [];
  if (canMarkDone(room)) items.push({ label: done ? tr`Open again` : tr`Mark as done`, icon: done ? "undo" : "ok", onSelect: () => toggleDone(room, root) });
  if (canRenameThread(room, root)) items.push({ label: name ? tr`Rename thread` : tr`Name thread`, icon: "edit", onSelect: () => {
    const title = name ? tr`Rename thread` : tr`Name thread`;
    const save = async (to: string) => {
      if ([...to].length > LONGEST_NAME) throw new Error(tr`Names can have up to ${LONGEST_NAME} characters`);
      if (to === name) return;
      await renameThread(room, root, to);
      if (!to) toast(tr`Name removed`);
    };
    const about = aboutOf(room, root);
    // The system's own prompt has no room for suggestions.
    if (about) openModal(<ThreadName title={title} initial={name} about={about} onSave={save} />);
    else promptDialog({ title, label: tr`Name`, initial: name, allowEmpty: !!name, onSubmit: save });
  } });
  const level = threadLevel(room.client, root.getId()!);
  const choose = (to: ThreadLevel, label: string, text: string): MenuItem => ({ label, checked: level === to, onSelect: () => attempt(() => setThreadLevel(room.roomId, root.getId()!, to), text) });
  items.push({ label: tr`Notifications`, icon: isQuiet(level) ? "mute" : "bell", onSelect: () => undefined, more: [
    choose("chat", tr`Like the chat`, tr`Notifies like the chat it's in`),
    choose("all", tr`Every reply`, tr`Notifies about every reply`),
    // The server reads the rules, and in encrypted chats it can't see who is mentioned.
    choose("mentions", tr`Only mentions`, room.hasEncryptionStateEvent() ? tr`Mentions here can't reach you while Kite is closed, as the server can't read them` : tr`Notifies about mentions only`),
    choose("none", tr`Nothing`, tr`This thread is quiet now`),
  ] });
  return items;
}
