"use client";

import { useEffect, useRef, useState } from "react";
import {
  HOME_SCREEN_INSTALL_DISMISSED_KEY,
  homeScreenInstallPreference,
  type InstallPlatform,
  installPlatform,
} from "./home-screen-install";

type InstallPrompt = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

function isInstallPrompt(event: Event): event is InstallPrompt {
  return "prompt" in event && typeof event.prompt === "function" && "userChoice" in event;
}

const INSTALLED_MODES = ["standalone", "fullscreen", "minimal-ui"];

/** Framed, already installed, or put away on this device: nothing to offer. */
function nothingToOffer(displayModes: readonly MediaQueryList[]): boolean {
  return (
    window.self !== window.top ||
    displayModes.some((mode) => mode.matches) ||
    homeScreenInstallPreference.dismissed(() => localStorage)
  );
}

/**
 * **Whether this browser can put DiveDay on its home screen, and the browser's own prompt for it.**
 * `platform` is null wherever there is nothing to offer: on a desktop, in a frame, once installed or
 * put away (here or in another tab). `canPrompt` is true only for an actual deferred browser event,
 * never UA inference.
 */
export function useHomeScreenInstall() {
  const [platform, setPlatform] = useState<InstallPlatform | null>(null);
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    const displayModes = INSTALLED_MODES.map((mode) =>
      window.matchMedia(`(display-mode: ${mode})`),
    );
    const readPlatform = () => {
      try {
        if (
          nothingToOffer(displayModes) ||
          ("standalone" in navigator && Boolean(navigator.standalone))
        ) {
          setPlatform(null);
          setPrompt(null);
          return;
        }
        setPlatform(installPlatform(navigator));
      } catch {
        setPlatform(null);
      }
    };
    const beforeInstall = (event: Event) => {
      // iOS uses Safari's Share menu. Never promise a native sheet there, even for a stray event.
      const device = installPlatform(navigator);
      if (!device?.startsWith("android") || !isInstallPrompt(event)) return;
      readPlatform();
      if (nothingToOffer(displayModes)) return;
      event.preventDefault();
      setPrompt(event);
      setFailed(false);
    };
    const installed = () => {
      homeScreenInstallPreference.dismiss(() => localStorage);
      setPlatform(null);
      setPrompt(null);
    };
    const storageChanged = (event: StorageEvent) => {
      if (event.key === HOME_SCREEN_INSTALL_DISMISSED_KEY || event.key === null) readPlatform();
    };
    readPlatform();
    window.addEventListener("beforeinstallprompt", beforeInstall);
    window.addEventListener("appinstalled", installed);
    window.addEventListener("storage", storageChanged);
    for (const mode of displayModes) mode.addEventListener("change", readPlatform);
    return () => {
      window.removeEventListener("beforeinstallprompt", beforeInstall);
      window.removeEventListener("appinstalled", installed);
      window.removeEventListener("storage", storageChanged);
      for (const mode of displayModes) mode.removeEventListener("change", readPlatform);
    };
  }, []);

  function dismiss() {
    homeScreenInstallPreference.dismiss(() => localStorage);
    setPlatform(null);
    setPrompt(null);
  }

  /** Opens the browser's own sheet; false when it could not, so the caller shows the steps. */
  async function install(): Promise<boolean> {
    if (!prompt || inFlight.current) return true;
    const availablePrompt = prompt;
    inFlight.current = true;
    setBusy(true);
    // A deferred event is single-use, even when its sheet is refused or fails.
    setPrompt(null);
    try {
      await availablePrompt.prompt();
      await availablePrompt.userChoice;
      dismiss();
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return { platform, canPrompt: prompt !== null, busy, failed, install, dismiss };
}
