// A background Home refresh resolves only the initial catalog batch before its
// first render. Assigning that batch directly discards every already-rendered
// row outside it, so Home regresses to a stripped-down list while deferred
// batches restore the missing rows.
//
// Retained catalog rows must still be configured for this load: returning from
// Settings must not resurrect a catalog that was just disabled. Collection
// rows are rebuilt from the current collection store and therefore are not
// governed by the catalog descriptor set.
function mergedCatalogItemIdentity(item = {}) {
  const id = String(item?.id || item?.videoId || item?.contentId || "").trim();
  if (!id) {
    return "";
  }
  const type = String(item?.apiType || item?.type || "")
    .trim()
    .toLowerCase();
  return `${type}:${id}`;
}

// A background Home refresh or deferred catalog pass fetches page 1 only.
// If the user has already paginated a row past page 1, replacing it with page 1
// deletes mounted cards, clamps track.scrollLeft backwards, and snaps focus
// back to card 0. Keep the paginated tail when page 1 still matches or prepends.
export function preservePaginatedHomeRow(existingRow, freshRow) {
  if (
    !existingRow ||
    !freshRow ||
    existingRow.rowKind === "collection" ||
    freshRow.rowKind === "collection"
  ) {
    return freshRow;
  }
  if (existingRow?.result?.status !== "success" || freshRow?.result?.status !== "success") {
    return freshRow;
  }
  const existingItems = Array.isArray(existingRow?.result?.data?.items)
    ? existingRow.result.data.items
    : [];
  const freshItems = Array.isArray(freshRow?.result?.data?.items) ? freshRow.result.data.items : [];
  if (!freshItems.length || existingItems.length <= freshItems.length) {
    return freshRow;
  }

  const existingIds = existingItems.map(mergedCatalogItemIdentity);
  const freshIds = freshItems.map(mergedCatalogItemIdentity);
  const identitiesAreStable = existingIds.every(Boolean) && freshIds.every(Boolean);

  if (identitiesAreStable && freshIds.every((identity, index) => identity === existingIds[index])) {
    return existingRow;
  }

  let addedCount = 0;
  if (identitiesAreStable) {
    const existingIdSet = new Set(existingIds);
    while (addedCount < freshIds.length && !existingIdSet.has(freshIds[addedCount])) {
      addedCount += 1;
    }
  }
  const remainingFreshIds = freshIds.slice(addedCount);
  const isPurePrepend = Boolean(
    identitiesAreStable &&
    addedCount > 0 &&
    remainingFreshIds.length > 0 &&
    remainingFreshIds.length <= existingIds.length &&
    remainingFreshIds.every((identity, index) => identity === existingIds[index])
  );

  const existingData = existingRow.result?.data || {};
  const freshData = freshRow.result?.data || {};
  const existingNextSkip = Number(existingData.nextSkip || 0);

  if (isPurePrepend) {
    return {
      ...existingRow,
      ...freshRow,
      result: {
        ...freshRow.result,
        ...existingRow.result,
        data: {
          ...freshData,
          ...existingData,
          items: [...freshItems.slice(0, addedCount), ...existingItems],
          nextSkip:
            existingData.supportsSkip !== false && existingNextSkip > 0
              ? existingNextSkip + addedCount
              : existingData.nextSkip
        }
      }
    };
  }

  // Page 1 changed order, but the row already holds paginated pages beyond page 1:
  // keep fresh page 1 at the front and append non-duplicate paginated items so
  // mounted cards past page 1 are never dropped under the user.
  const seenFreshIds = new Set(freshIds.filter(Boolean));
  const preservedTail = existingItems.filter((item, index) => {
    const identity = existingIds[index];
    if (!identity) {
      return index >= freshItems.length;
    }
    if (seenFreshIds.has(identity)) {
      return false;
    }
    seenFreshIds.add(identity);
    return true;
  });
  if (!preservedTail.length) {
    return freshRow;
  }
  const combinedItems = [...freshItems, ...preservedTail];
  return {
    ...existingRow,
    ...freshRow,
    result: {
      ...freshRow.result,
      ...existingRow.result,
      data: {
        ...freshData,
        ...existingData,
        items: combinedItems,
        nextSkip:
          existingData.supportsSkip !== false && existingNextSkip > combinedItems.length
            ? existingNextSkip
            : Math.max(existingNextSkip, combinedItems.length)
      }
    }
  };
}

export function mergeRefreshedHomeRows(
  existingRows = [],
  fetchedRows = [],
  configuredCatalogKeys = null,
  { background = false } = {}
) {
  const fetched = Array.isArray(fetchedRows) ? fetchedRows : [];
  if (!background) {
    return fetched;
  }

  const existing = Array.isArray(existingRows) ? existingRows : [];
  const configured =
    configuredCatalogKeys && typeof configuredCatalogKeys.has === "function"
      ? configuredCatalogKeys
      : Array.isArray(configuredCatalogKeys)
        ? new Set(configuredCatalogKeys.map((key) => String(key)))
        : null;
  const getRowKey = (row) => String(row?.homeCatalogKey || "").trim();
  const isRetainable = (row) => {
    const key = getRowKey(row);
    if (!key || row?.rowKind === "collection" || !configured) {
      return true;
    }
    return configured.has(key);
  };

  const merged = [];
  const positionsByKey = new Map();
  const addRow = (row, isFresh = false) => {
    const key = getRowKey(row);
    if (!key) {
      // Keep independent non-catalog rows independent; using undefined as a
      // Map key would silently collapse them into one row.
      merged.push(row);
      return;
    }
    const existingPosition = positionsByKey.get(key);
    if (existingPosition === undefined) {
      positionsByKey.set(key, merged.length);
      merged.push(row);
      return;
    }
    // Freshly fetched rows win over the retained copy of the same catalog,
    // while preserving paginated pages already loaded past page 1.
    merged[existingPosition] = isFresh
      ? preservePaginatedHomeRow(merged[existingPosition], row)
      : row;
  };

  existing.filter(isRetainable).forEach((row) => addRow(row, false));
  fetched.forEach((row) => addRow(row, true));
  return merged;
}
