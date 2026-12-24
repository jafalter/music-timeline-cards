// MusicBrainz original-release-year lookup. See PLAN-edition-02.md §3.
//
// Fixes the "wrong year from remasters" bug found in Edition 1's friend-band
// picks: Deezer's track/album search frequently resolves to a remastered/
// anniversary reissue album, so its release_date is the reissue date, not
// the original.
//
// Verified during planning against known-remastered tracks: MusicBrainz's
// *recording* search returns hundreds of unrelated live/cover/remix
// recordings for a popular song, each with its own (often wrong/irrelevant)
// first-release-date — NOT usable directly. The *release-group* search is
// far more reliable: it aggregates by the actual single/album release, and
// the earliest first-release-date among non-compilation/live/remix release-
// groups matching the artist is consistently the true original release year
// (confirmed against "Bohemian Rhapsody" -> 1975 and "Smells Like Teen
// Spirit" -> 1991-09-10, both correct against known remaster traps).
import fs from "node:fs";
import path from "node:path";
import { DATA } from "./paths.mjs";
import { fetchJSONCached, sleep } from "./http.mjs";
import { normalizeArtist, normalizeTitle } from "./normalize.mjs";

const RAW = path.join(DATA, "raw", "musicbrainz");
// MusicBrainz's usage policy requires an application name/version plus a way
// to make contact; a generic browser UA gets throttled or blocked.
const USER_AGENT = "music-timeline-cards/0.2 ( https://github.com/topics/hitster ; non-commercial personal deck build )";

// MusicBrainz's usage policy asks for ~1 request/second; enforced with a
// module-level queue so callers don't need to coordinate pacing themselves.
let lastRequestAt = 0;
async function paceRequest() {
  const elapsed = Date.now() - lastRequestAt;
  if (elapsed < 1100) await sleep(1100 - elapsed);
  lastRequestAt = Date.now();
}

function slug(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

const BAD_SECONDARY_TYPES = new Set(["Compilation", "Live", "Remix", "DJ-mix", "Mixtape/Street", "Demo", "Soundtrack"]);
const GOOD_PRIMARY_TYPES = new Set(["Single", "Album", "EP"]);

function artistMatches(requested, candidate) {
  const a = normalizeArtist(requested);
  const b = normalizeArtist(candidate);
  return a === b || a.includes(b) || b.includes(a);
}

// Title matching must be EXACT after normalization. Containment matching
// (either direction) combined with the earliest-year rule below reliably
// produces years that are too early: a same-artist release group whose title
// is a substring of the requested one ("The Wall" vs "Another Brick in the
// Wall") matches and, being older, wins — silently printing a wrong year,
// which is the exact bug this module exists to prevent.
function titleMatches(requested, candidate) {
  return normalizeTitle(requested) === normalizeTitle(candidate);
}

// A release-group dated before recorded popular-music charting for this deck
// is far more likely a mis-match than a real original release.
const MIN_PLAUSIBLE_YEAR = 1950;

// One release-group search, disk-cached. Both lookups below share the cache
// entry, so the looser one never costs an extra request.
async function fetchReleaseGroups(artist, title) {
  const cachePath = path.join(RAW, `rg-${slug(artist)}-${slug(title)}.json`);
  const q = encodeURIComponent(`artist:"${artist}" AND releasegroup:"${title}"`);
  const url = `https://musicbrainz.org/ws/2/release-group/?query=${q}&fmt=json&limit=25`;

  const cacheExisted = fs.existsSync(cachePath);
  if (!cacheExisted) await paceRequest();
  const r = await fetchJSONCached(url, cachePath, {
    timeoutMs: 10000,
    retries: 1,
    headers: { "User-Agent": USER_AGENT },
  });
  if (!r.ok || !r.json?.["release-groups"]) return [];
  return r.json["release-groups"];
}

// Earliest plausible first-release year among artist-matched, non-compilation/
// live/remix release groups whose title satisfies `titlePredicate`.
function earliestYear(groups, artist, titlePredicate) {
  let bestYear = null;
  for (const rg of groups) {
    const artistNames = (rg["artist-credit"] || []).map((a) => a.name).join(" ");
    if (!artistMatches(artist, artistNames)) continue;
    if (!titlePredicate(rg.title || "")) continue;
    if (!GOOD_PRIMARY_TYPES.has(rg["primary-type"])) continue;
    const secondary = rg["secondary-types"] || [];
    if (secondary.some((t) => BAD_SECONDARY_TYPES.has(t))) continue;
    const y = rg["first-release-date"] ? Number(String(rg["first-release-date"]).slice(0, 4)) : null;
    if (!Number.isFinite(y) || y < MIN_PLAUSIBLE_YEAR) continue;
    if (bestYear == null || y < bestYear) bestYear = y;
  }
  return bestYear;
}

// Returns the original/first-release year, or null on no confident match.
// This is the ONLY variant whose answer may be printed on a card.
export async function musicbrainzOriginalYear(artist, title) {
  const groups = await fetchReleaseGroups(artist, title);
  return earliestYear(groups, artist, (candidate) => titleMatches(title, candidate));
}

// GUARD-ONLY, and deliberately looser: accepts a release group whose normalized
// title STARTS WITH the requested one at a word boundary.
//
// Chart rows routinely carry a shortened title — a countdown lists a remix as
// "Blah (Someone Remix)" where the release is "Blah (Subtitle)" — so stripping
// the version suffix leaves a base title that exists nowhere in MusicBrainz
// verbatim, `musicbrainzOriginalYear` returns null, and the A.5 version guard
// has nothing to compare against. A whole-word PREFIX is the narrow relaxation
// that fixes it: it matches "blah" -> "blah subtitle" while still rejecting the
// containment match that caused the too-early-year bug in RESEARCH.md §13.5
// ("the wall" is not a prefix of "another brick in the wall").
//
// NEVER use this for a printed year. A too-early answer here can only make the
// guard reject an already version-marked title — the safe direction, since a
// dropped candidate costs one of thousands while a wrong year is printed on a
// card that ships.
export async function musicbrainzEarliestYearByTitlePrefix(artist, title) {
  const wanted = normalizeTitle(title);
  if (!wanted) return null;
  const groups = await fetchReleaseGroups(artist, title);
  return earliestYear(groups, artist, (candidate) => {
    const c = normalizeTitle(candidate);
    return c === wanted || c.startsWith(wanted + " ");
  });
}
