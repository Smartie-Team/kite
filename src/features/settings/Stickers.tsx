import { tr } from "@/i18n";
import { useRef, useState } from "react";
import { useClient } from "@/matrix/client";
import { useGlobalTick } from "@/matrix/hub";
import { useMedia } from "@/matrix/media";
import { availablePacks, createSticker, isPackEverywhere, removeFromPersonalPack, togglePackEverywhere, type Pack, type PackImage } from "@/matrix/stickers";
import { pickFiles, picksFiles } from "@/platform";
import { confirmDialog } from "@/ui/confirm";
import { Row, Section, Spinner, ToggleRow } from "@/ui/kit";
import { attempt } from "@/ui/store";
import { plural } from "@/ui/time";

export function Stickers() {
  const client = useClient();
  useGlobalTick();
  const input = useRef<HTMLInputElement>(null);
  const [usage, setUsage] = useState<"sticker" | "emoticon">("sticker");
  const [busy, setBusy] = useState(false);
  const own = availablePacks(client, null).find((p) => p.id === "personal");
  const seen = new Map<string, Pack>();
  for (const room of client.getRooms()) if (room.getMyMembership() === "join") for (const p of availablePacks(client, room)) if (p.id !== "personal") seen.set(p.id, p);
  const create = (files: File[], as: typeof usage) => attempt(async () => {
    setBusy(true);
    try {
      for (const f of files) await createSticker(f, as);
    } finally {
      setBusy(false);
    }
  });
  const add = (u: typeof usage) => {
    setUsage(u);
    if (picksFiles) attempt(async () => create(await pickFiles("photos", { multiple: true }), u));
    else setTimeout(() => input.current?.click());
  };
  return (
    <>
      <Section title={tr`Yours`} footer={tr`Pick any picture. Transparent PNGs work best. Tap a sticker to remove it.`}>
        {own && <div className="pack">{own.images.map((i) => <PackThumb key={i.shortcode} img={i} onClick={() => confirmDialog({ title: tr`Remove “${i.body}”?`, confirm: tr`Remove`, danger: true, onConfirm: () => removeFromPersonalPack(i.shortcode) })} />)}</div>}
        <Row icon="sticker" accent title={tr`Add a sticker`} onClick={() => add("sticker")} value={busy && usage === "sticker" ? <Spinner size={18} /> : undefined} />
        <Row icon="smile" accent title={tr`Add a custom emoji`} onClick={() => add("emoticon")} value={busy && usage === "emoticon" ? <Spinner size={18} /> : undefined} />
      </Section>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => {
        const files = [...(e.target.files ?? [])];
        e.target.value = "";
        create(files, usage);
      }} />
      <Section title={tr`From your chats`} footer={seen.size ? tr`Switched-on packs work in every chat.` : tr`Packs that groups share will show up here.`}>
        {[...seen.values()].map((p) => <div key={p.id}><ToggleRow title={p.name} subtitle={plural(p.images.length, "image")} checked={isPackEverywhere(client, p.id)} onChange={(v) => attempt(() => togglePackEverywhere(p.id, v))} /><div className="pack">{p.images.slice(0, 8).map((i) => <PackThumb key={i.shortcode} img={i} />)}</div></div>)}
      </Section>
    </>
  );
}
function PackThumb({ img, onClick }: { img: PackImage; onClick?: () => void }) {
  const media = useMedia({ mxc: img.mxc }, { thumb: { w: 128, h: 128 } });
  return <button type="button" disabled={!onClick} aria-label={img.body} title={`:${img.shortcode}:`} onClick={onClick}>{media.url && <img src={media.url} alt="" />}</button>;
}
