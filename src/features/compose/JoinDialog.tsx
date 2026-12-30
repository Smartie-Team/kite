import { tr } from "@/i18n";
import { JoinRule } from "matrix-js-sdk";
import { useState } from "react";
import { useClient } from "@/matrix/client";
import { joinByAddress, RoomLate, SPACE_NOTE } from "@/matrix/rooms";
import { useAsync } from "@/ui/hooks";
import { Avatar, Button, Dialog, Field, Spinner } from "@/ui/kit";
import { closeModal, errorText, toast } from "@/ui/store";
import { plural } from "@/ui/time";
import { openChat } from "../chat/navigate";

/** Shows what a link points to before joining it. */
export function JoinDialog({ address, via, eventId }: { address: string; via?: string[]; eventId?: string }) {
  const client = useClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const { data, loading } = useAsync(() => client.getRoomSummary(address, via).catch(() => null), [address]);
  const knock = data?.join_rule === JoinRule.Knock || (data?.join_rule as string) === "knock_restricted";
  const isSpace = (data?.room_type as string | undefined) === "m.space";
  const inviteOnly = data?.join_rule === JoinRule.Invite;
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      if (knock) {
        await client.knockRoom(address, { reason: reason.trim() || undefined, viaServers: via });
        toast(tr`Request sent`);
      } else {
        const roomId = await joinByAddress(address, via);
        openChat(roomId, { eventId, space: isSpace });
      }
      closeModal();
    } catch (e) {
      if (e instanceof RoomLate) return closeModal(), toast(e.message);
      setError(errorText(e));
      setBusy(false);
    }
  };
  const name = data?.name ?? address;
  return (
    <Dialog
      actions={
        <>
          <Button variant="plain" onClick={closeModal}>{tr`Cancel`}</Button>
          <Button busy={busy} disabled={loading || inviteOnly} onClick={() => void run()}>{knock ? tr`Request to join` : tr`Join`}</Button>
        </>
      }
    >
      <div className="join-preview">
        {loading ? <Spinner /> : (
          <>
            <Avatar id={data?.room_id ?? address} name={name} mxc={data?.avatar_url} size={88} />
            <h2>{name}</h2>
            <p className="muted">{data ? `${isSpace ? tr`Space · ` : ""}${plural(data.num_joined_members, "member")}` : address}</p>
            {isSpace && <p className="muted">{SPACE_NOTE}</p>}
            {data?.topic && <p className="join-topic">{data.topic}</p>}
            {inviteOnly && <p className="muted">{tr`You need an invitation to join this chat.`}</p>}
            {knock && <Field label={tr`Message to the admins (optional)`} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </>
        )}
        {error && <p className="error-text" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
