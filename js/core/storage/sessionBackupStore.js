const DATABASE_NAME = "nuvio_auth_session_backup";
const DATABASE_VERSION = 1;
const STORE_NAME = "session";
const RECORD_KEY = "active";
const IDB_TIMEOUT_MS = 1500;

let databasePromise = null;
let openDatabaseHandle = null;

function canUseIndexedDb() {
  return typeof globalThis.indexedDB !== "undefined";
}

function normalizeToken(value) {
  const text = String(value ?? "").trim();
  if (!text || text === "null" || text === "undefined") {
    return null;
  }
  return text;
}

function normalizeBackendUrl(value) {
  return String(value || "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
}

function openDatabase() {
  if (!canUseIndexedDb()) return Promise.resolve(null);
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (database) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (!database) {
        databasePromise = null;
      } else {
        openDatabaseHandle = database;
      }
      resolve(database);
    };

    if (typeof globalThis.setTimeout === "function") {
      timer = globalThis.setTimeout(() => finish(null), IDB_TIMEOUT_MS);
    }

    let request;
    try {
      request = globalThis.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    } catch (_) {
      finish(null);
      return;
    }

    request.onupgradeneeded = () => {
      try {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) {
          database.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      } catch (_) {}
    };
    request.onsuccess = () => finish(request.result || null);
    request.onerror = () => finish(null);
    request.onblocked = () => finish(null);
  });
  return databasePromise;
}

export const SessionBackupStore = {
  async load() {
    try {
      const database = await openDatabase();
      if (!database) return null;
      return await new Promise((resolve) => {
        let settled = false;
        let timer = null;
        const finish = (result) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          resolve(result);
        };
        if (typeof globalThis.setTimeout === "function") {
          timer = globalThis.setTimeout(() => finish(null), IDB_TIMEOUT_MS);
        }
        try {
          const tx = database.transaction(STORE_NAME, "readonly");
          const request = tx.objectStore(STORE_NAME).get(RECORD_KEY);
          request.onsuccess = () => {
            const row = request.result;
            const accessToken = normalizeToken(row?.accessToken);
            const refreshToken = normalizeToken(row?.refreshToken);
            if (!accessToken || !refreshToken) {
              finish(null);
              return;
            }
            finish({
              accessToken,
              refreshToken,
              backendUrl: normalizeBackendUrl(row?.backendUrl),
              updatedAt: Number(row?.updatedAt || 0) || 0
            });
          };
          request.onerror = () => finish(null);
          tx.onerror = () => finish(null);
          tx.onabort = () => finish(null);
        } catch (_) {
          finish(null);
        }
      });
    } catch (_) {
      return null;
    }
  },

  async save({ accessToken, refreshToken, backendUrl = "" } = {}) {
    const normalizedAccessToken = normalizeToken(accessToken);
    const normalizedRefreshToken = normalizeToken(refreshToken);
    if (!normalizedAccessToken || !normalizedRefreshToken) {
      return false;
    }
    try {
      const database = await openDatabase();
      if (!database) return false;
      return await new Promise((resolve) => {
        let settled = false;
        let timer = null;
        const finish = (ok) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          resolve(Boolean(ok));
        };
        if (typeof globalThis.setTimeout === "function") {
          timer = globalThis.setTimeout(() => finish(false), IDB_TIMEOUT_MS);
        }
        try {
          const tx = database.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).put({
            key: RECORD_KEY,
            accessToken: normalizedAccessToken,
            refreshToken: normalizedRefreshToken,
            backendUrl: normalizeBackendUrl(backendUrl),
            updatedAt: Date.now()
          });
          tx.oncomplete = () => finish(true);
          tx.onerror = () => finish(false);
          tx.onabort = () => finish(false);
        } catch (_) {
          finish(false);
        }
      });
    } catch (_) {
      return false;
    }
  },

  async clear() {
    if (!canUseIndexedDb()) return true;
    try {
      const database = await openDatabase();
      if (!database) return false;
      return await new Promise((resolve) => {
        let settled = false;
        let timer = null;
        const finish = (ok) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          resolve(Boolean(ok));
        };
        if (typeof globalThis.setTimeout === "function") {
          timer = globalThis.setTimeout(() => finish(false), IDB_TIMEOUT_MS);
        }
        try {
          const tx = database.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).delete(RECORD_KEY);
          tx.oncomplete = () => finish(true);
          tx.onerror = () => finish(false);
          tx.onabort = () => finish(false);
        } catch (_) {
          finish(false);
        }
      });
    } catch (_) {
      return false;
    }
  },

  resetForTests() {
    databasePromise = null;
    try {
      openDatabaseHandle?.close?.();
    } catch (_) {}
    openDatabaseHandle = null;
  }
};
