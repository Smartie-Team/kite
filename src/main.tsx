import { createRoot } from "react-dom/client";
import { App } from "./App";
import { shareSound } from "./audioSession";
import { boot } from "./boot";
import { keepDatabasesOpen } from "./lastingDb";
import { platform, trackKeyboard } from "./platform";
import "./styles/index.css";
import { watchTheme } from "./theme";
import { leaveComposingAlone } from "./ui/composing";
import { ErrorScreen } from "./ui/ErrorScreen";

leaveComposingAlone();
keepDatabasesOpen();
document.documentElement.dataset.platform = platform;
watchTheme();
shareSound();
void trackKeyboard();
createRoot(document.getElementById("root")!).render(<ErrorScreen><App /></ErrorScreen>);
void boot();

if (import.meta.env.PROD && platform === "web" && "serviceWorker" in navigator) {
  addEventListener("load", () => void navigator.serviceWorker.register("./sw.js").catch((e) => console.warn("Offline support unavailable", e)));
}
