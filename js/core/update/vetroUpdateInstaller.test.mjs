import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_VETRO_UPDATER_PORT,
  getVetroUpdaterCandidateBaseUrls,
  resolveVetroUpdateInstaller
} from "./vetroUpdateInstaller.js";

const HASH = "ef".repeat(32);
const tizen = { isTizen: () => true };
const sampleUpdate = {
  tag: "1.5.4-samsung-vetro.3",
  tizenPackage: {
    url: "https://github.com/swiezaczek/NuvioTVSmart-by-Swiezaczek/releases/download/1.5.4-samsung-vetro.3/NuvioTV-Tizen-1.5.4-samsung-vetro.3.wgt",
    sha256: HASH
  }
};

test("getVetroUpdaterCandidateBaseUrls orders loopback before Tizen 9 LAN IP", () => {
  assert.deepEqual(getVetroUpdaterCandidateBaseUrls({ tvIp: "198.51.100.42" }), [
    `http://127.0.0.1:${DEFAULT_VETRO_UPDATER_PORT}`,
    `http://198.51.100.42:${DEFAULT_VETRO_UPDATER_PORT}`
  ]);
  assert.deepEqual(getVetroUpdaterCandidateBaseUrls({ overrideUrl: "off" }), []);
});

test("resolveVetroUpdateInstaller returns null on non-Tizen, missing package, or protected custom channel", async () => {
  assert.equal(
    await resolveVetroUpdateInstaller(sampleUpdate, {
      platform: { isTizen: () => false },
      fetchImpl: async () => assert.fail("must not probe on non-Tizen")
    }),
    null
  );
  assert.equal(
    await resolveVetroUpdateInstaller(
      { tag: "1.5.4-samsung-vetro.3", tizenPackage: null },
      {
        platform: tizen,
        fetchImpl: async () => assert.fail("must not probe without package")
      }
    ),
    null
  );
  assert.equal(
    await resolveVetroUpdateInstaller(sampleUpdate, {
      platform: tizen,
      tvIp: "198.51.100.42",
      fetchImpl: async () => ({
        ok: true,
        text: async () => JSON.stringify({ ok: true, id: "nuvio-updater", channelProtected: true })
      })
    }),
    null
  );
});

test("resolveVetroUpdateInstaller falls back to LAN IP and reports download/install progress", async () => {
  const seenUrls = [];
  let statusPoll = 0;

  const fetchImpl = async (url, init = {}) => {
    seenUrls.push(`${init.method || "GET"} ${url}`);
    if (url === `http://127.0.0.1:${DEFAULT_VETRO_UPDATER_PORT}/health`) {
      throw new Error("net::ERR_ADDRESS_UNREACHABLE");
    }
    if (url === `http://198.51.100.42:${DEFAULT_VETRO_UPDATER_PORT}/health`) {
      return {
        ok: true,
        text: async () => JSON.stringify({ ok: true, id: "nuvio-updater", channelProtected: false })
      };
    }
    if (url === `http://198.51.100.42:${DEFAULT_VETRO_UPDATER_PORT}/install`) {
      const body = JSON.parse(init.body);
      assert.equal(body.tag, sampleUpdate.tag);
      assert.equal(body.sha256, HASH);
      return { ok: true, text: async () => JSON.stringify({ ok: true, accepted: true }) };
    }
    if (url === `http://198.51.100.42:${DEFAULT_VETRO_UPDATER_PORT}/status`) {
      statusPoll += 1;
      if (statusPoll === 1) {
        return {
          ok: true,
          text: async () =>
            JSON.stringify({ phase: "downloading", busy: true, progressPercent: 48 })
        };
      }
      if (statusPoll === 2) {
        return {
          ok: true,
          text: async () =>
            JSON.stringify({ phase: "installing", busy: true, progressPercent: null })
        };
      }
      return {
        ok: true,
        text: async () =>
          JSON.stringify({
            phase: "idle",
            busy: false,
            lastResult: { ok: true, to: sampleUpdate.tag }
          })
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const installer = await resolveVetroUpdateInstaller(sampleUpdate, {
    platform: tizen,
    tvIp: "198.51.100.42",
    fetchImpl,
    pollIntervalMs: 10
  });
  assert.equal(installer?.kind, "vetro");
  assert.equal(installer?.baseUrl, `http://198.51.100.42:${DEFAULT_VETRO_UPDATER_PORT}`);

  const progress = [];
  await installer.install((entry) => progress.push(entry));
  assert.deepEqual(progress, [
    { installing: false, percent: 48 },
    { installing: true, percent: null }
  ]);
  assert.ok(seenUrls.includes(`POST http://198.51.100.42:${DEFAULT_VETRO_UPDATER_PORT}/install`));
});

test("resolveVetroUpdateInstaller completes immediately when shard reports already current and surfaces lastResult.error", async () => {
  let probeCount = 0;
  const protectedResult = await resolveVetroUpdateInstaller(sampleUpdate, {
    platform: tizen,
    tvIp: "198.51.100.42",
    fetchImpl: async () => {
      probeCount += 1;
      return {
        ok: true,
        text: async () => JSON.stringify({ ok: true, id: "nuvio-updater", channelProtected: true })
      };
    }
  });
  assert.equal(protectedResult, null);
  assert.equal(probeCount, 1);

  const installerAlreadyCurrent = await resolveVetroUpdateInstaller(sampleUpdate, {
    platform: tizen,
    fetchImpl: async (url) => {
      if (url.endsWith("/health")) {
        return {
          ok: true,
          text: async () =>
            JSON.stringify({ ok: true, id: "nuvio-updater", channelProtected: false })
        };
      }
      if (url.endsWith("/install")) {
        return { ok: true, text: async () => JSON.stringify({ ok: true, accepted: true }) };
      }
      if (url.endsWith("/status")) {
        return {
          ok: true,
          text: async () =>
            JSON.stringify({
              phase: "idle",
              busy: false,
              installed: { version: sampleUpdate.tag },
              lastResult: null
            })
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
    pollIntervalMs: 10,
    installTimeoutMs: 500
  });
  await installerAlreadyCurrent.install();

  const installerFailed = await resolveVetroUpdateInstaller(sampleUpdate, {
    platform: tizen,
    fetchImpl: async (url) => {
      if (url.endsWith("/health")) {
        return {
          ok: true,
          text: async () =>
            JSON.stringify({ ok: true, id: "nuvio-updater", channelProtected: false })
        };
      }
      if (url.endsWith("/install")) {
        return { ok: true, text: async () => JSON.stringify({ ok: true, accepted: true }) };
      }
      if (url.endsWith("/status")) {
        return {
          ok: true,
          text: async () =>
            JSON.stringify({
              phase: "idle",
              busy: false,
              lastResult: { ok: false, state: "failed", error: "In-place update script aborted" }
            })
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
    pollIntervalMs: 10,
    installTimeoutMs: 500
  });
  await assert.rejects(() => installerFailed.install(), /In-place update script aborted/);
});
