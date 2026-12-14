// runtime/hooks.js — Extension EventHookBus for attaching LIZE voice/model/animations/UI later without touching core logic

export function createEventHookBus() {
  const listeners = new Map();
  return {
    on(event, fn) {
      if (!event || typeof fn !== "function") return () => {};
      let set = listeners.get(event);
      if (!set) { set = new Set(); listeners.set(event, set); }
      set.add(fn);
      return () => set.delete(fn);
    },
    off(event, fn) {
      listeners.get(event)?.delete(fn);
    },
    emit(event, payload = {}) {
      const set = listeners.get(event);
      if (!set || set.size === 0) return 0;
      let called = 0;
      for (const fn of set) {
        try { fn(payload); called++; } catch {}
      }
      return called;
    },
    clear() {
      listeners.clear();
    },
  };
}
