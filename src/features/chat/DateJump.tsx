import { Direction, type Room } from "matrix-js-sdk";
import { useState } from "react";
import { useClient } from "@/matrix/client";
import { Button, Dialog, Field } from "@/ui/kit";
import { closeModal } from "@/ui/store";

export function DateJump({ room, initial, onPick }: { room: Room; initial: number; onPick: (eventId: string) => void }) {
  const client = useClient();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const [value, setValue] = useState(iso(new Date(initial)));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const { event_id } = await client.timestampToEvent(room.roomId, new Date(`${value}T00:00`).getTime(), Direction.Forward);
      closeModal();
      onPick(event_id);
    } catch {
      setError("There are no messages on or after that day");
      setBusy(false);
    }
  };
  return (
    <Dialog title="Jump to date" actions={<><Button variant="plain" onClick={closeModal}>Cancel</Button><Button busy={busy} disabled={!value} onClick={() => void go()}>Go</Button></>}>
      <Field type="date" label="Date" value={value} max={iso(new Date())} error={error} onChange={(e) => (setValue(e.target.value), setError(null))} />
    </Dialog>
  );
}
