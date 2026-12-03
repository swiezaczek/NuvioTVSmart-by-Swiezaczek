export const FORK_RELEASE_REPO = "swiezaczek/NuvioTVSmart-by-Swiezaczek";
export const FORK_RELEASE_CHANNEL = "samsung-vetro";
export const FORK_RELEASE_REVISION = 1;

export function formatForkAppVersion(baseVersion) {
  const normalized = String(baseVersion || "").trim();
  if (!normalized) {
    return "0.0.0";
  }
  if (
    !FORK_RELEASE_CHANNEL ||
    !Number.isInteger(FORK_RELEASE_REVISION) ||
    FORK_RELEASE_REVISION < 1 ||
    normalized.includes(`-${FORK_RELEASE_CHANNEL}.`)
  ) {
    return normalized;
  }
  return `${normalized}-${FORK_RELEASE_CHANNEL}.${FORK_RELEASE_REVISION}`;
}
