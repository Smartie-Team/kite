import type { Page } from "@playwright/test";

interface Phone {
  access?: "all" | "some" | "none";
  photos?: number;
  /** Whether iOS already lets Kite use the camera. */
  camera?: boolean;
  /** Face ID is set up, and knows whoever looks. */
  face?: boolean;
}
/**
 * Makes the page believe it runs in the iPhone app, with a made-up photo library. Photo n is n places from the newest, and every
 * fifth is a video. What the page asked of the phone is in `window.asked`.
 */
export async function asIphone(page: Page, { access = "all", photos = 5000, camera = false, face = false }: Phone = {}): Promise<void> {
  await page.route("https://photos.test/**", (route) => {
    const n = parseInt(new URL(route.request().url()).searchParams.get("id")!.slice(2), 10);
    return route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="hsl(${(n * 47) % 360},55%,60%)"/><circle cx="${20 + ((n * 13) % 60)}" cy="60" r="22" fill="hsl(${(n * 47 + 60) % 360},60%,45%)"/></svg>` });
  });
  await page.addInitScript(({ access, photos, camera, face }) => {
    const asked: [string, Record<string, unknown>][] = [];
    const listeners: Record<string, ((data: unknown) => void)[]> = {};
    const phone = {
      access, photos, camera, face,
      /** Done on notifications while the page may not have been there. */
      answers: JSON.parse((location.protocol.startsWith("http") && localStorage.getItem("phone.answers")) || "[]") as { id: string }[],
      shared: {} as object,
    };
    const item = (i: number) => ({ id: `p-${i}/L0/001`, video: i % 5 === 4, seconds: 12, w: i % 2 ? 3000 : 4000, h: i % 2 ? 4000 : 3000 });
    const picture = (n: number) => {
      const c = Object.assign(document.createElement("canvas"), { width: 400, height: 300 });
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = `hsl(${(n * 47) % 360} 55% 60%)`;
      ctx.fillRect(0, 0, 400, 300);
      return c.toDataURL("image/jpeg");
    };
    const methods: Record<string, (o: any) => unknown> = {
      secureGet: ({ key }) => ({ value: localStorage.getItem(`phone.${key}`) }),
      secureSet: ({ key, value }) => localStorage.setItem(`phone.${key}`, value),
      secureRemove: ({ key }) => localStorage.removeItem(`phone.${key}`),
      secureRemoveAll: ({ prefix }) => Object.keys(localStorage).filter((k) => k.startsWith(`phone.${prefix}`)).forEach((k) => localStorage.removeItem(k)),
      biometryAvailable: () => ({ type: phone.face ? "face" : "none" }),
      authenticate: () => ({ ok: phone.face }),
      clock: () => ({ ms: Date.now() }),
      forgetFiles: () => undefined,
      display: () => ({ between: false }),
      languages: () => ({ languages: ["en-GB"] }),
      confirm: () => ({ ok: true }),
      modelState: () => ({ status: "absent", progress: 0, bytes: 0 }),
      photoAccess: () => ({ access: phone.access, base: "https://photos.test/" }),
      photoPage: ({ from, count }) => ({ total: phone.photos, items: Array.from({ length: Math.max(0, Math.min(count, phone.photos - from)) }, (_, i) => item(from + i)) }),
      photoAlbums: () => ({ albums: [{ id: "a1", title: "Holidays", count: 40 }] }),
      photoExport: ({ id }) => ({ path: picture(parseInt(id.slice(2), 10)), name: `IMG_${parseInt(id.slice(2), 10)}.jpg`, type: "image/jpeg" }),
      pickFiles: () => ({ files: [] }),
      cameraAccess: () => ({ allowed: phone.camera }),
      answers: () => ({ answers: phone.answers }),
      answered: ({ id }) => {
        phone.answers = phone.answers.filter((a) => a.id !== id);
        localStorage.setItem("phone.answers", JSON.stringify(phone.answers));
      },
      takeShared: () => [phone.shared, (phone.shared = {})][0],
    };
    const names = [...Object.keys(methods), "haptic", "sound", "ready", "appearance", "fieldHeight", "clearNotifications", "photoChooseMore", "systemSettings", "callStart", "callUpdate", "callEnd", "callsForget"];
    // The other plugins only have to be there.
    const others = {
      StatusBar: ["setStyle", "setOverlaysWebView", "show", "hide"], Keyboard: ["setResizeMode", "setAccessoryBarVisible", "hide", "show"],
      PushNotifications: ["checkPermissions", "requestPermissions", "register", "unregister", "removeAllDeliveredNotifications"],
      LocalNotifications: ["checkPermissions", "requestPermissions", "schedule", "registerActionTypes", "getDeliveredNotifications", "removeDeliveredNotifications", "cancel"],
      Badge: ["set", "clear", "checkPermissions", "requestPermissions", "isSupported"], App: ["getLaunchUrl", "getState", "getInfo"],
    };
    const answers: Record<string, unknown> = { checkPermissions: { receive: "denied", display: "denied" }, requestPermissions: { receive: "denied", display: "denied" }, isSupported: { isSupported: true }, getState: { isActive: true }, getDeliveredNotifications: { notifications: [] } };
    Object.assign(window, {
      asked, phone,
      tell: (event: string, data: unknown) => listeners[event]?.forEach((cb) => cb(data)),
      CapacitorCustomPlatform: { name: "ios" },
      Capacitor: {
        PluginHeaders: Object.entries({ Kite: names, ...others }).map(([name, list]) => ({ name, methods: [...list, "addListener", "removeListener"].map((m) => ({ name: m, rtype: m === "addListener" ? "callback" : "promise" })) })),
        nativePromise: async (plugin: string, name: string, o: Record<string, unknown> = {}) => {
          if (plugin !== "Kite") return answers[name];
          asked.push([name, o]);
          return methods[name]?.(o);
        },
        nativeCallback: async (_: string, __: string, o: { eventName: string }, cb: (data: unknown) => void) => {
          (listeners[o.eventName] ??= []).push(cb);
          return String(Math.random());
        },
      },
    });
  }, { access, photos, camera, face });
}
/** What the page asked of the phone, by the name of the method. */
export const asked = (page: Page, name: string) => page.evaluate((n) => (window as unknown as { asked: [string, Record<string, unknown>][] }).asked.filter(([m]) => m === n).map(([, o]) => o), name);
