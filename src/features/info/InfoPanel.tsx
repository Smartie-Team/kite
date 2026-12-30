import { tr } from "@/i18n";
import type { ReactNode } from "react";
import { useClient } from "@/matrix/client";
import { useRoomTick } from "@/matrix/hub";
import { Empty, PageHeader } from "@/ui/kit";
import { useUi, type InfoPage } from "@/ui/store";
import { ChatThreads } from "../chatlist/Threads";
import { ChatView } from "../chat/ChatView";
import { ActionLog, Admins, Banned, EditChat, InvitePage, Members, Permissions } from "./Manage";
import { ChatInfo, UserInfo } from "./Profile";

export const infoKey = (p: InfoPage) => JSON.stringify(p);

export function InfoPageView({ page, root }: { page: InfoPage; root: boolean }) {
  const { popInfo } = useUi.getState();
  const client = useClient();
  const roomId = "roomId" in page ? page.roomId : undefined;
  useRoomTick(roomId);
  const room = roomId ? client.getRoom(roomId) : null;
  if (page.type === "thread") return <ChatView roomId={page.roomId} threadId={page.threadId} eventId={page.eventId} onBack={popInfo} embedded />;
  if (page.type === "user") return <UserInfo userId={page.userId} roomId={page.roomId} onBack={popInfo} root={root} />;
  if (!room) return <Page title={tr`Info`} onBack={popInfo} root={root}><Empty icon="info" title={tr`This chat isn't available`} /></Page>;
  switch (page.type) {
    case "chat": return <ChatInfo room={room} onBack={popInfo} root={root} />;
    case "edit": return <EditChat room={room} onBack={popInfo} />;
    case "threads": return <ChatThreads roomId={page.roomId} onBack={popInfo} root={root} />;
    case "members": return <Members room={room} onBack={popInfo} />;
    case "permissions": return <Permissions room={room} onBack={popInfo} />;
    case "admins": return <Admins room={room} onBack={popInfo} />;
    case "banned": return <Banned room={room} onBack={popInfo} />;
    case "log": return <ActionLog room={room} onBack={popInfo} />;
    case "invite": return <InvitePage room={room} onBack={popInfo} />;
  }
}

export function Page({ title, subtitle, onBack, root, actions, children }: { title: string; subtitle?: ReactNode; onBack: () => void; root?: boolean; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="page">
      <PageHeader title={title} subtitle={subtitle} onBack={onBack} backIcon={root ? "close" : "back"} actions={actions} />
      <div className="scroll">{children}</div>
    </div>
  );
}
