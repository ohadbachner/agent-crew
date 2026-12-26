import { useEffect, useState } from "react";
import { call } from "./api";
import { readLocal, writeLocal } from "./personal";

const KEY = "agentCrew.followChat";
type Selection = { id?: string; hint?: string };
const checking: Selection = { hint: "Checking active chat…" };

export function usePanelChat(panel: boolean) {
  const [enabled, enable] = useState(() => panel && readLocal(KEY) === "true");
  const [selection, select] = useState(checking);
  const following = enabled && panel;
  useEffect(() => {
    if (!following) return;
    let generation = 0;
    let timer: number;
    async function poll() {
      const current = ++generation;
      clearTimeout(timer);
      if (document.hidden) { select(checking); return; }
      let next: Selection;
      try { next = { id: await call<string>("panel_chat") }; }
      catch (e) { next = { hint: typeof e === "string" ? e : "Cannot identify this chat" }; }
      if (generation !== current) return;
      select(old => old.id === next.id && old.hint === next.hint ? old : next);
      timer = window.setTimeout(poll, 500);
    }
    document.addEventListener("visibilitychange", poll);
    void poll();
    return () => {
      ++generation;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [following]);
  return {
    following, selection,
    toggle(next: boolean) {
      select(checking);
      enable(next);
      writeLocal(KEY, next);
    },
  };
}
