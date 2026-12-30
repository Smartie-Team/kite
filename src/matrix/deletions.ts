import { ClientEvent, RoomEvent, type MatrixClient, type MatrixEvent } from "matrix-js-sdk";

/** Which message this deletes. Older chats say it in another place than newer ones. */
export const deletes = (ev: MatrixEvent): string | undefined =>
  (ev.event as { redacts?: string }).redacts ?? (ev.getContent().redacts as string | undefined);

/**
 * Hears of every deletion. When the message isn't loaded, the SDK puts the deletion nowhere, and neither a chat nor its
 * timeline says a word about it. Only the plain news from the server do. The timeline has those that come with older messages.
 * One deletion may come up to three times.
 */
export function onDeletion(client: MatrixClient, gone: (roomId: string, eventId: string) => void): () => void {
  const tell = (ev: MatrixEvent) => {
    const [room, id] = ev.isRedaction() ? [ev.getRoomId(), deletes(ev)] : [];
    if (room && id) gone(room, id);
  };
  client.on(ClientEvent.Event, tell);
  client.on(RoomEvent.Redaction, tell);
  client.on(RoomEvent.Timeline, tell);
  return () => {
    client.off(ClientEvent.Event, tell);
    client.off(RoomEvent.Redaction, tell);
    client.off(RoomEvent.Timeline, tell);
  };
}
