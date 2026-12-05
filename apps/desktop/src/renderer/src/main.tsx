import "./tailwind.css";
import "@ovelle/ui/styles.css";
import React from "react";
import ReactDOM from "react-dom/client";
import "./style.css";
import { DemoAuth, FblaDemo, isDemoAuth } from "./FblaDemo";
import "./workflow.css";
import { DesktopAppearance } from "./desktop-appearance";
import type { DesktopRelease } from "@ovelle/ui";
declare global {
  interface Window {
    ovelleWindowChrome?: {
      onFullScreenChange: (listener: (active: boolean) => void) => () => void;
    };
    ovelleDownloads?: {
      loadReleases: () => Promise<DesktopRelease[]>;
      emailLink: (email: string) => Promise<void>;
    };
  }
}

const platform = navigator.userAgent.includes("Windows") ? "windows" : navigator.userAgent.includes("Macintosh") ? "macos" : "other";
document.documentElement.dataset.desktopPlatform = platform;
if (platform === 'macos') {
  const unsubscribe = window.ovelleWindowChrome?.onFullScreenChange((active) => {
    document.documentElement.toggleAttribute('data-mac-full-screen', active);
  });
  import.meta.hot?.dispose(() => unsubscribe?.());
}

const root = ReactDOM.createRoot(document.getElementById("root")!);
const render = (content: React.ReactNode) => root.render(<React.StrictMode>{content}</React.StrictMode>);
if (!isDemoAuth && window.location.search.includes("components")) {
  // The component gallery is a separate document mode, not workspace startup work.
  void import("../../../../shared/ComponentPreview").then(({ default: ComponentPreview }) => render(<ComponentPreview />));
} else {
  render(isDemoAuth ? <DemoAuth /> : <DesktopAppearance><FblaDemo /></DesktopAppearance>);
}
