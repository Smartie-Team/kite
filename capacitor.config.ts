import type { CapacitorConfig } from "@capacitor/cli";
import { KeyboardResize } from "@capacitor/keyboard";

const config: CapacitorConfig = {
  appId: "app.kite.matrix",
  appName: "Kite",
  webDir: "dist",
  backgroundColor: "#ffffff",
  ios: {
    // The page handles safe areas itself, so headers can run under the status bar.
    contentInset: "never",
    scrollEnabled: false,
    // Links open in the browser, never inside the app's own web view.
    limitsNavigationsToAppBoundDomains: false,
    allowsLinkPreview: false,
  },
  plugins: {
    Keyboard: { resize: KeyboardResize.None },
    PushNotifications: { presentationOptions: [] },
    LocalNotifications: { presentationOptions: ["banner", "list", "sound"] },
  },
};
export default config;
