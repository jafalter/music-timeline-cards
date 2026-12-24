// Stage 3 (Edition 2 variant) — Filter + quota sampling + seed-artist injection.
// See PLAN-edition-02.md §5, and Amendment A (A.3/A.5) for the top-up mode and
// the chart-year-vs-song-year version guard.
//
// Two modes, chosen by whether selection.json exists:
//   - absent  -> full build (quota sampling + seed injection), the original path
//   - present -> topUpSelection(): incremental rebalance of the finished deck
//                against quotas-alt.json's decade targets, never renumbering or
//                reshuffling a retained card.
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
import { musicbrainzOriginalYear, musicbrainzEarliestYearByTitlePrefix } from "./lib/musicbrainz.mjs";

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

// ---------------------------------------------------------------------------
// Version guard — chart year vs. song year. See PLAN-edition-02.md A.5.
//
// The pipeline had no concept of "the year this row charted is not the year
// this song came out". A late-1990s Euro-dance track re-entered an annual
// countdown as a 2020 remix; the scrape was correct, the chart placement was
// real, and the resulting card printed 2020 for a song every player dates to
// the late 1990s. Same class of defect as Edition 1's remaster-year bug,
// entering from the chart side instead of the resolve side.
//
// Rule: if a title carries a version marker in a VERSION POSITION (a trailing
// parenthetical/bracket, or after a trailing dash) and its row year is more
// than VERSION_YEAR_TOLERANCE later than MusicBrainz's original year for the
// de-versioned base title, reject it.
//
// Only a marker in a version position counts. A song genuinely titled "Live
// Forever" or "Cover Me" matches the marker regex but de-versions to itself —
// no suffix was stripped, so there is nothing to be a later version OF, and
// the guard does not apply. Without that rule the guard is a title-keyword
// filter, not a year check.
//
// Deezer's /search/track exposes a `title_version` field that isolates the
// suffix, but it answers a question the title we already hold answers, at the
// cost of a search round-trip per candidate that may resolve to a different
// recording entirely. The de-versioned title below is the string that would be
// printed on the card, which is the one that has to be right.
const VERSION_MARKER_RE = /\b(remix|live|edit|version|rework|re-?master(ed)?|cover|mix)\b/i;
const VERSION_YEAR_TOLERANCE = 5;

// Strips trailing version qualifiers: "(2020 Remix)", "[Live]", "- Radio Edit",
// "– 2011 Remaster". Repeats until stable, since both forms can stack.
function deVersionTitle(title) {
  let t = String(title ?? "").trim();
  for (let i = 0; i < 4; i++) {
    const before = t;
    t = t.replace(/\s*[\(\[][^\)\]]*[\)\]]\s*$/, (m) => (VERSION_MARKER_RE.test(m) ? "" : m)).trim();
    t = t.replace(/\s+[-–—]\s+[^-–—]*$/, (m) => (VERSION_MARKER_RE.test(m) ? "" : m)).trim();
    if (t === before) break;
  }
  return t;
}

// Returns a reason string when the row must be rejected, else null.
// `null` from MusicBrainz means "no confident match", which is not evidence of
// a mismatch — those rows are kept and counted, never silently dropped.
async function versionGuardReason(row) {
  if (row.year == null) return null;
  if (!VERSION_MARKER_RE.test(String(row.title ?? ""))) return null;
  const base = deVersionTitle(row.title);
  if (!base || base === String(row.title).trim()) return null; // marker is in the base title itself
  // Exact-title first; the prefix fallback covers chart rows whose title was
  // already shortened, where the de-versioned base exists nowhere verbatim.
  // Both share one cached MusicBrainz response, so this costs no extra request.
  const originalYear =
    (await musicbrainzOriginalYear(row.artist, base)) ?? (await musicbrainzEarliestYearByTitlePrefix(row.artist, base));
  if (originalYear == null) return null;
  if (row.year > originalYear + VERSION_YEAR_TOLERANCE) {
    return `row year ${row.year} vs. original ${originalYear} (+${row.year - originalYear})`;
  }
  return null;
}

// Marks pool candidates that fail the guard, so the (synchronous)
// filterCandidates and pickSeedTrack can both just skip them. Only
// version-marked titles cost a MusicBrainz lookup — ~90 of ~5,400 candidates.
async function applyVersionGuard(candidates) {
  const marked = candidates.filter((c) => VERSION_MARKER_RE.test(String(c.title ?? "")));
  if (marked.length === 0) return;
  console.log(`[03_select_alt] version guard: checking ${marked.length} version-marked candidate title(s)...`);
  let rejected = 0;
  for (const c of marked) {
    if (await versionGuardReason(c)) {
      c.versionRejected = true;
      rejected++;
    }
  }
  console.log(`[03_select_alt] version guard: rejected ${rejected}/${marked.length} candidate(s) as later versions.`);
}

function filterCandidates(rows, exclusionIndex) {
  const allowedGenres = new Set([...quotas.genres.targets, "unknown"]);
  return rows.filter((r) => {
    if (r.year == null || r.year < MIN_YEAR || r.year > MAX_YEAR) return false;
    if (r.versionRejected) return false; // later version of an older song (A.5)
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

  // Borrowing is GLOBAL, not adjacent (see borrowFill's comment in quota.mjs):
  // this one flat pool is offered to every short decade, so a shortfall is
  // filled from wherever the best-ranked leftovers happen to live. Capped and
  // logged per source decade — uncapped and unlogged, the 1980s quietly
  // contributed ~22 cards to other decades' shortfalls on the first build and
  // nothing in any summary said so.
  const allLeftovers = decadeKeys.flatMap((dk) => perDecadeLeftover.get(dk));
  const borrowedFromDecade = new Map();
  const borrowedForDecade = {};
  for (const dk of decadeKeys) {
    const target = quotas.decades[dk];
    const picked = perDecadePicks.get(dk);
    if (picked.length >= target) continue;
    const need = target - picked.length;
    const borrowed = borrowFill(need, allLeftovers, artistCounts, quotas.maxSongsPerArtist, {
      perSourceDecadeCap: quotas.maxBorrowPerSourceDecade ?? Infinity,
      borrowedFromDecade,
    });
    picked.push(...borrowed);
    if (borrowed.length) borrowedForDecade[dk] = borrowed.length;
    if (borrowed.length < need) {
      console.warn(`[03_select_alt] ${dk}: ${need - borrowed.length} slot(s) left unfilled after borrowing.`);
    }
  }
  if (Object.keys(borrowedForDecade).length) {
    console.log("[03_select_alt] borrowed INTO decade:", borrowedForDecade);
    console.log("[03_select_alt] borrowed FROM decade:", Object.fromEntries(borrowedFromDecade));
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
    // A seed artist with exactly one row across all six sources gets that row
    // whatever it is — which is how a late-1990s track entered the deck dated
    // to the year its remix charted. A.5: skip it and fall through to Deezer.
    if (c.versionRejected) continue;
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
    if (await versionGuardReason({ artist: candidateArtist, title: t.title, year })) continue;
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

// The one assertion that makes "incremental" true rather than merely intended.
// Card `id` IS the QR PNG filename (data/<edition>/qr/<id>.png), so a card that
// keeps its id while changing its song silently repoints an already-generated
// QR code at a different track — a printable deck of wrong links, invisible in
// every count-based summary. Every id present both before and after a top-up
// must carry identical song data.
function assertIdStability(before, after) {
  const beforeById = new Map(before.map((c) => [c.id, c]));
  const drift = [];
  for (const a of after) {
    const b = beforeById.get(a.id);
    if (!b) continue; // genuinely new card
    for (const field of ["artist", "title", "year", "videoId"]) {
      if ((b[field] ?? null) !== (a[field] ?? null)) {
        drift.push(`id ${a.id}: ${field} changed`);
        break;
      }
    }
  }
  if (drift.length) {
    throw new Error(
      `${drift.length} retained card(s) changed identity across the top-up — every retained id must keep its ` +
        `artist/title/year/videoId, because the id is the QR PNG filename. First few: ${drift.slice(0, 5).join("; ")}`,
    );
  }
}

// Ids are never reused, not even after a removal: a removed card's QR PNG stays
// on disk (05_render's generateQrCodes skips ids whose PNG already exists), so
// handing its number to a different song would print that song with the removed
// song's link.
function assertIdsUniqueAndFresh(before, after, newCards) {
  const ids = after.map((c) => c.id);
  const idSet = new Set(ids);
  if (idSet.size !== ids.length) {
    throw new Error(`duplicate card id(s) in the written selection (${ids.length} cards, ${idSet.size} distinct).`);
  }
  // Every added card must carry an id never issued before — including the ids
  // of cards this run removed, whose PNGs are still sitting in the QR dir.
  const beforeIds = new Set(before.map((c) => c.id));
  const collisions = newCards.filter((c) => beforeIds.has(c.id));
  if (collisions.length) {
    throw new Error(
      `${collisions.length} newly added card(s) were issued an id that already existed in the previous selection — ` +
        `their QR PNGs already exist on disk and point at the old song.`,
    );
  }
}

function assertDeckSize(cards) {
  if (cards.length !== quotas.totalCards) {
    throw new Error(
      `deck is ${cards.length} cards, expected exactly ${quotas.totalCards} — a decade could not be filled from the ` +
        `available candidate pool (see the per-decade warnings above). Widen the genre allowlist for the short ` +
        `decade (PLAN-edition-02.md A.4) rather than writing a short deck.`,
    );
  }
}

function decadeHistogram(cards) {
  const h = {};
  for (const dk of Object.keys(quotas.decades)) h[dk] = 0;
  for (const c of cards) {
    const dk = decadeKeyOf(c.year);
    h[dk] = (h[dk] || 0) + 1;
  }
  return h;
}

function countBy(cards, keyFn) {
  const out = {};
  for (const c of cards) {
    const k = keyFn(c);
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

// Incremental rebalance of an EXISTING, finished selection.json against the
// (whole-deck) decade targets in quotas-alt.json. See PLAN-edition-02.md A.3.
//
// This is a TOP-UP, not a rebuild: the shipped deck is resolved, verified,
// sealed into editions/edition-02.enc and has its QR PNGs generated. It removes
// a handful of cards, adds the same number back into the starved decades, and
// leaves every other card — id included — untouched. A from-scratch rebuild is
// not an option any more: 02_exclusions.mjs now ingests edition-02.enc, so
// re-running the full path would exclude the deck from itself (A.6).
//
// Order matters and is not arbitrary: guard-flag, then re-fill freed seed
// artists, THEN take per-decade surplus (counting those seed picks), then fill
// deficits. Removing before re-seeding would let a seed pick land back in a
// decade already trimmed to target and push the deck past 300.
async function topUpSelection(exclusionIndex) {
  const selectionPath = path.join(DATA, "selection.json");
  const before = readJSON(selectionPath);
  const beforeHistogram = decadeHistogram(before);
  console.log(`[03_select_alt] top-up mode: ${before.length} existing cards.`);
  console.log("[03_select_alt] decade histogram BEFORE:", beforeHistogram);
  console.log("[03_select_alt] decade targets        :", quotas.decades);

  // --- candidate pool -------------------------------------------------------
  const allRows = loadAllChartRows();
  const deduped = dedupeRows(allRows);
  console.log(`[03_select_alt] loaded ${allRows.length} raw chart rows, deduped to ${deduped.length} canonical songs.`);
  await resolveMissingYears(deduped);
  await applyVersionGuard(deduped);
  const candidatesByArtist = buildCandidatesByArtist(deduped);
  const rankByKey = new Map();
  for (const c of deduped) rankByKey.set(songKey(c.artist, c.title), c.bestRank);

  // --- 1. cards the version guard retires -----------------------------------
  // A.3 forbids dropping a seed pick; A.5 carves out the single exception, the
  // seed whose chart year is a later remix's year rather than the song's.
  const flaggedIds = new Set();
  let flaggedSeedPicks = 0;
  for (const c of before) {
    if (await versionGuardReason(c)) {
      flaggedIds.add(c.id);
      if (c.isSeedPick) flaggedSeedPicks++;
    }
  }
  console.log(
    `[03_select_alt] version guard flagged ${flaggedIds.size} existing card(s) for removal ` +
      `(${flaggedSeedPicks} of them seed pick(s)).`,
  );

  // --- 2. seed artists left unrepresented by that ---------------------------
  // alt-artists.json is advisory (A.1): a seed that cannot be re-filled with a
  // good pick is skipped, not forced. `takenKeys` starts from EVERY card in the
  // old deck, removed ones included — re-picking a song this run just removed
  // would leave the decade unfixed and burn a QR id for nothing.
  const survivorArtists = new Set(
    before.filter((c) => !flaggedIds.has(c.id)).map((c) => normalizeArtist(c.artist)),
  );
  const missingSeedArtists = altArtists.artists.filter((a) => !survivorArtists.has(normalizeArtist(a)));
  const takenKeys = new Set(before.map((c) => songKey(c.artist, c.title)));
  const seedPicks = missingSeedArtists.length
    ? await injectSeeds(candidatesByArtist, exclusionIndex, takenKeys, missingSeedArtists)
    : [];
  if (missingSeedArtists.length) {
    console.log(
      `[03_select_alt] ${missingSeedArtists.length} seed artist(s) unrepresented; ${seedPicks.length} re-filled, ` +
        `${missingSeedArtists.length - seedPicks.length} left unfilled (advisory, not fatal).`,
    );
  }

  // --- 3. per-decade surplus removals ---------------------------------------
  // Worst-ranked first, non-seed only, deterministic on ties (highest id — the
  // most recently added — goes first).
  const removedIds = new Set(flaggedIds);
  const seedByDecade = countBy(seedPicks, (c) => decadeKeyOf(c.year));
  const rankOfCard = (c) => rankByKey.get(songKey(c.artist, c.title)) ?? 9999;
  for (const [dk, target] of Object.entries(quotas.decades)) {
    const inDecade = before.filter((c) => decadeKeyOf(c.year) === dk);
    const projected = inDecade.filter((c) => !removedIds.has(c.id)).length + (seedByDecade[dk] || 0);
    const extra = projected - target;
    if (extra <= 0) continue;
    const removable = inDecade
      .filter((c) => !removedIds.has(c.id) && !c.isSeedPick)
      .sort((a, b) => rankOfCard(b) - rankOfCard(a) || b.id - a.id);
    if (removable.length < extra) {
      console.warn(
        `[03_select_alt] ${dk}: wanted to remove ${extra} card(s) but only ${removable.length} non-seed card(s) ` +
          `are removable — this decade will stay above target.`,
      );
    }
    for (const c of removable.slice(0, extra)) removedIds.add(c.id);
  }

  const kept = before.filter((c) => !removedIds.has(c.id));
  console.log(`[03_select_alt] removing ${removedIds.size} card(s); ${kept.length} retained.`);

  // --- 4. fill each decade's remaining deficit ------------------------------
  // No cross-decade borrow here, deliberately: quota.mjs's borrow is global,
  // and it is what produced the 1980s bulge this amendment exists to undo. A
  // decade that cannot fill from its own candidates fails assertDeckSize
  // instead of being silently plugged from an oversupplied one.
  const available = filterCandidates(deduped, exclusionIndex).filter(
    (c) => !takenKeys.has(songKey(c.artist, c.title)),
  );
  console.log(`[03_select_alt] ${available.length} candidates available after exclusion/era/genre/version filter.`);

  // The per-artist cap applies across the whole deck, not just this run's adds.
  const artistCounts = new Map();
  for (const c of [...kept, ...seedPicks]) {
    const k = normalizeArtist(c.artist);
    artistCounts.set(k, (artistCounts.get(k) || 0) + 1);
  }

  const byDecade = new Map();
  for (const c of available) {
    const dk = decadeKeyOf(c.year);
    if (!byDecade.has(dk)) byDecade.set(dk, []);
    byDecade.get(dk).push(c);
  }
  for (const list of byDecade.values()) list.sort((a, b) => a.bestRank - b.bestRank);

  const withSeeds = [...kept, ...seedPicks];
  const additions = [];
  const perDecadeAdded = {};
  const perDecadeSupply = {};
  for (const [dk, target] of Object.entries(quotas.decades)) {
    const pool = byDecade.get(dk) || [];
    perDecadeSupply[dk] = pool.length;
    const deficit = target - withSeeds.filter((c) => decadeKeyOf(c.year) === dk).length;
    if (deficit <= 0) continue;
    const { picked } = selectForDecade(dk, pool, deficit, quotas, artistCounts);
    additions.push(...picked);
    perDecadeAdded[dk] = picked.length;
    if (picked.length < deficit) {
      console.warn(
        `[03_select_alt] ${dk}: needed ${deficit} addition(s), pool yielded only ${picked.length} ` +
          `(${pool.length} candidate(s) in this decade after filtering).`,
      );
    }
  }
  console.log("[03_select_alt] candidate supply per decade:", perDecadeSupply);
  console.log("[03_select_alt] additions per decade:", perDecadeAdded);
  console.log("[03_select_alt] addition genre mix:", countBy(additions, (c) => c.genre));
  console.log(
    "[03_select_alt] addition source mix:",
    countBy(additions, (c) => (c.sources || []).slice().sort().join("+") || "none"),
  );

  // --- 5. assemble, assert, write -------------------------------------------
  // Ids continue from the highest id EVER issued, not the highest retained one,
  // so a removed card's number is never handed to a different song.
  let nextId = before.reduce((max, c) => Math.max(max, c.id), 0) + 1;
  const newCards = [...seedPicks, ...additions].map((c) => ({
    id: nextId++,
    artist: c.artist,
    title: c.title,
    year: c.year,
    region: c.region || "INTL",
    genre: c.genre,
    source: c.sources,
    isSeedPick: !!c.isSeedPick,
  }));

  const after = [...kept, ...newCards];
  assertIdStability(before, after);
  assertIdsUniqueAndFresh(before, after, newCards);
  assertDistinct(after);
  assertDeckSize(after);

  writeJSON(selectionPath, after);

  console.log(
    `[03_select_alt] wrote ${after.length} cards: ${kept.length} retained, ${removedIds.size} removed, ` +
      `${newCards.length} added (${seedPicks.length} seed, ${additions.length} quota).`,
  );
  console.log("[03_select_alt] decade histogram BEFORE:", beforeHistogram);
  console.log("[03_select_alt] decade histogram  AFTER:", decadeHistogram(after));
  console.log("[03_select_alt] decade targets        :", quotas.decades);
  console.log("[03_select_alt] genre distribution:", countBy(after, (c) => c.genre));
  console.log("[03_select_alt] region distribution:", countBy(after, (c) => c.region));
  console.log(`[03_select_alt] cards still needing stage-4 resolution: ${after.filter((c) => !c.verified).length}.`);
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

  // An existing selection.json is never reshuffled. Since Amendment A this
  // branch runs the full top-up, which subsumes appendMissingSeeds' job of
  // adding any unrepresented seed artist. appendMissingSeeds is therefore now
  // UNREFERENCED; it is kept because it is the only path that can grow a deck
  // without resizing it to quotas-alt.json's totalCards, which topUpSelection
  // hard-fails on.
  if (fs.existsSync(path.join(DATA, "selection.json"))) {
    await topUpSelection(exclusionIndex);
    return;
  }

  const allRows = loadAllChartRows();
  console.log(`[03_select_alt] loaded ${allRows.length} raw chart rows.`);

  const deduped = dedupeRows(allRows);
  console.log(`[03_select_alt] deduped to ${deduped.length} canonical songs.`);

  await resolveMissingYears(deduped);
  await applyVersionGuard(deduped);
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
