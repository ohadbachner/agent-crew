import { call } from "./api";

export const changed = "agentCrew.linearChanged";

// The panel stays mounted while sign-in and sign-out happen in the main window.
export function watchConnection(setLinear: (connected: boolean) => void) {
  let current = true;
  const check = () => {
    void call<boolean>("linear_connected").then((value) => { if (current) setLinear(!!value); }).catch(() => {});
  };
  const onChange = (e: StorageEvent) => { if (e.key === changed) check(); };
  check();
  window.addEventListener("storage", onChange);
  return () => { current = false; window.removeEventListener("storage", onChange); };
}
