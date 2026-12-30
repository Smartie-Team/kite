import type { MatrixEvent, Room } from "matrix-js-sdk";
import { tr } from "@/i18n";
import { forgetReminder, remind, reminderOf, reminderTimes } from "@/matrix/reminders";
import { attempt, openMenu, openModal, toast, type MenuItem } from "@/ui/store";
import { fullTime } from "@/ui/time";
import { ScheduleDialog } from "./AttachDialog";

/** The times to choose from, in place of the menu they were opened from. */
export function remindItems(room: Room, ev: MatrixEvent): MenuItem[] {
  const eventId = ev.getId()!;
  const threadId = ev.threadRootId && ev.threadRootId !== eventId ? ev.threadRootId : undefined;
  const set = async (at: number) => {
    await remind({ eventId, roomId: room.roomId, threadId, at });
    toast(tr`Reminder: ${fullTime(at)}`);
  };
  return [
    ...reminderTimes().map(([label, at]): MenuItem => ({ label, icon: "clock", onSelect: () => attempt(() => set(at)) })),
    { label: tr`Choose a time…`, icon: "edit", onSelect: () => openModal(<ScheduleDialog title={tr`Remind me`} confirm={tr`Remind me`} label={tr`When`} done={null} onPick={set} />) },
    ...(reminderOf(eventId) ? [{ label: tr`Remove reminder`, icon: "trash", danger: true, separator: true, onSelect: () => attempt(() => forgetReminder(eventId), tr`Reminder removed`) }] : []),
  ];
}
export const openRemindMenu = (room: Room, ev: MatrixEvent, at: { x: number; y: number }) => openMenu(remindItems(room, ev), at);
