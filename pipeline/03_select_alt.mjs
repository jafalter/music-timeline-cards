// Stage 3 (Edition 2 variant) — Filter + quota sampling + seed-artist injection.
// See PLAN-edition-02.md §5.
//
// Logs COUNTS ONLY (decade/region/genre distribution) — never artist/title.
// data/<edition>/selection.json is the primary spoiler file (git-ignored).
import fs from "node:fs";
import path from "node:path";
import { loadConfig, DATA, ensureDir, writeJSON, readJSON } from "./lib/paths.mjs";
import { songKey, normalizeArtist, normalizeTitle } from "./lib/normalize.mjs";
import { buildExclusionIndex, isExcluded } from "./lib/match.mjs";
import { decadeKeyOf, selectForDecade, borrowFill } from "./lib/quota.mjs";
import { deezerSearchArtist, deezerArtistTopTracks, deezerAlbumInfo, mapGenre } from "./lib/deezer.mjs";
import { musicbrainzOriginalYear } from "./lib/musicbrainz.mjs";

const quotas = loadConfig("quotas-alt.json");
const altArtists = loadConfig("alt-artists.json");
const CHARTS_ALT = path.join(DATA, "charts-alt");
const MIN_YEAR = 1950;
const MAX_YEAR = new Date().getFullYear();

// ---------------------------------------------------------------------------
// Load + dedupe chart rows to canonical (artistNorm, titleNorm) entries.
// No AT/DE region concept for this edition — everything is INTL (quotas-alt
// .json's region.austria/germany are 0, see PLAN-edition-02.md §4).
// ---------------------------------------------------------------------------
function loadAllChartRows() {
  if (!fs.existsSync(CHARTS_ALT)) return [];
  const rows = [];
  for (const f of fs.readdirSync(CHARTS_ALT).filter((f) => f.endsWith(".json"))) {
    rows.push(...readJSON(path.join(CHARTS_ALT, f)));
  }
  return rows;
}

function dedupeRows(allRows) {
  const map = new Map();
  for (const row of allRows) {
    const key = songKey(row.artist, row.title);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        artist: row.artist,
        title: row.title,
        year: row.year ?? null,
        genre: row.genre && row.genre !== "unknown" ? row.genre : "unknown",
        region: "INTL",
        bestRank: row.sourceRank ?? 9999,
        sources: new Set(row.sources || []),
      });
      continue;
    }
    existing.sources = new Set([...existing.sources, ...(row.sources || [])]);
    if ((row.sourceRank ?? 9999) < existing.bestRank) existing.bestRank = row.sourceRank;
    if (existing.genre === "unknown" && row.genre && row.genre !== "unknown") existing.genre = row.genre;
    if (row.year != null && (existing.year == null || row.year < existing.year)) existing.year = row.year;
  }
  // Second pass: the same recording often appears under different artist
  // credits ("Jimi Hendrix" vs "The Jimi Hendrix Experience"), which songKey
  // can't collapse because the artist strings genuinely differ — and it ends
  // up as two cards playing the identical track. Merge entries that share a
  // normalized title AND year when one artist name contains the other.
  // Merging is TRANSITIVE within a title+year bucket: a duet reaches different
  // sources credited as "Elton John", "Britney Spears" and "Elton John
  // featuring Britney Spears". The first two aren't related to each other, but
  // both are contained in the third — so once the combined credit shows up it
  // links them into one song. Without this the deck ships two cards that play
  // the identical recording.
  const artistRelated = (x, y) => {
    const a = normalizeArtist(x);
    const b = normalizeArtist(y);
    return !!a && !!b && (a === b || a.includes(b) || b.includes(a));
  };
  const mergeInto = (target, e) => {
    target.sources = new Set([...target.sources, ...e.sources]);
    if (e.bestRank < target.bestRank) target.bestRank = e.bestRank;
    if (target.genre === "unknown" && e.genre !== "unknown") target.genre = e.genre;
  };

  const byTitleYear = new Map();
  const merged = [];
  const folded = new Set();
  for (const e of map.values()) {
    const tk = `${normalizeTitle(e.title)}|${e.year ?? "?"}`;
    const bucket = byTitleYear.get(tk) || [];
    const related = e.year != null ? bucket.filter((o) => artistRelated(o.artist, e.artist)) : [];
    if (related.length) {
      const target = related[0];
      mergeInto(target, e);
      // e can bridge previously-unrelated entries in this bucket — fold them in too.
      for (const other of related.slice(1)) {
        mergeInto(target, other);
        folded.add(other);
        bucket.splice(bucket.indexOf(other), 1);
      }
      continue;
    }
    bucket.push(e);
    byTitleYear.set(tk, bucket);
    merged.push(e);
  }
  return merged.filter((e) => !folded.has(e)).map((e) => ({ ...e, sources: [...e.sources] }));
}

// RS500/RS-hiphop/VH1 rows carry no year (those "greatest songs" lists don't
// print one) — resolve it via MusicBrainz (PLAN-edition-02.md §3), same fix
// applied to seed picks below. Mutates `year` in place; leaves it null (row
// stays out of the decade-bucketed pool) on no confident MusicBrainz match.
async function resolveMissingYears(candidates) {
  const missing = candidates.filter((c) => c.year == null);
  if (missing.length === 0) return;
  console.log(`[03_select_alt] resolving ${missing.length} missing year(s) via MusicBrainz (~1/sec, cached)...`);
  let resolved = 0;
  for (let i = 0; i < missing.length; i++) {
    const c = missing[i];
    c.year = await musicbrainzOriginalYear(c.artist, c.title);
    if (c.year != null) resolved++;
    if ((i + 1) % 25 === 0) console.log(`[03_select_alt]   ...${i + 1}/${missing.length} looked up (${resolved} resolved).`);
  }
  console.log(`[03_select_alt] MusicBrainz resolved ${resolved}/${missing.length} missing years.`);
}

function filterCandidates(rows, exclusionIndex) {
  const allowedGenres = new Set([...quotas.genres.targets, "unknown"]);
  return rows.filter((r) => {
    if (r.year == null || r.year < MIN_YEAR || r.year > MAX_YEAR) return false;
    if (!allowedGenres.has(r.genre)) return false;
    if (isExcluded(r, exclusionIndex)) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Quota sampling across decades, with adjacent-decade borrow for shortfalls.
// Identical algorithm to 03_select.mjs — pipeline/lib/quota.mjs is reused
// unchanged (PLAN-edition-02.md §4).
// ---------------------------------------------------------------------------
function runQuotaSampling(candidates) {
  const byDecade = new Map();
  for (const c of candidates) {
    const dk = decadeKeyOf(c.year);
    if (!byDecade.has(dk)) byDecade.set(dk, []);
    byDecade.get(dk).push(c);
  }
  for (const list of byDecade.values()) list.sort((a, b) => a.bestRank - b.bestRank);

  const artistCounts = new Map();
  const decadeKeys = Object.keys(quotas.decades);
  const perDecadePicks = new Map();
  const perDecadeLeftover = new Map();

  for (const dk of decadeKeys) {
    const target = quotas.decades[dk];
    const candidatesForDecade = byDecade.get(dk) || [];
    const { picked } = selectForDecade(dk, candidatesForDecade, target, quotas, artistCounts);
    perDecadePicks.set(dk, picked);
    const pickedSet = new Set(picked);
    perDecadeLeftover.set(
      dk,
      candidatesForDecade.filter((c) => !pickedSet.has(c)),
    );
  }

  const allLeftovers = decadeKeys.flatMap((dk) => perDecadeLeftover.get(dk));
  for (const dk of decadeKeys) {
    const target = quotas.decades[dk];
    const picked = perDecadePicks.get(dk);
    if (picked.length >= target) continue;
    const need = target - picked.length;
    const borrowed = borrowFill(need, allLeftovers, artistCounts, quotas.maxSongsPerArtist);
    picked.push(...borrowed);
  }

  const selected = decadeKeys.flatMap((dk) => perDecadePicks.get(dk));
  return selected;
}

// ---------------------------------------------------------------------------
// Seed artists (alt-artists.json) — 1 forced, exclusion-checked pick each.
// Unlike friends.json, these aren't exempt from genre/era rules (the config
// comment notes this) — but in practice every named artist is already a
// rock/hiphop/electronic act, so this is really just "guarantee 1 pick per
// named artist regardless of whether quota sampling happened to pick them".
// See PLAN-edition-02.md §5.
// ---------------------------------------------------------------------------
function artistMatches(bandName, trackArtistName) {
  if (!trackArtistName) return false;
  const a = normalizeArtist(bandName);
  const b = normalizeArtist(trackArtistName);
  return a === b || a.includes(b) || b.includes(a);
}

async function pickSeedTrack(artistName, candidatesByArtist, exclusionIndex, takenKeys) {
  const key = normalizeArtist(artistName);
  const fromPool = [...(candidatesByArtist.get(key) || [])].sort((a, b) => a.bestRank - b.bestRank);
  for (const c of fromPool) {
    if (c.year == null) continue; // MusicBrainz had no confident match — skip, don't guess
    // Seed picks draw from the SAME pool quota sampling used, and prefer the
    // best-ranked entry — i.e. exactly the one already most likely picked.
    // Without this the deck ships duplicate cards.
    if (takenKeys.has(songKey(c.artist, c.title))) continue;
    if (isExcluded(c, exclusionIndex)) continue;
    return {
      artist: c.artist,
      title: c.title,
      year: c.year,
      genre: c.genre,
      region: "INTL",
      bestRank: c.bestRank,
      sources: c.sources,
      isSeedPick: true,
    };
  }

  // Fallback: same Deezer "artist top tracks" method 03_select.mjs uses for
  // friends.json, but with MusicBrainz supplying the year (fixes the
  // remaster bug at its source for this pool — PLAN-edition-02.md §1/§3).
  const artist = await deezerSearchArtist(artistName);
  if (!artist) return null;
  const tracks = await deezerArtistTopTracks(artist.id, 10);
  const allowedGenres = new Set([...quotas.genres.targets, "unknown"]);
  for (const t of tracks) {
    if (!artistMatches(artistName, t.artist?.name)) continue;
    const candidateArtist = t.artist?.name || artistName;
    const candidate = { artist: candidateArtist, title: t.title, year: null };
    if (takenKeys.has(songKey(candidateArtist, t.title))) continue;
    if (isExcluded(candidate, exclusionIndex)) continue;
    const year = await musicbrainzOriginalYear(candidateArtist, t.title);
    if (year == null) continue;
    // Hold the fallback to the same era/genre bounds pool candidates get —
    // otherwise this path can smuggle in a genre the edition excludes.
    if (year < MIN_YEAR || year > MAX_YEAR) continue;
    const { genres } = await deezerAlbumInfo(t.album?.id);
    const genre = mapGenre(genres);
    if (!allowedGenres.has(genre)) continue;
    return {
      artist: candidateArtist,
      title: t.title,
      year,
      genre,
      region: "INTL",
      bestRank: null,
      sources: ["deezer-artist-top"],
      isSeedPick: true,
    };
  }
  return null;
}

function buildCandidatesByArtist(pool) {
  const map = new Map();
  for (const c of pool) {
    const key = normalizeArtist(c.artist);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(c);
  }
  return map;
}

async function injectSeeds(candidatesByArtist, exclusionIndex, takenKeys, artists = altArtists.artists) {
  const picks = [];
  let resolved = 0;
  for (const artistName of artists) {
    const pick = await pickSeedTrack(artistName, candidatesByArtist, exclusionIndex, takenKeys);
    if (pick) {
      picks.push(pick);
      takenKeys.add(songKey(pick.artist, pick.title)); // also stops two seeds colliding
      resolved++;
    }
  }
  console.log(`[03_select_alt] seed picks resolved: ${resolved}/${artists.length}.`);
  return picks;
}

// The deck must never contain the same song twice. Duplicates have shipped
// from two directions (a seed pick re-taking a general pick, and quota.mjs's
// cross-decade borrow re-taking one candidate for two decades), and both are
// invisible in the decade/genre summaries — so this is a hard failure, not a
// warning. Counts only, never titles.
function assertDistinct(cards) {
  const counts = new Map();
  for (const c of cards) {
    const k = songKey(c.artist, c.title);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const dupeGroups = [...counts.values()].filter((n) => n > 1).length;
  if (dupeGroups > 0) {
    throw new Error(
      `${dupeGroups} song(s) selected more than once (${cards.length} cards, ${counts.size} distinct) — ` +
        `refusing to write a selection containing duplicate cards.`,
    );
  }
}

// If data/<edition>/selection.json already exists, a plain re-run must not
// reshuffle or drop anything already built on top of it (videoId/url/verified
// from Stage 4). Only appends any alt-artists.json artist not represented
// yet. Delete selection.json to force a full rebuild.
async function appendMissingSeeds(exclusionIndex) {
  const selectionPath = path.join(DATA, "selection.json");
  const existing = readJSON(selectionPath);
  const existingArtists = new Set(existing.map((e) => normalizeArtist(e.artist)));
  const missingArtists = altArtists.artists.filter((a) => !existingArtists.has(normalizeArtist(a)));

  if (missingArtists.length === 0) {
    console.log("[03_select_alt] selection.json already exists; no new seed artists to add.");
    return;
  }

  const allRows = loadAllChartRows();
  const deduped = dedupeRows(allRows);
  await resolveMissingYears(deduped);
  const candidatesByArtist = buildCandidatesByArtist(deduped);

  const takenKeys = new Set(existing.map((e) => songKey(e.artist, e.title)));
  const newPicks = await injectSeeds(candidatesByArtist, exclusionIndex, takenKeys, missingArtists);
  let nextId = existing.reduce((max, e) => Math.max(max, e.id), 0) + 1;
  const appended = newPicks.map((c) => ({
    id: nextId++,
    artist: c.artist,
    title: c.title,
    year: c.year,
    region: c.region,
    genre: c.genre,
    source: c.sources,
    isSeedPick: true,
  }));

  assertDistinct([...existing, ...appended]);
  writeJSON(selectionPath, [...existing, ...appended]);
  console.log(
    `[03_select_alt] appended ${appended.length}/${missingArtists.length} new seed pick(s) to the existing ` +
      `${existing.length}-card selection.json (now ${existing.length + appended.length}).`,
  );
}

// ---------------------------------------------------------------------------
async function main() {
  const exclusions = readJSON(path.join(DATA, "exclusions.json"));
  const exclusionIndex = buildExclusionIndex(exclusions.rows || []);

  if (fs.existsSync(path.join(DATA, "selection.json"))) {
    await appendMissingSeeds(exclusionIndex);
    return;
  }

  const allRows = loadAllChartRows();
  console.log(`[03_select_alt] loaded ${allRows.length} raw chart rows.`);

  const deduped = dedupeRows(allRows);
  console.log(`[03_select_alt] deduped to ${deduped.length} canonical songs.`);

  await resolveMissingYears(deduped);
  const candidatesByArtist = buildCandidatesByArtist(deduped);

  const filtered = filterCandidates(deduped, exclusionIndex);
  console.log(`[03_select_alt] ${filtered.length} candidates after exclusion/era/genre filter.`);

  const general = runQuotaSampling(filtered);
  console.log(`[03_select_alt] quota-sampled ${general.length}/${quotas.generalTarget} general picks.`);

  const takenKeys = new Set(general.map((c) => songKey(c.artist, c.title)));
  const seedPicks = await injectSeeds(candidatesByArtist, exclusionIndex, takenKeys);

  const combined = [
    ...general.map((c) => ({ ...c, isSeedPick: false })),
    ...seedPicks,
  ].map((c, i) => ({
    id: i + 1,
    artist: c.artist,
    title: c.title,
    year: c.year,
    region: c.region,
    genre: c.genre,
    source: c.sources,
    isSeedPick: !!c.isSeedPick,
  }));

  assertDistinct(combined);

  ensureDir(DATA);
  writeJSON(path.join(DATA, "selection.json"), combined);

  // Distribution summary — counts only, never titles.
  const decadeCounts = {};
  const regionCounts = {};
  const genreCounts = {};
  for (const c of combined) {
    const dk = decadeKeyOf(c.year);
    decadeCounts[dk] = (decadeCounts[dk] || 0) + 1;
    regionCounts[c.region] = (regionCounts[c.region] || 0) + 1;
    genreCounts[c.genre] = (genreCounts[c.genre] || 0) + 1;
  }
  console.log(`[03_select_alt] wrote ${combined.length} cards to selection.json.`);
  console.log("[03_select_alt] decade distribution:", decadeCounts);
  console.log("[03_select_alt] region distribution:", regionCounts);
  console.log("[03_select_alt] genre distribution:", genreCounts);
}

main().catch((e) => {
  console.error("[03_select_alt] fatal:", e.message);
  process.exit(1);
});
