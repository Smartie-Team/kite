import { useMemo } from "react";
import { useClient } from "@/matrix/client";
import { useChats } from "@/matrix/rooms";
import { useAsync, useDebounced } from "@/ui/hooks";

export interface Person {
  userId: string;
  name: string;
  avatarMxc?: string | null;
  online?: boolean;
}

/** People we already chat with one-to-one. */
export function useContacts(): Person[] {
  const chats = useChats((s) => s.chats);
  return useMemo(() => {
    const seen = new Map<string, Person>();
    for (const c of chats.values()) if (c.kind === "dm" && c.peerId && c.membership === "join" && !seen.has(c.peerId)) seen.set(c.peerId, { userId: c.peerId, name: c.name, avatarMxc: c.avatarMxc, online: c.online });
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [chats]);
}

export const matches = (q: string, ...fields: (string | null | undefined)[]) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const text = fields.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => text.includes(w));
};

/** Contacts first, then the server's directory. A full Matrix ID always works, even if no directory lists it. */
export function usePeopleSearch(query: string): { contacts: Person[]; others: Person[]; loading: boolean } {
  const client = useClient();
  const contacts = useContacts();
  const q = query.trim();
  const debounced = useDebounced(q, 300);
  const { data, loading } = useAsync(async (): Promise<Person[]> => {
    if (debounced.length < 2) return [];
    const res = await client.searchUserDirectory({ term: debounced, limit: 30 }).catch(() => ({ results: [] as { user_id: string; display_name?: string; avatar_url?: string }[] }));
    const found = res.results.map((r) => ({ userId: r.user_id, name: r.display_name || r.user_id, avatarMxc: r.avatar_url }));
    if (/^@[^:\s]+:[^\s]+$/.test(debounced) && !found.some((p) => p.userId === debounced)) {
      const profile = await client.getProfileInfo(debounced).catch(() => null);
      found.unshift({ userId: debounced, name: profile?.displayname || debounced, avatarMxc: profile?.avatar_url });
    }
    return found.filter((p) => p.userId !== client.getUserId());
  }, [debounced]);
  const known = q ? contacts.filter((c) => matches(q, c.name, c.userId)) : contacts;
  const ids = new Set(known.map((c) => c.userId));
  return { contacts: known, others: (q.length < 2 ? [] : (data ?? [])).filter((p) => !ids.has(p.userId)), loading: q.length >= 2 && (loading || debounced !== q) };
}
