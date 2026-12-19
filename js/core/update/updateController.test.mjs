import assert from "node:assert/strict";
import test from "node:test";
import { Platform } from "../../platform/index.js";

const HASH = "ab".repeat(32);
const RELEASE_TAG = "1.6.5-samsung-vetro.1";
const RELEASE_WGT_URL = `https://github.com/swiezaczek/NuvioTVSmart-by-Swiezaczek/releases/download/${RELEASE_TAG}/NuvioTV-Tizen-${RELEASE_TAG}.wgt`;

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear()
  };
}

function createFakeElement(tagName = "div") {
  const classes = new Set();
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: String(tagName).toUpperCase(),
    id: "",
    className: "",
    innerHTML: "",
    textContent: "",
    style: {
      display: "",
      removeProperty() {},
      setProperty() {}
    },
    dataset: {},
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (name, force) => {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
      },
      contains: (name) => classes.has(name)
    },
    setAttribute() {},
    getBoundingClientRect: () => ({ height: 64, left: 0, width: 100 }),
    getClientRects: () => [{ width: 100, height: 30 }],
    appendChild(child) {
      children.push(child);
      return child;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      listeners.set(type, fn);
    }
  };
  return el;
}

function installTestDom({ hidden = true } = {}) {
  const docListeners = new Map();
  const body = createFakeElement("body");
  const documentElement = createFakeElement("html");
  const fakeDoc = {
    hidden,
    body,
    documentElement,
    createElement: (tag) => createFakeElement(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      docListeners.set(type, fn);
    }
  };
  globalThis.localStorage = createMemoryStorage();
  globalThis.document = fakeDoc;
  globalThis.window = {
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {}
  };
  globalThis.addEventListener = () => {};
}

function makeGithubReleaseResponse(tag = RELEASE_TAG) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      tag_name: tag,
      name: `NuvioTVSmart ${tag}`,
      body: "Bug fixes",
      html_url: `https://github.com/swiezaczek/NuvioTVSmart-by-Swiezaczek/releases/tag/${tag}`,
      draft: false,
      prerelease: false,
      assets: [
        {
          name: `NuvioTV-Tizen-${tag}.wgt`,
          size: 17_000_000,
          digest: `sha256:${HASH}`,
          browser_download_url: `https://github.com/swiezaczek/NuvioTVSmart-by-Swiezaczek/releases/download/${tag}/NuvioTV-Tizen-${tag}.wgt`
        }
      ]
    })
  };
}

installTestDom();

const {
  downloadUpdate,
  getUpdateState,
  initUpdateController,
  requestManualUpdateCheck,
  resetUpdateControllerForTests
} = await import("./updateController.js");

function withTizenEnv(fn) {
  return async () => {
    const prevPlatform = Platform.current;
    const prevFetch = globalThis.fetch;
    const prevLoader = globalThis.NuvioUpdateLoader;
    const prevTizen = globalThis.tizen;
    installTestDom({ hidden: true });
    Platform.current = { name: "tizen" };
    delete globalThis.NuvioUpdateLoader;
    delete globalThis.tizen;
    resetUpdateControllerForTests();
    try {
      await fn();
    } finally {
      resetUpdateControllerForTests();
      Platform.current = prevPlatform;
      globalThis.fetch = prevFetch;
      if (prevLoader === undefined) delete globalThis.NuvioUpdateLoader;
      else globalThis.NuvioUpdateLoader = prevLoader;
      if (prevTizen === undefined) delete globalThis.tizen;
      else globalThis.tizen = prevTizen;
    }
  };
}

test(
  "Tizen updateController uses Vetro updater even when native shell-2 self-update is unsupported",
  withTizenEnv(async () => {
    globalThis.fetch = async () => makeGithubReleaseResponse();
    const seenProgress = [];
    let installCalls = 0;

    initUpdateController({
      currentVersion: "1.6.4-samsung-vetro.1",
      resolveVetroInstaller: async (update) => {
        assert.equal(update.tag, RELEASE_TAG);
        assert.equal(update.tizenPackage.url, RELEASE_WGT_URL);
        return {
          kind: "vetro",
          baseUrl: "http://198.51.100.42:8104",
          install: async (onProgress) => {
            installCalls += 1;
            onProgress({ installing: false, percent: 55 });
            seenProgress.push({
              isDownloading: getUpdateState().isDownloading,
              isInstalling: getUpdateState().isInstalling,
              downloadProgress: getUpdateState().downloadProgress
            });
            onProgress({ installing: true, percent: null });
            seenProgress.push({
              isDownloading: getUpdateState().isDownloading,
              isInstalling: getUpdateState().isInstalling,
              downloadProgress: getUpdateState().downloadProgress
            });
          }
        };
      }
    });

    await requestManualUpdateCheck();
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(getUpdateState().installMode, "install");
    assert.equal(getUpdateState().vetroSelfUpdateSupported, true);
    assert.equal(getUpdateState().errorMessage, null);

    await downloadUpdate();

    assert.equal(installCalls, 1);
    assert.deepEqual(seenProgress, [
      { isDownloading: true, isInstalling: false, downloadProgress: 0.55 },
      { isDownloading: true, isInstalling: true, downloadProgress: null }
    ]);
    assert.equal(getUpdateState().isDownloading, false);
    assert.equal(getUpdateState().isInstalling, false);
    assert.equal(getUpdateState().errorMessage, null);
  })
);

test(
  "Tizen updateController awaits in-flight Vetro probe when user clicks Install immediately",
  withTizenEnv(async () => {
    globalThis.fetch = async () => makeGithubReleaseResponse();
    let probeCalls = 0;
    let installCalls = 0;
    let releaseProbe;

    initUpdateController({
      currentVersion: "1.6.4-samsung-vetro.1",
      resolveVetroInstaller: () => {
        probeCalls += 1;
        return new Promise((resolve) => {
          releaseProbe = () =>
            resolve({
              kind: "vetro",
              baseUrl: "http://198.51.100.42:8104",
              install: async () => {
                installCalls += 1;
              }
            });
        });
      }
    });

    await requestManualUpdateCheck();
    const pendingInstall = downloadUpdate();
    assert.equal(getUpdateState().isDownloading, true);
    assert.equal(probeCalls, 1);

    releaseProbe();
    await pendingInstall;

    assert.equal(probeCalls, 1);
    assert.equal(installCalls, 1);
    assert.equal(getUpdateState().errorMessage, null);
  })
);

test(
  "Tizen updateController falls back to Nuvio TV Installer notice when Vetro is unavailable and recovers on Retry",
  withTizenEnv(async () => {
    globalThis.fetch = async () => makeGithubReleaseResponse();
    let shardRunning = false;
    let installCalls = 0;

    initUpdateController({
      currentVersion: "1.6.4-samsung-vetro.1",
      resolveVetroInstaller: async () => {
        if (!shardRunning) return null;
        return {
          kind: "vetro",
          baseUrl: "http://127.0.0.1:8104",
          install: async () => {
            installCalls += 1;
          }
        };
      }
    });

    await requestManualUpdateCheck();
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(getUpdateState().installMode, "download");
    await downloadUpdate();

    assert.equal(installCalls, 0);
    assert.match(getUpdateState().errorMessage || "", /Nuvio TV Installer/i);

    shardRunning = true;
    await downloadUpdate();

    assert.equal(installCalls, 1);
    assert.equal(getUpdateState().errorMessage, null);
    assert.equal(getUpdateState().installMode, "install");
  })
);

test(
  "Tizen updateController surfaces Vetro install failure and re-probes on Retry",
  withTizenEnv(async () => {
    globalThis.fetch = async () => makeGithubReleaseResponse();
    let probeCalls = 0;
    let attempt = 0;

    initUpdateController({
      currentVersion: "1.6.4-samsung-vetro.1",
      resolveVetroInstaller: async () => {
        probeCalls += 1;
        return {
          kind: "vetro",
          baseUrl: "http://198.51.100.42:8104",
          install: async () => {
            attempt += 1;
            if (attempt === 1) {
              throw new Error("WGT SHA-256 mismatch");
            }
          }
        };
      }
    });

    await requestManualUpdateCheck();
    await new Promise((resolve) => setTimeout(resolve, 10));

    await downloadUpdate();
    assert.equal(getUpdateState().isDownloading, false);
    assert.equal(getUpdateState().errorMessage, "WGT SHA-256 mismatch");
    assert.equal(getUpdateState().vetroSelfUpdateSupported, false);

    await downloadUpdate();
    assert.equal(probeCalls, 2);
    assert.equal(attempt, 2);
    assert.equal(getUpdateState().errorMessage, null);
  })
);

test(
  "Tizen updateController prefers Vetro updater over native shell-2 self-update when both are present",
  withTizenEnv(async () => {
    globalThis.NuvioUpdateLoader = {
      shell: 2,
      persisted: true,
      running: "1.6.4",
      packageBase: "file:///opt/usr/apps/NuvioTV001/res/wgt/",
      read: () => ({}),
      write: () => true
    };
    globalThis.tizen = { filesystem: { openFile: () => {} } };
    globalThis.fetch = async () => makeGithubReleaseResponse();
    let vetroInstallCalls = 0;

    initUpdateController({
      currentVersion: "1.6.4-samsung-vetro.1",
      resolveVetroInstaller: async () => ({
        kind: "vetro",
        baseUrl: "http://198.51.100.42:8104",
        install: async () => {
          vetroInstallCalls += 1;
        }
      })
    });

    await requestManualUpdateCheck();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await downloadUpdate();

    assert.equal(vetroInstallCalls, 1);
    assert.equal(getUpdateState().errorMessage, null);
    assert.equal(getUpdateState().installMode, "install");
    assert.equal(getUpdateState().showBanner, false);
  })
);

test(
  "Tizen updateController ignores concurrent manual update check while Vetro install is in flight",
  withTizenEnv(async () => {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return makeGithubReleaseResponse();
    };
    let releaseProbe;
    let releaseInstall;
    let installCalls = 0;

    initUpdateController({
      currentVersion: "1.6.4-samsung-vetro.1",
      resolveVetroInstaller: () =>
        new Promise((resolve) => {
          releaseProbe = () =>
            resolve({
              kind: "vetro",
              baseUrl: "http://198.51.100.42:8104",
              install: () => {
                installCalls += 1;
                return new Promise((done) => {
                  releaseInstall = done;
                });
              }
            });
        })
    });

    await requestManualUpdateCheck();
    assert.equal(fetchCalls, 1);

    const pendingInstall = downloadUpdate();
    assert.equal(getUpdateState().isDownloading, true);

    // Triggering a manual check while probing must not clobber the in-flight Vetro install.
    await requestManualUpdateCheck();
    assert.equal(fetchCalls, 1);
    assert.equal(getUpdateState().isDownloading, true);
    assert.equal(getUpdateState().showBanner, true);

    releaseProbe();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(installCalls, 1);

    // Triggering another manual check mid-install must keep the banner visible and not reset state.
    await requestManualUpdateCheck();
    assert.equal(fetchCalls, 1);
    assert.equal(getUpdateState().isDownloading, true);
    assert.equal(getUpdateState().errorMessage, null);

    releaseInstall();
    await pendingInstall;

    assert.equal(getUpdateState().isDownloading, false);
    assert.equal(getUpdateState().errorMessage, null);
    assert.equal(getUpdateState().showBanner, false);
  })
);
