import test from "node:test";
import assert from "node:assert/strict";
import {
  LATEST_RELEASE_URL,
  getLatestAppUpdate,
  getLatestAppUpdateWithRetry,
  isRemoteAppVersionNewer,
  parseAppVersionParts,
  parseLatestRelease,
  parseTizenPackage,
  parseWebosPackage
} from "./appUpdateService.js";
import {
  FORK_RELEASE_CHANNEL,
  FORK_RELEASE_REPO,
  FORK_RELEASE_REVISION,
  formatForkAppVersion
} from "./forkRelease.js";

test("update check targets the Swiezaczek fork latest release endpoint", async () => {
  assert.equal(FORK_RELEASE_REPO, "swiezaczek/NuvioTVSmart-by-Swiezaczek");
  assert.equal(
    LATEST_RELEASE_URL,
    "https://api.github.com/repos/swiezaczek/NuvioTVSmart-by-Swiezaczek/releases/latest"
  );

  const requestedUrls = [];
  const update = await getLatestAppUpdate({
    currentVersion: "1.5.4-samsung-vetro.1",
    fetchImpl: async (url) => {
      requestedUrls.push(url);
      return {
        ok: true,
        json: async () => ({
          tag_name: "1.5.4-samsung-vetro.2",
          name: "NuvioTVSmart by Swiezaczek 1.5.4-samsung-vetro.2",
          body: "Hotfix release",
          html_url:
            "https://github.com/swiezaczek/NuvioTVSmart-by-Swiezaczek/releases/tag/1.5.4-samsung-vetro.2",
          draft: false,
          prerelease: false
        })
      };
    }
  });

  assert.deepEqual(requestedUrls, [
    "https://api.github.com/repos/swiezaczek/NuvioTVSmart-by-Swiezaczek/releases/latest"
  ]);
  assert.equal(update?.tag, "1.5.4-samsung-vetro.2");
  assert.equal(update?.notes, "Hotfix release");
});

test("formatForkAppVersion appends fork channel and revision without double-suffixing", () => {
  const expected = `1.5.4-${FORK_RELEASE_CHANNEL}.${FORK_RELEASE_REVISION}`;
  assert.equal(formatForkAppVersion("1.5.4"), expected);
  assert.equal(formatForkAppVersion(expected), expected);
  assert.equal(
    formatForkAppVersion("  1.5.5  "),
    `1.5.5-${FORK_RELEASE_CHANNEL}.${FORK_RELEASE_REVISION}`
  );
  assert.equal(formatForkAppVersion(""), "0.0.0");
});

test("version comparison handles fork tags accurately across same, older, hotfix, and upstream bumps", () => {
  assert.deepEqual(parseAppVersionParts("1.5.4-samsung-vetro.1"), [1, 5, 4, 1]);
  assert.deepEqual(parseAppVersionParts("v1.5.4-samsung-vetro.10"), [1, 5, 4, 10]);

  assert.equal(isRemoteAppVersionNewer("1.5.4-samsung-vetro.1", "1.5.4-samsung-vetro.1"), false);
  assert.equal(isRemoteAppVersionNewer("v1.5.4-samsung-vetro.1", "1.5.4-samsung-vetro.1"), false);
  assert.equal(isRemoteAppVersionNewer("1.5.3-samsung-vetro.1", "1.5.4-samsung-vetro.1"), false);
  assert.equal(isRemoteAppVersionNewer("1.5.4", "1.5.4-samsung-vetro.1"), false);

  assert.equal(isRemoteAppVersionNewer("1.5.4-samsung-vetro.2", "1.5.4-samsung-vetro.1"), true);
  assert.equal(isRemoteAppVersionNewer("1.5.4-samsung-vetro.10", "1.5.4-samsung-vetro.2"), true);
  assert.equal(isRemoteAppVersionNewer("1.5.5-samsung-vetro.1", "1.5.4-samsung-vetro.9"), true);
  assert.equal(isRemoteAppVersionNewer("1.5.4-samsung-vetro.1", "1.5.3-samsung-vetro.1"), true);
  assert.equal(isRemoteAppVersionNewer("1.5.4-samsung-vetro.1", "1.5.3"), true);
  assert.equal(isRemoteAppVersionNewer("1.5.4-samsung-vetro.1", "1.5.4"), true);
});

test("getLatestAppUpdate returns null for installed fork release, drafts, and prereleases", async () => {
  const sameRelease = await getLatestAppUpdate({
    currentVersion: "1.5.4-samsung-vetro.1",
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        tag_name: "1.5.4-samsung-vetro.1",
        draft: false,
        prerelease: false
      })
    })
  });
  assert.equal(sameRelease, null);

  assert.equal(
    parseLatestRelease({ tag_name: "1.5.5-samsung-vetro.1", draft: true, prerelease: false }),
    null
  );
  assert.equal(
    parseLatestRelease({ tag_name: "1.5.5-samsung-vetro.1", draft: false, prerelease: true }),
    null
  );
});

test("getLatestAppUpdateWithRetry retries transient 5xx failures and does not retry 404", async () => {
  let transientCalls = 0;
  const recovered = await getLatestAppUpdateWithRetry({
    currentVersion: "1.5.4-samsung-vetro.1",
    retryDelayMs: 0,
    maxAttempts: 2,
    fetchImpl: async () => {
      transientCalls += 1;
      if (transientCalls === 1) {
        return { ok: false, status: 503 };
      }
      return {
        ok: true,
        json: async () => ({
          tag_name: "1.5.5-samsung-vetro.1",
          draft: false,
          prerelease: false
        })
      };
    }
  });
  assert.equal(transientCalls, 2);
  assert.equal(recovered?.tag, "1.5.5-samsung-vetro.1");

  let notFoundCalls = 0;
  await assert.rejects(
    getLatestAppUpdateWithRetry({
      currentVersion: "1.5.4-samsung-vetro.1",
      retryDelayMs: 0,
      maxAttempts: 2,
      fetchImpl: async () => {
        notFoundCalls += 1;
        return { ok: false, status: 404 };
      }
    }),
    (error) => error?.status === 404
  );
  assert.equal(notFoundCalls, 1);
});

test("parseTizenPackage and parseWebosPackage validate fork release assets and checksums", () => {
  const hash = "cd".repeat(32);
  const release = {
    tag_name: "1.5.4-samsung-vetro.3",
    draft: false,
    prerelease: false,
    assets: [
      {
        name: "NuvioTV-Tizen-1.5.4-samsung-vetro.3.wgt",
        size: 1234,
        browser_download_url:
          "https://github.com/swiezaczek/NuvioTVSmart-by-Swiezaczek/releases/download/1.5.4-samsung-vetro.3/NuvioTV-Tizen-1.5.4-samsung-vetro.3.wgt",
        digest: `sha256:${hash}`
      },
      {
        name: "NuvioTV-webOS-1.5.4-samsung-vetro.3.ipk",
        browser_download_url:
          "https://github.com/swiezaczek/NuvioTVSmart-by-Swiezaczek/releases/download/1.5.4-samsung-vetro.3/NuvioTV-webOS-1.5.4-samsung-vetro.3.ipk",
        digest: `sha256:${hash}`
      }
    ]
  };
  const parsed = parseLatestRelease(release);
  assert.deepEqual(parsed?.tizenPackage, {
    url: release.assets[0].browser_download_url,
    size: 1234,
    sha256: hash,
    manifest: null
  });
  assert.deepEqual(parsed?.webosPackage, {
    url: release.assets[1].browser_download_url,
    sha256: hash
  });
  assert.equal(
    parseTizenPackage(
      {
        assets: [
          {
            name: "NuvioTV-Tizen-1.5.4-samsung-vetro.3.wgt",
            browser_download_url: "https://untrusted.example.com/app.wgt",
            digest: `sha256:${hash}`
          }
        ]
      },
      "1.5.4-samsung-vetro.3"
    ),
    null
  );
  assert.equal(
    parseWebosPackage(
      {
        assets: [
          {
            name: "NuvioTV-webOS-1.5.4-samsung-vetro.3.ipk",
            browser_download_url: release.assets[1].browser_download_url,
            digest: "sha256:short"
          }
        ]
      },
      "1.5.4-samsung-vetro.3"
    ),
    null
  );
});
