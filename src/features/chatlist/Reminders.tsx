import type { MatrixEvent } from "matrix-js-sdk";
import { useEffect, useState } from "react";
import { plural, tr } from "@/i18n";
import { useClient } from "@/matrix/client";
import { askName, useChat } from "@/matrix/rooms";
import { memberName, summarize } from "@/matrix/events";
import { useRoomTick } from "@/matrix/hub";
import { dueReminders, forgetReminder, remindedMessage, useReminders, type Reminder } from "@/matrix/reminders";
import { isTouch } from "@/platform";
import { useContextTrigger } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { attempt, openMenu, toast } from "@/ui/store";
import { fullTime } from "@/ui/time";
import { openMessage } from "../chat/navigate";
import { remindItems } from "../chat/remind";
import { SwipeRow } from "./SwipeRow";

const tickOff = (r: Reminder) => attempt(() => forgetReminder(r.eventId), tr`Reminder done`);

function ReminderRow({ r, later }: { r: Reminder; later?: boolean }) {
  const room = useClient().getRoom(r.roomId);
  const chat = useChat(r.roomId);
  useRoomTick(r.roomId);
  /** Undefined while it's on its way, null when the server doesn't have it any more. */
  const [ev, setEv] = useState<MatrixEvent | null | undefined>(() => room?.findEventById(r.eventId));
  useEffect(() => void remindedMessage(r).then(setEv), [r.eventId]);
  useEffect(() => void (room && ev?.getSender() && askName(room, ev.getSender()!)), [room, ev]);
  const menu = useContextTrigger((at) => openMenu([
    { label: tr`Done`, icon: "check", onSelect: () => tickOff(r) },
    ...(room && ev ? remindItems(room, ev) : []),
  ], at));
  const mine = room && ev?.getSender() === room.myUserId;
  const text = !room || ev === null ? tr`This message isn't available any more` : !ev ? tr`Loading…` : `${mine ? `${tr`You`}: ` : chat?.kind === "dm" ? "" : `${memberName(room, ev.getSender())}: `}${summarize(ev, room)}`;
  const row = (
    <div className="reminder" data-later={later || undefined}>
      <button type="button" className="thread-row" onClick={() => (room ? void openMessage(r.roomId, r.eventId, r.threadId ?? null) : toast(tr`This chat isn't available`))} {...menu}>
        <span className="thread-main">
          <span className="thread-top"><b dir="auto">{chat?.name ?? tr`Unnamed chat`}</b><time>{fullTime(r.at)}</time></span>
          <span className="thread-last"><span dir="auto">{text}</span></span>
        </span>
      </button>
      <button type="button" className="icon-btn" aria-label={tr`Done`} title={tr`Done`} onClick={() => tickOff(r)}><Icon name="ok" size={24} /></button>
    </div>
  );
  return isTouch ? <SwipeRow left={[{ label: tr`Done`, icon: "check", tone: "green", run: () => tickOff(r) }]} right={[]}>{row}</SwipeRow> : row;
}

/** Messages someone wanted to come back to. What's due comes first, the rest waits behind one line. */
export function Reminders() {
  const all = useReminders((s) => s.all);
  const now = useReminders((s) => s.now);
  const [open, setOpen] = useState(false);
  if (!all.length) return null;
  const due = dueReminders({ all, now });
  const later = all.slice(due.length);
  return (
    <section className="reminders" aria-label={tr`Reminders`}>
      {due.length > 0 && <h3 className="inbox-title"><Icon name="clock" size={15} />{tr`Reminders`}</h3>}
      {due.map((r) => <ReminderRow key={r.eventId} r={r} />)}
      {later.length > 0 && <button type="button" className="inbox-title" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="clock" size={15} />{tr`${plural(later.length, "reminder")} for later`}<Icon name={open ? "up" : "down"} size={15} /></button>}
      {open && later.map((r) => <ReminderRow key={r.eventId} r={r} later />)}
    </section>
  );
}
