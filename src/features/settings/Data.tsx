import { tr } from "@/i18n";
import { clearMediaCache, mediaCacheSize, trimMediaCache } from "@/matrix/media";
import { setSettings, useSettings } from "@/settings";
import { cancelModel, canSuggest, checkModel, downloadModel, removeModel, useModel } from "@/suggest";
import { confirmDialog } from "@/ui/confirm";
import { useAsync } from "@/ui/hooks";
import { PickRow, Row, Section, ToggleRow } from "@/ui/kit";
import { attempt, openMenu } from "@/ui/store";
import { fileSize, plural } from "@/ui/time";

/** The model that suggests names for threads. */
function NameModel() {
  const model = useModel((s) => s.state);
  useAsync(checkModel, []);
  const status = model?.status;
  return (
    <Section title={tr`Suggested names`} footer={tr`Suggests names for threads on this device, so your messages stay here. The model is Gemma 4 by Google, under the Apache 2.0 licence. It comes from Hugging Face, which sees your IP address when you download it.`}>
      <Row title={tr`Language model`} subtitle={status === "absent" && model?.error ? model.error : model ? fileSize(model.bytes) : undefined} accent={status === "absent"} disabled={!model}
        value={status === "ready" ? tr`Remove` : status === "downloading" ? `${Math.round(model!.progress * 100)}%` : model ? tr`Download` : "…"}
        onClick={() => status === "ready" ? confirmDialog({ title: tr`Remove the language model?`, text: tr`Kite can't suggest names without it. You can download it again.`, confirm: tr`Remove`, danger: true, onConfirm: removeModel })
          : status === "downloading" ? confirmDialog({ title: tr`Stop the download?`, confirm: tr`Stop`, danger: true, onConfirm: cancelModel })
          : attempt(downloadModel)} />
    </Section>
  );
}

const LIMITS: [string, number][] = [[tr`250 MB`, 250], [tr`1 GB`, 1024], [tr`5 GB`, 5120], [tr`No limit`, 0]];
export function Data() {
  const s = useSettings();
  const { data: cache, reload } = useAsync(mediaCacheSize, []);
  const { data: usage } = useAsync(async () => (await navigator.storage?.estimate?.())?.usage ?? null, [cache]);
  return (
    <>
      <Section title={tr`Storage`} footer={tr`Clearing removes downloaded photos, videos and files from this device. They stay on the server and download again when you open them.`}>
        <Row title={tr`Saved media`} value={cache ? fileSize(cache.bytes) : "…"} subtitle={cache ? plural(cache.count, "file") : undefined} />
        {usage !== null && <Row title={tr`Everything on this device`} subtitle={tr`Includes messages and encryption keys`} value={fileSize(usage)} />}
        <PickRow title={tr`Keep at most`} value={LIMITS.find(([, v]) => v === s.cacheLimitMb)?.[0] ?? tr`${s.cacheLimitMb} MB`} onPick={(at) => openMenu(LIMITS.map(([label, v]) => ({ label, checked: v === s.cacheLimitMb, onSelect: () => (setSettings({ cacheLimitMb: v }), v && void trimMediaCache(v * 1024 * 1024).then(reload)) })), at)} />
        <Row icon="trash" danger title={tr`Clear saved media`} onClick={() => confirmDialog({ title: tr`Clear saved media?`, confirm: tr`Clear`, danger: true, onConfirm: async () => (await clearMediaCache(), reload()) })} />
      </Section>
      {canSuggest && <NameModel />}
      <Section title={tr`Download automatically`}>
        <ToggleRow title={tr`Photos`} checked={s.autoDownloadPhotos} onChange={(v) => setSettings({ autoDownloadPhotos: v })} />
        <ToggleRow title={tr`Videos`} checked={s.autoDownloadVideos} onChange={(v) => setSettings({ autoDownloadVideos: v })} />
      </Section>
      <Section title={tr`Sending`} footer={tr`People see the photos in Kite and Element X. Other apps may show nothing. Turned off, every photo is a message of its own.`}>
        <ToggleRow title={tr`Several photos as one message`} checked={s.albums} onChange={(v) => setSettings({ albums: v })} />
      </Section>
      <Section title={tr`Playback`}><ToggleRow title={tr`Play GIFs automatically`} checked={s.autoplayGifs} onChange={(v) => setSettings({ autoplayGifs: v })} /></Section>
    </>
  );
}
