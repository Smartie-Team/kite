/** The photo library of the iPhone, which Kite shows inside its own sheet. Browsers have none, and use a file field. */
import { Capacitor } from "@capacitor/core";
import { KiteNative } from "./index";

/** "some": the person chose which photos Kite may see. "unasked": iOS hasn't asked yet. */
export type PhotoAccess = "all" | "some" | "none" | "unasked";
export interface LibraryItem {
  id: string;
  video: boolean;
  seconds: number;
  w: number;
  h: number;
}
export interface LibraryAlbum { id: string; title: string; count: number }

interface Library {
  /** `base` is where pictures are served from. */
  photoAccess(o: { ask: boolean }): Promise<{ access: PhotoAccess; base?: string }>;
  photoPage(o: { album: string; from: number; count: number }): Promise<{ total: number; items: LibraryItem[] }>;
  photoAlbums(): Promise<{ albums: LibraryAlbum[] }>;
  photoExport(o: { id: string; original: boolean }): Promise<{ path: string; name: string; type: string }>;
  photoChooseMore(): Promise<void>;
  cameraAccess(): Promise<{ allowed: boolean }>;
  systemSettings(): Promise<void>;
  addListener(event: "photosChanged", cb: () => void): Promise<{ remove(): Promise<void> }>;
}
const native = KiteNative as unknown as Library;
let base = "";

export async function photoAccess(ask: boolean): Promise<PhotoAccess> {
  const r = await native.photoAccess({ ask });
  base = r.base ?? "";
  return r.access;
}
/** Newest first. An empty album is the whole library. */
export const photoPage = (album: string, from: number, count: number) => native.photoPage({ album, from, count });
export const photoAlbums = async () => (await native.photoAlbums()).albums;
/** Whether the camera may be used without iOS asking first. */
export const cameraAllowed = async () => (await native.cameraAccess()).allowed;
export const chooseMorePhotos = () => void native.photoChooseMore();
export const openSystemSettings = () => void native.systemSettings();
export function onPhotosChanged(cb: () => void): () => void {
  const handle = native.addListener("photosChanged", cb);
  return () => void handle.then((h) => h.remove());
}
/** Up to 600 pixels it's a square cut from the middle, above that the whole picture. */
export const photoUrl = (id: string, side: number) => `${base}?id=${encodeURIComponent(id)}&side=${side}`;

/** Copies one item out of the library. Unless it's wanted as it is, it comes in a form every client shows, without the place it was taken. */
export async function exportPhoto(id: string, original: boolean): Promise<File> {
  const f = await native.photoExport({ id, original });
  return new File([await (await fetch(Capacitor.convertFileSrc(f.path))).blob()], f.name, { type: f.type });
}
/** An address a video can play from. */
export const playablePhoto = async (id: string) => Capacitor.convertFileSrc((await native.photoExport({ id, original: true })).path);
