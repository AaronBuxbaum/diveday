import { offlineStoragePersistence } from "@/features/boarding/offline";

/** Whether the device refused to keep the saved boats, asked once a screen shows the answer. */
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
