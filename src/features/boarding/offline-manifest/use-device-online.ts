import { useEffect, useState } from "react";

export function useDeviceOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  return online;
}
