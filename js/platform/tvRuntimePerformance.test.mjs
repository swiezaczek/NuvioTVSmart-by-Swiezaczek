import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { isLowMemoryDevice } from "./tvPerformancePolicy.js";

function loadProfile(options) {
  return loadRuntime(options).getTvRuntimePerformanceProfile;
}

function loadRuntime({
  webos = false,
  tizenVersion = "",
  chromium = 0,
  memory = 0,
  measured = null,
  forced = null
}) {
  const source = readFileSync(new URL("./tvRuntimePerformance.js", import.meta.url), "utf8")
    .replace(/^import[\s\S]*?;\r?\n/gm, "")
    .replace(/^export /gm, "");
  return vm.runInNewContext(`${source}\n;({ getTvRuntimePerformanceProfile, setSessionTvTier })`, {
    Platform: {
      isWebOS: () => webos,
      isTizen: () => !webos,
      getName: () => (webos ? "webos" : "tizen")
    },
    TizenCapabilities: { get: () => ({ tizenVersion, chromiumMajorVersion: chromium }) },
    navigator: { userAgent: `Mozilla/5.0 Chrome/${chromium}.0.0.0 Safari/537.36` },
    isLowMemoryDevice,
    readMeasuredTvTier: () => measured,
    readForcedTvTier: () => forced,
    getDeviceMemoryGb: () => memory
  });
}

test("a modern TV with 1 GB of RAM is performance-constrained", () => {
  const tizenProfile = loadProfile({
    tizenVersion: "9.0",
    chromium: 120,
    memory: 1
  })();
  assert.equal(tizenProfile.isPerformanceConstrained, true);
  assert.equal(tizenProfile.isLowMemoryTv, true);
  assert.equal(
    loadProfile({ webos: true, chromium: 87, memory: 1 })().isPerformanceConstrained,
    true
  );
});

test("RAM does not downgrade a modern TV that reports 2 GB or more", () => {
  const tizenProfile = loadProfile({
    tizenVersion: "9.0",
    chromium: 120,
    memory: 2
  })();
  assert.equal(tizenProfile.isPerformanceConstrained, false);
  assert.equal(tizenProfile.isLowMemoryTv, false);
  assert.equal(
    loadProfile({ webos: true, chromium: 87, memory: 2 })().isPerformanceConstrained,
    false
  );
});

test("a modern TV measured slow is constrained without becoming a legacy runtime, while legacy Tizen stays constrained", () => {
  const webosProfile = loadProfile({
    webos: true,
    chromium: 94,
    memory: 2,
    measured: "constrained"
  })();
  assert.equal(webosProfile.isPerformanceConstrained, true);
  assert.equal(webosProfile.isMeasuredSlow, true);
  assert.equal(webosProfile.isLegacyTvRuntime, false);

  const modernTizenProfile = loadProfile({
    tizenVersion: "9.0",
    chromium: 120,
    memory: 2,
    measured: "constrained"
  })();
  assert.equal(modernTizenProfile.isPerformanceConstrained, true);
  assert.equal(modernTizenProfile.isMeasuredSlow, true);
  assert.equal(modernTizenProfile.isLegacyTvRuntime, false);

  const legacyProfile = loadProfile({
    tizenVersion: "5.5",
    chromium: 69,
    memory: 2
  })();
  assert.equal(legacyProfile.isPerformanceConstrained, true);
  assert.equal(legacyProfile.isLegacyTvRuntime, true);
});

test("the forced full tier unconditionally overrides legacy, low-RAM, and measured rules while forced constrained still applies", () => {
  const forcedFullLegacy = loadProfile({
    tizenVersion: "5.0",
    chromium: 63,
    memory: 1,
    forced: "full",
    measured: "constrained"
  })();
  assert.equal(forcedFullLegacy.isPerformanceConstrained, false);
  assert.equal(forcedFullLegacy.isLegacyTvRuntime, false);
  assert.equal(forcedFullLegacy.isMeasuredSlow, false);

  const forcedFullModern = loadProfile({
    tizenVersion: "9.0",
    chromium: 120,
    memory: 2,
    forced: "full",
    measured: "constrained"
  })();
  assert.equal(forcedFullModern.isPerformanceConstrained, false);
  assert.equal(forcedFullModern.isLegacyTvRuntime, false);
  assert.equal(forcedFullModern.isMeasuredSlow, false);

  assert.equal(
    loadProfile({
      tizenVersion: "9.0",
      chromium: 120,
      memory: 2,
      forced: "constrained"
    })().isPerformanceConstrained,
    true
  );
});

test("the session tier lifts the RAM rule and the stored measurement, never the generation rule", () => {
  const lowMemory = loadRuntime({ webos: true, chromium: 132, memory: 1, measured: "constrained" });
  assert.equal(lowMemory.getTvRuntimePerformanceProfile().isPerformanceConstrained, true);
  lowMemory.setSessionTvTier("full");
  assert.equal(lowMemory.getTvRuntimePerformanceProfile().isPerformanceConstrained, false);
  lowMemory.setSessionTvTier("constrained");
  const demoted = lowMemory.getTvRuntimePerformanceProfile();
  assert.equal(demoted.isPerformanceConstrained, true);
  assert.equal(demoted.isMeasuredSlow, true);
  const legacy = loadRuntime({ tizenVersion: "5.0", chromium: 63 });
  legacy.setSessionTvTier("full");
  assert.equal(legacy.getTvRuntimePerformanceProfile().isPerformanceConstrained, true);
});
