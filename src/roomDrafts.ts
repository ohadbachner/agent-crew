import { useSyncExternalStore } from "react";

// A window keeps unsent text in memory. Changing room or recipient never
// redirects text, and a late acknowledgement clears only the submitted draft.
export function createDrafts<T extends string, Intent = never>() {
  type Draft = { text: string; intent?: Intent };
  type Buffers = { target: T; values: Partial<Record<T, Draft>> };
  const rooms = new Map<string, Buffers>();
  const listeners = new Set<() => void>();
  function changed() { listeners.forEach(f => f()); }
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  function read(id: string) { return rooms.get(id); }
  function edit(id: string, target: T, text?: string, intent?: Intent) {
    const values = { ...read(id)?.values } as Buffers["values"];
    if (text !== undefined) {
      if (text) values[target] = { text, intent };
      else delete values[target];
    }
    rooms.set(id, { target, values });
    changed();
  }
  function sent(id: string, target: T, submitted: Draft) {
    const current = read(id);
    if (current?.values[target] !== submitted) return;
    const values = { ...current.values };
    delete values[target];
    rooms.set(id, { target: current.target, values });
    changed();
  }
  function retain(active: Set<string>, recipients?: Map<string, Set<string>>, fallback?: T) {
    for (const [id, current] of rooms) {
      if (!active.has(id)) { rooms.delete(id); continue; }
      const keep = recipients?.get(id);
      if (!keep) continue;
      const values = { ...current.values };
      for (const key of Object.keys(values) as T[]) if (!keep.has(key)) delete values[key];
      const target = keep.has(current.target) ? current.target : fallback;
      if (!target) rooms.delete(id);
      else if (target !== current.target || Object.keys(values).length !== Object.keys(current.values).length) {
        rooms.set(id, { target, values });
      }
    }
  }
  function useDraft(id: string, initial: T, mode: "select" | "fixed" = "select") {
    const state = useSyncExternalStore(subscribe, () => read(id), () => undefined);
    // Two task editors can be open together. Neither follows the other one's focus.
    const target = mode === "fixed" ? initial : state?.target ?? initial;
    const draft = state?.values[target];
    return {
      target, text: draft?.text ?? "", intent: draft?.intent,
      choose: (next: T) => edit(id, next),
      change: (text: string, intent?: Intent) => edit(id, target, text, intent),
      clear: () => { if (draft) sent(id, target, draft); },
      hasText: (next: T) => !!state?.values[next],
    };
  }
  return { read, edit, sent, retain, useDraft };
}
