/* ============================================================================
   WorkPulse DTR - Offline Database Module (db.js)
   Uses IndexedDB as the primary offline-first database with automatic
   fallback to localStorage / in-memory storage inside restricted frames.
   Includes `users` and `payouts` stores for login, salary policy, & paid history.
   ============================================================================ */

const WorkPulseDB = (() => {
  const DB_NAME = "WorkPulseDTR_DB";
  const DB_VERSION = 3;
  const STORES = ["dtr_logs", "work_done", "adjustments", "sync_queue", "meta", "users", "payouts"];
  const FALLBACK_KEY = "workpulse_dtr_fallback_v3";

  let idb = null;
  let useFallback = false;
  let memoryStore = {
    dtr_logs: {},
    work_done: {},
    adjustments: {},
    sync_queue: {},
    meta: {},
    users: {},
    payouts: {}
  };

  function loadFallback() {
    try {
      const raw = localStorage.getItem(FALLBACK_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        STORES.forEach(s => {
          memoryStore[s] = parsed[s] && typeof parsed[s] === "object" ? parsed[s] : {};
        });
      }
    } catch (_) {
      // In-memory only if localStorage is unavailable
    }
  }

  function persistFallback() {
    try {
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(memoryStore));
    } catch (_) {
      // Ignore storage quota / sandbox restrictions
    }
  }

  function open() {
    return new Promise((resolve) => {
      if (typeof indexedDB === "undefined") {
        useFallback = true;
        loadFallback();
        resolve({ engine: "localStorage" });
        return;
      }

      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          STORES.forEach((storeName) => {
            if (!db.objectStoreNames.contains(storeName)) {
              db.createObjectStore(storeName, { keyPath: "id" });
            }
          });
        };
        req.onsuccess = (e) => {
          idb = e.target.result;
          useFallback = false;
          resolve({ engine: "IndexedDB" });
        };
        req.onerror = () => {
          useFallback = true;
          loadFallback();
          resolve({ engine: "localStorage" });
        };
        req.onblocked = () => {
          useFallback = true;
          loadFallback();
          resolve({ engine: "localStorage" });
        };
      } catch (_) {
        useFallback = true;
        loadFallback();
        resolve({ engine: "localStorage" });
      }
    });
  }

  function getEngineName() {
    return useFallback ? "Local Storage (Fallback)" : "IndexedDB (Offline DB)";
  }

  async function getAll(storeName) {
    if (useFallback || !idb) {
      return Object.values(memoryStore[storeName] || {}).map(item => structuredCopy(item));
    }
    return new Promise((resolve, reject) => {
      try {
        const tx = idb.transaction(storeName, "readonly");
        const store = tx.objectStore(storeName);
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      } catch (err) {
        reject(err);
      }
    });
  }

  async function get(storeName, id) {
    if (useFallback || !idb) {
      const val = memoryStore[storeName] && memoryStore[storeName][id];
      return val ? structuredCopy(val) : null;
    }
    return new Promise((resolve, reject) => {
      try {
        const tx = idb.transaction(storeName, "readonly");
        const req = tx.objectStore(storeName).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      } catch (err) {
        reject(err);
      }
    });
  }

  async function put(storeName, record) {
    const clean = structuredCopy(record);
    if (!clean.id) clean.id = generateId(storeName);
    clean.updated_at = clean.updated_at || new Date().toISOString();

    if (useFallback || !idb) {
      if (!memoryStore[storeName]) memoryStore[storeName] = {};
      memoryStore[storeName][clean.id] = clean;
      persistFallback();
      return clean;
    }
    return new Promise((resolve, reject) => {
      try {
        const tx = idb.transaction(storeName, "readwrite");
        tx.objectStore(storeName).put(clean);
        tx.oncomplete = () => resolve(clean);
        tx.onerror = () => reject(tx.error);
      } catch (err) {
        reject(err);
      }
    });
  }

  async function remove(storeName, id) {
    if (useFallback || !idb) {
      if (memoryStore[storeName]) delete memoryStore[storeName][id];
      persistFallback();
      return true;
    }
    return new Promise((resolve, reject) => {
      try {
        const tx = idb.transaction(storeName, "readwrite");
        tx.objectStore(storeName).delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      } catch (err) {
        reject(err);
      }
    });
  }

  async function clearStore(storeName) {
    if (useFallback || !idb) {
      memoryStore[storeName] = {};
      persistFallback();
      return true;
    }
    return new Promise((resolve, reject) => {
      try {
        const tx = idb.transaction(storeName, "readwrite");
        tx.objectStore(storeName).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      } catch (err) {
        reject(err);
      }
    });
  }

  async function clearAll() {
    for (const s of STORES) {
      await clearStore(s);
    }
  }

  async function enqueueSync(table, action, payload) {
    const item = {
      id: generateId("sync"),
      table,
      action,
      record_id: payload.id,
      payload: structuredCopy(payload),
      created_at: new Date().toISOString()
    };
    await put("sync_queue", item);
    return item;
  }

  async function exportSnapshot() {
    const [dtr_logs, work_done, adjustments, meta, users, payouts] = await Promise.all([
      getAll("dtr_logs"),
      getAll("work_done"),
      getAll("adjustments"),
      getAll("meta"),
      getAll("users"),
      getAll("payouts")
    ]);
    return {
      app: "WorkPulse DTR",
      version: 3,
      exported_at: new Date().toISOString(),
      dtr_logs,
      work_done,
      adjustments,
      meta,
      users,
      payouts
    };
  }

  async function importSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") {
      throw new Error("Invalid backup JSON file.");
    }
    const tables = ["dtr_logs", "work_done", "adjustments", "meta", "users", "payouts"];
    for (const t of tables) {
      if (Array.isArray(snapshot[t])) {
        await clearStore(t);
        for (const rec of snapshot[t]) {
          if (rec && rec.id) await put(t, rec);
        }
      }
    }
  }

  function generateId(prefix = "rec") {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function structuredCopy(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  return {
    open,
    getEngineName,
    getAll,
    get,
    put,
    remove,
    clearStore,
    clearAll,
    enqueueSync,
    exportSnapshot,
    importSnapshot,
    generateId
  };
})();
