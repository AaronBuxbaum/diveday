import { offlineStoragePersistence } from "@/features/boarding/offline";

export function storageRefusal() {
  let refused = false;
  return {
    refused: () => refused,
    subscribe: (onChange: () => void) => {
      let listening = true;
      void offlineStoragePersistence()
        .then((answer) => {
          refused = answer === "refused";
          if (listening) onChange();
        })
        .catch(() => {});
      return () => {
        listening = false;
      };
    },
  };
}
