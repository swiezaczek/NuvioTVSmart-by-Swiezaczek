import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { isLowMemoryDevice } from "./tvPerformancePolicy.js";

function loadProfile({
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
  return vm.runInNewContext(
    `${source}\n;({ getTvRuntimePerformanceProfile, isModernTizenExemptFromAutoDemotion })`,
    {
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
    }
  );
}

test("a modern TV with 1 GB of RAM is performance-constrained", () => {
  const tizenLowMem = loadProfile({ tizenVersion: "9.0", chromium: 120, memory: 1 });
  const tizenProfile = tizenLowMem.getTvRuntimePerformanceProfile();
  assert.equal(tizenProfile.isPerformanceConstrained, true);
  assert.equal(tizenLowMem.isModernTizenExemptFromAutoDemotion(tizenProfile), false);
  assert.equal(
    loadProfile({ webos: true, chromium: 87, memory: 1 }).getTvRuntimePerformanceProfile()
      .isPerformanceConstrained,
    true
  );
});

test("RAM does not downgrade a modern TV that reports 2 GB or more", () => {
  const tizenModern = loadProfile({ tizenVersion: "9.0", chromium: 120, memory: 2 });
  const tizenProfile = tizenModern.getTvRuntimePerformanceProfile();
  assert.equal(tizenProfile.isPerformanceConstrained, false);
  assert.equal(tizenModern.isModernTizenExemptFromAutoDemotion(tizenProfile), true);
  assert.equal(
    loadProfile({ webos: true, chromium: 87, memory: 2 }).getTvRuntimePerformanceProfile()
      .isPerformanceConstrained,
    false
  );
});

test("a modern non-exempt webOS TV measured slow is constrained without becoming a legacy runtime", () => {
  const webosMeasured = loadProfile({ webos: true, chromium: 94, measured: "constrained" });
  const profile = webosMeasured.getTvRuntimePerformanceProfile();
  assert.equal(profile.isPerformanceConstrained, true);
  assert.equal(profile.isMeasuredSlow, true);
  assert.equal(profile.isLegacyTvRuntime, false);
  assert.equal(webosMeasured.isModernTizenExemptFromAutoDemotion(profile), false);
});

test("modern Samsung Tizen ignores stored measured-slow tiers while legacy Tizen stays constrained", () => {
  const modernTizen = loadProfile({
    tizenVersion: "9.0",
    chromium: 120,
    memory: 2,
    measured: "constrained"
  });
  const modernProfile = modernTizen.getTvRuntimePerformanceProfile();
  assert.equal(modernProfile.isPerformanceConstrained, false);
  assert.equal(modernProfile.isMeasuredSlow, false);
  assert.equal(modernProfile.isLegacyTvRuntime, false);
  assert.equal(modernTizen.isModernTizenExemptFromAutoDemotion(modernProfile), true);

  const legacyTizen = loadProfile({ tizenVersion: "5.5", chromium: 69, memory: 2 });
  const legacyProfile = legacyTizen.getTvRuntimePerformanceProfile();
  assert.equal(legacyProfile.isPerformanceConstrained, true);
  assert.equal(legacyProfile.isLegacyTvRuntime, true);
  assert.equal(legacyTizen.isModernTizenExemptFromAutoDemotion(legacyProfile), false);
});

test("the forced full tier overrides legacy, low-RAM, and measured rules while forced constrained still applies", () => {
  const forcedFull = loadProfile({
    tizenVersion: "5.0",
    chromium: 63,
    memory: 1,
    forced: "full",
    measured: "constrained"
  }).getTvRuntimePerformanceProfile();
  assert.equal(forcedFull.isPerformanceConstrained, false);
  assert.equal(forcedFull.isLegacyTvRuntime, false);
  assert.equal(forcedFull.isMeasuredSlow, false);
  assert.equal(
    loadProfile({
      tizenVersion: "9.0",
      chromium: 120,
      memory: 2,
      forced: "constrained"
    }).getTvRuntimePerformanceProfile().isPerformanceConstrained,
    true
  );
});
