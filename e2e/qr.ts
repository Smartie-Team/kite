import { expect, type Page } from "@playwright/test";

/** Replaces the camera with a picture we choose. */
export async function fakeCamera(page: Page) {
  await page.addInitScript(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 640, height: 640 });
    const ctx = canvas.getContext("2d")!;
    const img = new Image();
    Object.assign(window, { __show: (src: string) => (img.src = src) });
    setInterval(() => {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, 640, 640);
      if (img.complete && img.width) ctx.drawImage(img, 80, 80, 480, 480);
    }, 100);
    MediaDevices.prototype.getUserMedia = () => Promise.resolve(canvas.captureStream(10));
  });
}
export async function pointCamera(from: Page, at: Page) {
  const code = at.getByLabel("Sign-in QR code");
  await expect(code).toBeVisible({ timeout: 20_000 });
  await at.waitForTimeout(300);
  const src = await code.evaluate((c) => (c as HTMLCanvasElement).toDataURL());
  await from.evaluate((s) => (window as unknown as { __show(s: string): void }).__show(s), src);
}

export async function openQrOnNewDevice(page: Page, server: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("Homeserver").fill(server);
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Sign in with a QR code" }).click();
}
export async function openLinkDevice(page: Page) {
  await page.locator(".tab-bar").getByText("Settings").click();
  await page.locator(".row", { hasText: "Devices" }).click();
  await page.locator(".row", { hasText: "Link a device" }).click({ timeout: 15_000 });
}
