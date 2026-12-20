function sameCursor(a, b) {
  return a.ordinal === b.ordinal && a.blockKey === b.blockKey && a.occurrence === b.occurrence;
}
function cursorFor(match) {
  return {
    ordinal: match.ordinal,
    blockKey: match.blockKey,
    occurrence: match.occurrence
  };
}
function matchesInDisplayOrder(matches, newestFirst) {
  if (!newestFirst) return matches;
  const ordered = [];
  for (let end = matches.length; end > 0; ) {
    let start = end - 1;
    const ordinal = matches[start].ordinal;
    while (start > 0 && matches[start - 1].ordinal === ordinal) start--;
    for (let index = start; index < end; index++) ordered.push(matches[index]);
    end = start;
  }
  return ordered;
}
function resolveSearchMatch(ordered, cursor, anchorOrdinal, newestFirst) {
  if (cursor) {
    const exact = ordered.find((match) => sameCursor(match, cursor));
    if (exact) return exact;
  }
  const anchor = cursor?.ordinal ?? anchorOrdinal;
  if (anchor === null) return ordered[0] ?? null;
  return ordered.find((match) => newestFirst ? match.ordinal <= anchor : match.ordinal >= anchor) ?? ordered[0] ?? null;
}
function stepSearchMatch(ordered, current, delta, freshQuery = false) {
  if (!ordered.length) return null;
  const index = current ? ordered.findIndex((match) => sameCursor(match, current)) : -1;
  if (freshQuery && index >= 0) return ordered[index];
  const next = index < 0 ? delta > 0 ? 0 : ordered.length - 1 : (index + delta + ordered.length) % ordered.length;
  return ordered[next];
}
export {
  cursorFor,
  matchesInDisplayOrder,
  resolveSearchMatch,
  sameCursor,
  stepSearchMatch
};
