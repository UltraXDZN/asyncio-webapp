/* Versioned local drafts. Never evaluate restored content. */
(() => {
  const KEY = "asyncio-studio.drafts.v1";
  const MAX_SOURCE = 250000;
  const valid = (data) => data && data.version === 1 && Array.isArray(data.tabs)
    && data.tabs.length > 0 && data.tabs.length <= 50
    && new Set(data.tabs.map((tab) => tab?.id)).size === data.tabs.length
    && data.tabs.every((tab) => tab && typeof tab.id === "string" && /^[\w-]{1,100}$/.test(tab.id)
      && typeof tab.name === "string" && tab.name.length > 0 && tab.name.length <= 80
      && typeof tab.source === "string" && tab.source.length <= MAX_SOURCE)
    && data.tabs.some((tab) => tab.id === data.activeId);
  window.SandboxDrafts = {
    key: KEY,
    read(storage) {
      let raw;
      try {
        storage ||= globalThis.localStorage;
        raw = storage.getItem(KEY);
        if (raw === null) return { data: null };
        const data = JSON.parse(raw);
        if (!valid(data)) throw new Error("Invalid draft format");
        return { data };
      } catch {
        if (raw === undefined) return { data: null, blocked: true, warning: "Draft storage is unavailable. Changes stay in this page only." };
        // Preserve the exact damaged/unsupported record before allowing writes.
        try {
          if (raw != null) storage.setItem(KEY + ".recovery." + Date.now(), raw);
          return { data: null, warning: "Previous drafts could not be restored. A recovery copy was kept." };
        } catch {
          return { data: null, blocked: true, warning: "Draft storage is unavailable. Changes stay in this page only." };
        }
      }
    },
    write(data, storage) {
      if (!valid(data)) return false;
      try { (storage || globalThis.localStorage).setItem(KEY, JSON.stringify(data)); return true; }
      catch { return false; }
    },
  };
})();
