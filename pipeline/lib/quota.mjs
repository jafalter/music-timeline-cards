// Decade x region x genre quota sampling. See PLAN.md §5.
import { normalizeArtist } from "./normalize.mjs";

export function decadeKeyOf(year) {
  return `${Math.floor(year / 10) * 10}s`;
}

// Pop/rock are always eligible; electronic/hiphop only from their configured
// decade onward (soft — used as a fill preference, not a hard filter).
export function eligibleGenresForDecade(decadeKey, genresCfg) {
  const decadeStart = parseInt(decadeKey, 10);
  const genres = ["pop", "rock"];
  if (decadeStart >= parseInt(genresCfg.electronicFromDecade, 10)) genres.push("electronic");
  if (decadeStart >= parseInt(genresCfg.hiphopFromDecade, 10)) genres.push("hiphop");
  return genres;
}

// Greedily fills `target` slots from `candidates` (already sorted by chart
// strength, best first), honoring soft region + genre sub-targets and a hard
// per-artist cap — relaxing genre first, then region, when the strict pass
// can't fill the bucket. `artistCounts` is shared/mutated across decades so
// the per-artist cap applies pipeline-wide, not just within one decade.
export function selectForDecade(decadeKey, candidates, target, quotas, artistCounts) {
  const eligibleGenres = eligibleGenresForDecade(decadeKey, quotas.genres);
  const regionTargets = {
    AT: Math.round(target * quotas.region.austria),
    DE: Math.round(target * quotas.region.germany),
  };
  regionTargets.INTL = Math.max(0, target - regionTargets.AT - regionTargets.DE);
  const genreCap = Math.max(1, Math.ceil((target / eligibleGenres.length) * 1.6));

  const picked = [];
  const pickedSet = new Set();
  const regionCounts = { AT: 0, DE: 0, INTL: 0 };
  const genreCounts = {};

  function tryFill(relaxRegion, relaxGenre) {
    for (const c of candidates) {
      if (picked.length >= target) return;
      if (pickedSet.has(c)) continue;
      const artistKey = normalizeArtist(c.artist);
      if ((artistCounts.get(artistKey) || 0) >= quotas.maxSongsPerArtist) continue;
      if (!relaxRegion && regionCounts[c.region] >= regionTargets[c.region]) continue;
      if (!relaxGenre && c.genre !== "unknown" && (genreCounts[c.genre] || 0) >= genreCap) continue;
      picked.push(c);
      pickedSet.add(c);
      regionCounts[c.region]++;
      genreCounts[c.genre] = (genreCounts[c.genre] || 0) + 1;
      artistCounts.set(artistKey, (artistCounts.get(artistKey) || 0) + 1);
    }
  }

  // Strict -> relax genre -> relax region+genre (PLAN.md §5: "relax genre
  // first, then region"). Artist cap is never relaxed.
  tryFill(false, false);
  tryFill(false, true);
  tryFill(true, true);

  return { picked, regionCounts, genreCounts };
}

// Fills any remaining shortfall for a decade from a pooled leftover list,
// honoring only the artist cap.
//
// BORROWING IS GLOBAL, NOT ADJACENT. PLAN.md §5 and this function's own
// previous comment both described an "adjacent-decade borrow", but callers
// (`runQuotaSampling` in both selectors) build ONE flat leftover pool by
// flat-mapping every decade and pass that same array to every short decade —
// so a shortfall is filled from whichever decade happens to have the
// best-ranked leftovers, however far away. Documented rather than changed
// (PLAN-edition-02.md A.4): the borrowed rows are still real songs, they just
// land in the SOURCE decade's bucket of the finished deck, which is how
// Edition 2's 1980s bucket silently grew to 77 while its pre-1980 buckets
// starved. The visibility fix is `borrowedFromDecade` below, not adjacency.
//
// CONSUMES from `leftovers`: callers pass the SAME pooled array once per
// short decade, so a borrowed candidate must be removed from it. A previous
// version only deduped within a single call, which let two different decades
// borrow the identical candidate and put the same song on two cards.
//
// `opts.perSourceDecadeCap` caps how many rows a single SOURCE decade may
// contribute across the whole run (shared via `opts.borrowedFromDecade`, a
// Map the caller owns and reads back for logging). Without it one oversupplied
// decade can absorb an arbitrary share of the deck without that appearing in
// any summary — exactly what happened on the first Edition 2 build.
export function borrowFill(need, leftovers, artistCounts, maxPerArtist, opts = {}) {
  const { perSourceDecadeCap = Infinity, borrowedFromDecade = new Map() } = opts;
  const extra = [];
  for (let i = 0; i < leftovers.length && need > 0; ) {
    const c = leftovers[i];
    const artistKey = normalizeArtist(c.artist);
    if ((artistCounts.get(artistKey) || 0) >= maxPerArtist) {
      i++;
      continue;
    }
    const sourceDecade = decadeKeyOf(c.year);
    if ((borrowedFromDecade.get(sourceDecade) || 0) >= perSourceDecadeCap) {
      i++;
      continue;
    }
    extra.push(c);
    leftovers.splice(i, 1);
    artistCounts.set(artistKey, (artistCounts.get(artistKey) || 0) + 1);
    borrowedFromDecade.set(sourceDecade, (borrowedFromDecade.get(sourceDecade) || 0) + 1);
    need--;
  }
  return extra;
}
