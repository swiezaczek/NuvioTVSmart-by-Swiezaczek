import { Platform } from "../../platform/index.js";
import { withRequestTimeout } from "../network/requestTimeout.js";

export const DEFAULT_VETRO_UPDATER_PORT = 8104;
const DEFAULT_PROBE_TIMEOUT_MS = 1500;
const DEFAULT_POLL_INTERVAL_MS = 400;
const DEFAULT_INSTALL_TIMEOUT_MS = 240_000;

function trimTrailingSlash(url) {
  return String(url || "")
    .trim()
    .replace(/\/+$/, "");
}

function isValidIpv4(value) {
  const ip = String(value || "").trim();
  if (!ip || ip === "0.0.0.0" || ip === "127.0.0.1") {
    return false;
  }
  const parts = ip.split(".");
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)
  );
}

function getTvLanIp() {
  try {
    const ip = String(globalThis.webapis?.network?.getIp?.() || "").trim();
    return isValidIpv4(ip) ? ip : "";
  } catch (_) {
    return "";
  }
}

function getExplicitUpdaterUrlOverride(overrideUrl) {
  if (overrideUrl !== null && overrideUrl !== undefined) {
    return trimTrailingSlash(overrideUrl);
  }
  const envUrl = trimTrailingSlash(globalThis.__NUVIO_ENV__?.VETRO_UPDATER_URL || "");
  if (envUrl) {
    return envUrl;
  }
  try {
    return trimTrailingSlash(globalThis.localStorage?.getItem?.("nuvio.vetroUpdaterUrl") || "");
  } catch (_) {
    return "";
  }
}

export function getVetroUpdaterCandidateBaseUrls({ tvIp = getTvLanIp(), overrideUrl = null } = {}) {
  const explicit = getExplicitUpdaterUrlOverride(overrideUrl);
  if (explicit) {
    if (/^(off|disabled|false|none)$/i.test(explicit)) {
      return [];
    }
    return [explicit];
  }
  const candidates = [`http://127.0.0.1:${DEFAULT_VETRO_UPDATER_PORT}`];
  const resolvedIp = isValidIpv4(tvIp) ? String(tvIp).trim() : "";
  if (resolvedIp) {
    const lanUrl = `http://${resolvedIp}:${DEFAULT_VETRO_UPDATER_PORT}`;
    if (!candidates.includes(lanUrl)) {
      candidates.push(lanUrl);
    }
  }
  return candidates;
}

async function fetchJsonWithTimeout(fetchImpl, url, options, timeoutMs) {
  return withRequestTimeout(async (signal) => {
    const response = await fetchImpl(url, {
      ...options,
      cache: "no-store",
      ...(signal ? { signal } : {})
    });
    const text = typeof response?.text === "function" ? await response.text() : "";
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch (_) {
        body = null;
      }
    } else if (typeof response?.json === "function") {
      try {
        body = await response.json();
      } catch (_) {
        body = null;
      }
    }
    if (!response?.ok) {
      const error = new Error(
        body?.error || `Vetro updater request failed: HTTP ${response?.status || 0}`
      );
      error.status = Number(response?.status || 0);
      throw error;
    }
    return body || {};
  }, timeoutMs);
}

/**
 * Probes the local Vetro Nuvio Auto-Updater Shard (port 8104) on Tizen.
 * Returns null when unavailable or when the installed build is channel-protected.
 */
export async function resolveVetroUpdateInstaller(
  update,
  {
    platform = Platform,
    fetchImpl = globalThis.fetch,
    tvIp,
    overrideUrl = null,
    probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    installTimeoutMs = DEFAULT_INSTALL_TIMEOUT_MS
  } = {}
) {
  const pkg = update?.tizenPackage;
  if (!pkg?.url || !pkg?.sha256 || !platform.isTizen() || typeof fetchImpl !== "function") {
    return null;
  }

  const candidates = getVetroUpdaterCandidateBaseUrls({ tvIp, overrideUrl });
  let baseUrl = null;
  for (const candidate of candidates) {
    try {
      const health = await fetchJsonWithTimeout(
        fetchImpl,
        `${candidate}/health`,
        { method: "GET", headers: { Accept: "application/json" } },
        probeTimeoutMs
      );
      if (health?.ok && health?.id === "nuvio-updater") {
        if (!health?.channelProtected) {
          baseUrl = candidate;
        }
        break;
      }
    } catch (_) {
      // Probe next candidate (e.g. Tizen 9 LAN fallback after loopback block).
    }
  }

  if (!baseUrl) {
    return null;
  }

  return {
    kind: "vetro",
    baseUrl,
    install: (onProgress) =>
      triggerVetroInstall({
        baseUrl,
        update,
        pkg,
        fetchImpl,
        onProgress,
        pollIntervalMs,
        installTimeoutMs
      })
  };
}

async function triggerVetroInstall({
  baseUrl,
  update,
  pkg,
  fetchImpl,
  onProgress,
  pollIntervalMs,
  installTimeoutMs
}) {
  await fetchJsonWithTimeout(
    fetchImpl,
    `${baseUrl}/install`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        tag: update.tag,
        url: pkg.url,
        sha256: pkg.sha256,
        killApp: true,
        relaunchApp: true,
        detached: true
      })
    },
    10_000
  );

  const deadline =
    Date.now() + Math.max(5000, Number(installTimeoutMs) || DEFAULT_INSTALL_TIMEOUT_MS);
  while (Date.now() < deadline) {
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(20, Number(pollIntervalMs) || 400))
    );
    let status;
    try {
      status = await fetchJsonWithTimeout(
        fetchImpl,
        `${baseUrl}/status`,
        { method: "GET", headers: { Accept: "application/json" } },
        5000
      );
    } catch (_) {
      // Connection can drop briefly if the TV is restarting Nuvio right after swap.
      continue;
    }

    const phase = String(status?.phase || "");
    if (phase === "error") {
      throw new Error(status?.error || "Vetro update install failed");
    }
    if (phase === "downloading") {
      const pct = Number(status?.progressPercent);
      onProgress?.({
        installing: false,
        percent: Number.isFinite(pct) ? Math.round(pct) : null
      });
      continue;
    }
    if (phase === "extracting" || phase === "installing") {
      onProgress?.({ installing: true, percent: null });
      continue;
    }
    if (!status?.busy && status?.lastResult?.ok && status?.lastResult?.to === update.tag) {
      return;
    }
    if (!status?.busy && status?.lastResult && status.lastResult.ok === false) {
      throw new Error(
        status?.error || status?.lastResult?.error || "Vetro update install rolled back"
      );
    }
    if (
      !status?.busy &&
      phase === "idle" &&
      status?.installed?.version &&
      status.installed.version === update.tag
    ) {
      return;
    }
  }

  throw new Error("Timed out waiting for Vetro update installation");
}
