// Stage 1 (Edition 2 variant) — Acquire Rock/Hip-Hop/Electronic popularity data.
// See PLAN-edition-02.md §2.
//
// Sources (all scraped live, never hand-typed):
//  - Triple J Hottest 100 (Wikipedia, per-year) — AU youth-radio fan-voted poll.
//  - Billboard genre "number-one songs" lists (Wikipedia, per-decade/per-year) —
//    billboard.com itself is behind a Tollbit paywall gateway for automated
//    requests (confirmed HTTP 402 during planning) and can't be scraped directly
//    any more, so this substitutes Wikipedia's own "number ones" list articles,
//    which cover the same 4 genres (Mainstream Rock, Alternative, Hot Rap
//    Songs, Dance/Electronic) back to each chart's launch. Narrower per-decade
//    depth than a full year-end top-40 would have given, but same reliability
//    tier as every other source here.
//  - Rolling Stone's 500 Greatest Songs / 100 Greatest Hip-Hop Songs — best
//    effort. rollingstone.com's gallery pages only expose ~50 of the full list
//    as static HTML (a "fallback" render of one gallery page; the rest is
//    JS-paginated with no discoverable public API) — degrades to a partial
//    scrape rather than 0 rows, still useful "well-known enough" signal.
//  - Grammy Hall of Fame (Wikipedia, four alphabetical list articles) — the
//    only back-catalogue source here: induction requires a recording to be 25+
//    years old, and the tables carry a native "Year of release" column, so it
//    supplies the pre-1980 depth every other source structurally lacks
//    (PLAN-edition-02.md A.2).
//  - VH1's 100 Greatest Hard Rock Songs — full list, via a Fandom mirror
//    (list.fandom.com) since the original VH1 special has no canonical page.
//
// Every network call is disk-cached under data/<edition>/raw/ so re-runs are
// free. Logs counts only — never artist/title (spoiler hygiene, RESEARCH.md §8).
import * as cheerio from "cheerio";
import fs from "node:fs";
import path from "node:path";
import { DATA, ensureDir, writeJSON } from "./lib/paths.mjs";
import { fetchCached, fetchJSONCached, sleep } from "./lib/http.mjs";
import { normalizeTitle } from "./lib/normalize.mjs";

const CHARTS_ALT = path.join(DATA, "charts-alt");
const RAW = path.join(DATA, "raw");
ensureDir(CHARTS_ALT);
ensureDir(RAW);

const CURRENT_YEAR = new Date().getFullYear();

// ---------------------------------------------------------------------------
// Wikipedia helpers
// ---------------------------------------------------------------------------
function wikiApiUrl(title) {
  return `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(title)}&redirects=1&format=json&prop=text`;
}

async function fetchWikiPageHtml(title, cacheSlug) {
  const cachePath = path.join(RAW, "wikipedia", `${cacheSlug}.json`);
  const wasCached = fs.existsSync(cachePath);
  // A sustained run of many requests (this file makes 60+) has been observed
  // to degrade partway through (likely rate-limiting somewhere between here
  // and Wikipedia) even though any single failing URL succeeds fine in
  // isolation — pace generously and retry harder than the other sources here.
  const r = await fetchJSONCached(wikiApiUrl(title), cachePath, {
    timeoutMs: 15000,
    retries: 2,
    retryDelayMs: 2000,
    // A page that doesn't exist won't start existing on retry — cache the
    // answer so speculative titles cost one request, not three per run.
    isPermanentJsonError: (json) => ["missingtitle", "invalidtitle", "nosuchpageid"].includes(json.error?.code),
  });
  if (!wasCached && !r.fromCache) await sleep(800); // polite pacing between live Wikipedia requests
  if (!r.ok || !r.json?.parse?.text) return null;
  return r.json.parse.text["*"];
}

// Strips footnote markers ([12]), the {{dagger}} "‡" year-end marker, and
// surrounding curly/straight quotes that Wikipedia renders around song titles.
function cleanText(s) {
  return String(s || "")
    .replace(/\[\d+\]/g, "")
    .replace(/‡/g, "")
    .trim();
}

// Wikipedia/rollingstone.com render both double (“ ”) and single (‘ ’) curly
// quotes around titles depending on context, plus plain " / ' in some places.
const QUOTE_CHARS = `"'“”‘’`;
const OPEN_QUOTE_RE = new RegExp(`^[${QUOTE_CHARS}]`);
const CLOSE_QUOTE_RE = new RegExp(`[${QUOTE_CHARS}]$`);

// Wikipedia song cells frequently carry a trailing credit annotation after the
// quoted title — `"Cold Heart (Pnau remix)" (Elton John and Dua Lipa)` — so
// naively stripping only the outer quotes leaves a stray quote plus an artist
// list inside the TITLE, which then gets printed on the card. When the cell
// opens with a quote, keep only that first quoted span.
function stripTitleQuotes(s) {
  const t = cleanText(s);
  const quoted = t.match(new RegExp(`^[${QUOTE_CHARS}](.+?)[${QUOTE_CHARS}]`));
  if (quoted) return quoted[1].trim();
  return t.replace(OPEN_QUOTE_RE, "").replace(CLOSE_QUOTE_RE, "").trim();
}

function yearFromText(s) {
  const m = String(s || "").match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : null;
}

// Rows from "number one songs" lists have no per-row rank — but every one of
// them literally topped its chart, so they rank as 1. Leaving them unranked
// sorted them behind every ranked row (null -> 9999 in the selector), which
// is why the Dance/Electronic chart — the ONLY electronic source — never won
// a single slot in an edition that names electronic as a target genre.
const NUMBER_ONE_RANK = 1;

// ---------------------------------------------------------------------------
// Triple J Hottest 100 — one Wikipedia page per year, table.wikitable.sortable
// with cols [#, Song, Artist, Country of origin]. Confirmed stable URL
// pattern `Triple_J_Hottest_100,_<year>` (redirects to the canonical article
// title, resolved via the API's redirects=1) across 1989-2023 during planning.
// ---------------------------------------------------------------------------
const TRIPLE_J_FIRST_YEAR = 1993; // annual "song of the year" format starts here;
// 1989-1992 were one-off "of all time" polls with a different page shape.

async function fetchTripleJ() {
  const rows = [];
  let failures = 0;
  for (let year = TRIPLE_J_FIRST_YEAR; year <= CURRENT_YEAR - 1; year++) {
    const title = `Triple J Hottest 100, ${year}`;
    const html = await fetchWikiPageHtml(title, `triplej-${year}`);
    if (!html) {
      failures++;
      continue;
    }
    const $ = cheerio.load(html);
    $("sup.reference").remove();
    const table = $("table.wikitable.sortable").first();
    let yearRows = 0;
    table.find("tr").each((_, tr) => {
      const tds = $(tr).find("td");
      if (tds.length < 3) return; // header row or malformed
      const rank = parseInt($(tds[0]).text().trim(), 10);
      const title_ = stripTitleQuotes($(tds[1]).text());
      const artist = cleanText($(tds[2]).text());
      if (!artist || !title_ || !Number.isFinite(rank)) return;
      rows.push({
        artist,
        title: title_,
        year,
        region: "INTL",
        genre: "unknown",
        sourceRank: rank,
        sources: ["triplej_hottest100"],
      });
      yearRows++;
    });
    if (yearRows === 0) failures++;
  }
  if (failures > 0) {
    console.warn(`[01_charts_alt] triplej_hottest100: ${failures} year(s) had no parseable table — skipped.`);
  }
  return rows;
}

// Triple J's "Hottest 100 of All Time" — one-off all-time-favourite polls
// (1998, 2009), not per-year countdowns. Added to backfill 1960s/1970s
// classic-rock depth the per-year countdowns (which only start in 1993, by
// definition biased toward songs released not long before each year's vote)
// structurally can't provide — confirmed during planning that the 2009 poll's
// table carries a real Year column directly (cols: #, Song, Artist, Country
// of origin, Year, ...), so no MusicBrainz resolution needed here.
async function fetchTripleJAllTime(pollYear) {
  const title = `Triple J Hottest 100 of All Time, ${pollYear}`;
  const html = await fetchWikiPageHtml(title, `triplej-alltime-${pollYear}`);
  if (!html) {
    console.warn(`[01_charts_alt] triplej_hottest100_alltime: ${pollYear} poll page unavailable — 0 rows.`);
    return [];
  }
  const $ = cheerio.load(html);
  $("sup.reference").remove();
  const table = $("table.wikitable.sortable").first();
  const rows = [];
  table.find("tr").each((_, tr) => {
    const tds = $(tr).find("td");
    if (tds.length < 5) return; // header row or malformed
    const rank = parseInt($(tds[0]).text().trim(), 10);
    const title_ = stripTitleQuotes($(tds[1]).text());
    const artist = cleanText($(tds[2]).text());
    const year = yearFromText($(tds[4]).text());
    if (!artist || !title_ || !year || !Number.isFinite(rank)) return;
    rows.push({
      artist,
      title: title_,
      year,
      region: "INTL",
      genre: "unknown",
      sourceRank: rank,
      sources: ["triplej_hottest100_alltime"],
    });
  });
  return rows;
}

// ---------------------------------------------------------------------------
// Billboard genre "number-one songs" lists (Wikipedia substitute for the
// blocked billboard.com year-end pages).
// ---------------------------------------------------------------------------

// "Number ones" list tables. These pages come in (at least) two column
// layouts, so columns are located by HEADER TEXT rather than fixed index:
//   - Mainstream Rock:  [Issue date, Song, Artist(s), Weeks]  — the date cell
//     holds only month/day ("January 2"), and the year comes from a
//     `!colspan=N|<year>` section-header row that precedes each year's block.
//   - Alternative / Modern Rock / Rap decades:
//     [Song, Artist, "Reached number one", Weeks, (Ref)] — no section-header
//     rows at all; the year lives in the "Reached number one" date cell.
// An earlier version hardcoded the Mainstream Rock layout (cells[1]/cells[2]
// + section-header year) and silently produced ZERO rows for every page using
// the second layout — a whole genre pillar dropped without a warning. Locating
// columns by header also means tables without Song/Artist headers (per-page
// "artists with most number ones" stats tables) are skipped instead of parsed
// into garbage rows.
function findColumnIndexes($, headerRow) {
  const headers = $(headerRow)
    .find("th,td")
    .map((_, el) => $(el).text().trim().toLowerCase())
    .get();
  const find = (re) => headers.findIndex((h) => re.test(h));
  return {
    song: find(/\b(song|single|title)\b/),
    artist: find(/\b(artist|performer)/),
    date: find(/reached number one|issue date|\bdate\b|^year$/),
    count: headers.length,
  };
}

async function fetchNumberOneByYearSection(title, cacheSlug, genreTag, sourceName) {
  const html = await fetchWikiPageHtml(title, cacheSlug);
  if (!html) return [];
  const $ = cheerio.load(html);
  $("sup.reference").remove();
  const rows = [];
  $("table.wikitable").each((_, table) => {
    const trs = $(table).find("tr");
    if (trs.length < 10) return; // legend/key tables, not a chart listing
    const cols = findColumnIndexes($, trs[0]);
    if (cols.song < 0 || cols.artist < 0) return; // e.g. a stats table — skip entirely
    const needed = Math.max(cols.song, cols.artist);
    let currentYear = null;
    trs.slice(1).each((__, tr) => {
      const cells = $(tr).find("th,td");
      if (cells.length === 1) {
        const y = yearFromText($(cells[0]).text());
        if (y) currentYear = y;
        return;
      }
      if (cells.length <= needed) return;
      const songText = cleanText($(cells[cols.song]).text());
      const artistText = cleanText($(cells[cols.artist]).text());
      const rowYear =
        (cols.date >= 0 && cells.length > cols.date ? yearFromText($(cells[cols.date]).text()) : null) || currentYear;
      if (!songText || !artistText || !rowYear) return;
      rows.push({
        artist: artistText,
        title: stripTitleQuotes(songText),
        year: rowYear,
        region: "INTL",
        genre: genreTag,
        sourceRank: NUMBER_ONE_RANK, // reached #1 on its chart
        sources: [sourceName],
      });
    });
  });
  if (rows.length === 0) {
    console.warn(`[01_charts_alt] ${sourceName}: "${title}" parsed to 0 rows — page layout may have changed.`);
  }
  return rows;
}

// Flat, non-sectioned table (a single year already): [No., Title, Artist(s)].
async function fetchNumberOneFlatYear(title, cacheSlug, year, genreTag, sourceName) {
  const html = await fetchWikiPageHtml(title, cacheSlug);
  if (!html) return [];
  const $ = cheerio.load(html);
  $("sup.reference").remove();
  const rows = [];
  const table = $("table.wikitable").first();
  table.find("tr").each((_, tr) => {
    const tds = $(tr).find("td");
    if (tds.length < 3) return;
    const rank = parseInt($(tds[0]).text().trim(), 10);
    const titleText = cleanText($(tds[1]).text());
    const artistText = cleanText($(tds[2]).text());
    if (!titleText || !artistText || !Number.isFinite(rank)) return;
    rows.push({
      artist: artistText,
      title: stripTitleQuotes(titleText),
      year,
      region: "INTL",
      genre: genreTag,
      sourceRank: rank,
      sources: [sourceName],
    });
  });
  return rows;
}

// Artist-grouped table with rowspan (Dance/Electronic number-ones): the
// Total/Artist/Ref columns only appear on the first row of each artist's
// rowspan group; continuation rows carry just [Song, Peak date, Weeks].
// Confirmed shape during planning (List of artists who reached number one on
// the Hot Dance/Electronic Songs).
async function fetchDanceElectronicNumberOnes() {
  const title = "List of artists who reached number one on the Hot Dance/Electronic Songs";
  const html = await fetchWikiPageHtml(title, "dance-electronic-number-ones");
  if (!html) return [];
  const $ = cheerio.load(html);
  $("sup.reference").remove();
  const rows = [];
  // The page has 2 wikitables; the data table is the sortable one.
  const table = $("table.wikitable.sortable").first();
  let currentArtist = null;
  // This table is grouped BY ARTIST, so a collaboration is listed once under
  // each collaborator — the same recording, twice, with no combined credit to
  // link them. Within one chart's #1 list, the same title+year IS one song.
  const seen = new Set();
  const isDuplicate = (title, year) => {
    const k = `${normalizeTitle(title)}|${year}`;
    if (seen.has(k)) return true;
    seen.add(k);
    return false;
  };
  table.find("tr").each((_, tr) => {
    const cells = $(tr).find("th,td");
    if (cells.length === 0) return;
    if (cells.length >= 5) {
      // New artist group: [Total, Artist, Song, Peak date, Weeks, Ref?]
      currentArtist = cleanText($(cells[1]).text());
      const songText = stripTitleQuotes($(cells[2]).text());
      const year = yearFromText($(cells[3]).text());
      if (currentArtist && songText && year && !isDuplicate(songText, year)) {
        rows.push({
          artist: currentArtist,
          title: songText,
          year,
          region: "INTL",
          genre: "electronic",
          sourceRank: NUMBER_ONE_RANK,
          sources: ["billboard_dance_electronic_no1"],
        });
      }
      return;
    }
    if (cells.length >= 2 && cells.length <= 4 && currentArtist) {
      // Continuation row for the same artist: [Song, Peak date, Weeks]
      const songText = stripTitleQuotes($(cells[0]).text());
      const year = yearFromText($(cells[1]).text());
      if (songText && year && !isDuplicate(songText, year)) {
        rows.push({
          artist: currentArtist,
          title: songText,
          year,
          region: "INTL",
          genre: "electronic",
          sourceRank: NUMBER_ONE_RANK,
          sources: ["billboard_dance_electronic_no1"],
        });
      }
    }
  });
  return rows;
}

async function fetchBillboardGenreNumberOnes() {
  const rows = [];

  // Mainstream Rock — 1981 chart launch.
  for (const decade of ["1980s", "1990s", "2000s", "2010s", "2020s"]) {
    const r = await fetchNumberOneByYearSection(
      `List of Billboard Mainstream Rock number-one songs of the ${decade}`,
      `mainstream-rock-${decade}`,
      "rock",
      "billboard_mainstream_rock_no1",
    );
    rows.push(...r);
  }

  // Alternative / Modern Rock — chart renamed across its history; Wikipedia
  // splits the "number ones" list pages under the name used at the time.
  const altPages = [
    ["List of Billboard Modern Rock Tracks number ones of the 1980s", "modern-rock-1980s"],
    ["List of Billboard Modern Rock Tracks number ones of the 1990s", "modern-rock-1990s"],
    ["List of Billboard Modern Rock Tracks number ones of the 2000s", "modern-rock-2000s"],
    ["List of Billboard Alternative Songs number ones of the 2010s", "alternative-2010s"],
    ["List of Billboard Alternative Airplay number ones of the 2020s", "alternative-2020s"],
  ];
  for (const [pageTitle, slug] of altPages) {
    const r = await fetchNumberOneByYearSection(pageTitle, slug, "rock", "billboard_alternative_no1");
    rows.push(...r);
  }

  // Hot Rap Songs — decade pages for pre-2009 depth, per-year year-end pages
  // (top 25-50) for 2009+ where Wikipedia has them.
  const rapDecadePages = [
    ["List of Billboard number-one rap singles of the 1980s and 1990s", "rap-1980s-1990s"],
    ["List of Billboard number-one rap singles of the 2000s", "rap-2000s"],
    ["List of Billboard Hot Rap Songs number ones of the 2010s", "rap-2010s"],
  ];
  for (const [pageTitle, slug] of rapDecadePages) {
    const r = await fetchNumberOneByYearSection(pageTitle, slug, "hiphop", "billboard_hot_rap_no1");
    rows.push(...r);
  }
  let rapYearEndFailures = 0;
  for (let year = 2009; year <= CURRENT_YEAR - 1; year++) {
    const r = await fetchNumberOneFlatYear(
      `Billboard Year-End Hot Rap Songs of ${year}`,
      `rap-yearend-${year}`,
      year,
      "hiphop",
      "billboard_hot_rap_yearend",
    );
    if (r.length === 0) rapYearEndFailures++;
    rows.push(...r);
  }
  if (rapYearEndFailures > 0) {
    console.warn(`[01_charts_alt] billboard_hot_rap_yearend: ${rapYearEndFailures} year(s) unavailable — skipped.`);
  }

  // Dance/Electronic — single artist-grouped page, chart launched Jan 2013.
  rows.push(...(await fetchDanceElectronicNumberOnes()));

  return rows;
}

// ---------------------------------------------------------------------------
// Grammy Hall of Fame — four alphabetical Wikipedia list articles.
// See PLAN-edition-02.md A.2.
//
// Every other source here is structurally post-1980 (the Billboard genre
// "number ones" lists begin when each chart launched, ~1981; Triple J's
// per-year countdown begins 1993), which is why Edition 2's first build came
// out with 9 cards in the 1960s and 24 in the 1970s. Hall of Fame eligibility
// requires a recording to be at least 25 years old, so this source is the
// exact inverse — and, unlike the year-less Rolling Stone galleries, it prints
// a native "Year of release" column, so its rows need no MusicBrainz guessing.
//
// Confirmed layout (2026-09-03), identical across all four articles: one
// table.wikitable with columns
//   Title | Artist | Record label | Year of release | Genre | Format | Year inducted
// — note the A–D article capitalises the last header "Year Inducted" while the
// other three use "Year inducted", so headers are matched case-insensitively
// (findGrammyColumns lowercases them before matching).
// ---------------------------------------------------------------------------
const GRAMMY_HOF_PAGES = [
  ["List of Grammy Hall of Fame Award recipients (A–D)", "grammy-hof-a-d"],
  ["List of Grammy Hall of Fame Award recipients (E–I)", "grammy-hof-e-i"],
  ["List of Grammy Hall of Fame Award recipients (J–P)", "grammy-hof-j-p"],
  ["List of Grammy Hall of Fame Award recipients (Q–Z)", "grammy-hof-q-z"],
];

// The Genre column is extremely granular — 74 distinct labels across the
// singles alone ("psychedelic soul", "blue-eyed soul", "swamp pop", "chicago
// soul", "british beat", "car song", ...) — so families are matched by
// SUBSTRING, never by exact string equality.
//
// ORDER MATTERS, and is load-bearing: "folk rock", "country rock", "pop rock",
// "funk rock" and "rap rock" must reach the rock family before the exclusion
// default rejects them on "folk"/"country"/"pop". Anything matching no family
// is dropped HERE, at acquisition, so this edition's no-pop-source rule is
// enforced by the scraper rather than relied upon downstream.
const GRAMMY_GENRE_FAMILIES = [
  [/rock|psychedel|garage|surf|metal|punk|new wave|grunge/, "rock"],
  // hiphop/electronic are declared target genres of this edition; dropping
  // them at the scraper would repeat the "zero electronic cards" defect from
  // the first build. Both are vanishingly rare in a back-catalogue source, but
  // silently excluding a target genre is the wrong default either way.
  [/hip[\s-]?hop|\brap\b/, "hiphop"],
  [/electro|synth|techno|\btrance\b/, "electronic"],
  // Soul/R&B/funk/blues map to "unknown" — eligible and, unlike a named
  // genre, exempt from selectForDecade's per-genre cap.
  [/soul|r&b|rhythm and blues|funk|motown|disco|blues/, "unknown"],
];

// Returns our coarse genre tag, or null when the label belongs to no family
// (pop, country, jazz, gospel, folk, classical, soundtrack, musical theatre,
// easy listening, spoken, comedy, ...) and the row must be dropped.
function mapGrammyGenre(label) {
  const l = String(label || "").toLowerCase();
  if (!l) return null;
  for (const [re, tag] of GRAMMY_GENRE_FAMILIES) {
    if (re.test(l)) return tag;
  }
  return null;
}

function findGrammyColumns($, headerRow) {
  const headers = $(headerRow)
    .find("th,td")
    .map((_, el) => $(el).text().trim().toLowerCase())
    .get();
  const find = (re) => headers.findIndex((h) => re.test(h));
  return {
    title: find(/^title$/),
    artist: find(/^artist/),
    year: find(/year of release/),
    genre: find(/^genre/),
    format: find(/^format/),
    inducted: find(/year inducted/),
  };
}

// Only "Single" counts. 437 of the 1,174 rows are Albums (plus a handful of
// "Track" / "Double album" / "Track from <album>" values) — an album is not a card.
const GRAMMY_SINGLE_FORMAT = "single";
// Matches 03_select_alt.mjs's MIN_YEAR. Older rows are real (the oldest entries
// reach the 1860s) but no decade bucket exists for them, and letting them
// through would let dedupeRows pull a merged candidate's year below the
// selector's floor and silently drop that candidate.
const GRAMMY_MIN_YEAR = 1950;

async function fetchGrammyHallOfFame() {
  const rows = [];
  const perArticle = {};
  let droppedGenre = 0;
  let droppedFormat = 0;
  for (const [pageTitle, slug] of GRAMMY_HOF_PAGES) {
    const html = await fetchWikiPageHtml(pageTitle, slug);
    if (!html) {
      perArticle[slug] = 0;
      console.warn(`[01_charts_alt] grammy_hall_of_fame: "${pageTitle}" unavailable — 0 rows.`);
      continue;
    }
    const $ = cheerio.load(html);
    $("sup.reference").remove();
    const trs = $("table.wikitable").first().find("tr");
    const cols = findGrammyColumns($, trs[0]);
    if (cols.title < 0 || cols.artist < 0 || cols.year < 0 || cols.genre < 0 || cols.format < 0) {
      perArticle[slug] = 0;
      console.warn(
        `[01_charts_alt] grammy_hall_of_fame: "${pageTitle}" header lookup failed ` +
          `(${JSON.stringify(cols)}) — page layout may have changed, 0 rows.`,
      );
      continue;
    }
    const needed = Math.max(cols.title, cols.artist, cols.year, cols.genre, cols.format);
    let kept = 0;
    trs.slice(1).each((_, tr) => {
      const tds = $(tr).find("td");
      if (tds.length <= needed) return; // header/section row
      const cell = (i) => (i >= 0 && i < tds.length ? cleanText($(tds[i]).text()) : "");
      if (cell(cols.format).toLowerCase() !== GRAMMY_SINGLE_FORMAT) {
        droppedFormat++;
        return;
      }
      const genre = mapGrammyGenre(cell(cols.genre));
      if (!genre) {
        droppedGenre++;
        return;
      }
      const year = yearFromText(cell(cols.year));
      if (!year || year < GRAMMY_MIN_YEAR) return;
      const artist = cell(cols.artist);
      const title = stripTitleQuotes(cell(cols.title));
      if (!artist || !title) return;
      // sourceRank must be a real number: dedupeRows maps a missing rank to
      // 9999, which sorts a whole source behind every ranked row in every
      // decade bucket (the defect that produced zero electronic cards on the
      // first build). Induction year ascending is the natural ranking here —
      // the earliest inductions are the most canonical recordings. It sits on
      // a different scale from the other sources' 1..500 ranks, so Grammy rows
      // sort behind them inside a shared bucket; that is intended, this source
      // exists to fill the decades the others cannot reach at all.
      const inducted = cols.inducted >= 0 ? yearFromText(cell(cols.inducted)) : null;
      rows.push({
        artist,
        title,
        year,
        region: "INTL",
        genre,
        sourceRank: inducted ?? 9998,
        sources: ["grammy_hall_of_fame"],
      });
      kept++;
    });
    perArticle[slug] = kept;
    if (kept === 0) {
      console.warn(`[01_charts_alt] grammy_hall_of_fame: "${pageTitle}" parsed to 0 rows — layout may have changed.`);
    }
  }
  // Per-article counts, not just a total: a silent zero from one letter range
  // costs ~25% of this source's supply and is invisible in the total.
  console.log("[01_charts_alt] grammy_hall_of_fame rows per article:", perArticle);
  console.log(
    `[01_charts_alt] grammy_hall_of_fame: dropped ${droppedFormat} non-Single row(s) and ` +
      `${droppedGenre} row(s) whose genre is outside this edition's families.`,
  );
  const emptyArticles = Object.entries(perArticle)
    .filter(([, n]) => n === 0)
    .map(([k]) => k);
  if (emptyArticles.length) {
    console.warn(
      `[01_charts_alt] grammy_hall_of_fame: ${emptyArticles.length} article(s) yielded 0 rows: ${emptyArticles.join(", ")}`,
    );
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Rolling Stone galleries — best-effort. rollingstone.com's gallery pages
// only render ~50 items as static "fallback" HTML (the rest is client-side
// paginated with no discoverable public API); this scrapes whatever static
// HTML gives rather than failing outright. Not fatal on a shape mismatch.
// ---------------------------------------------------------------------------
async function fetchRollingStoneGallery(url, cacheSlug, genreTag, sourceName, expectedApprox) {
  const cachePath = path.join(RAW, "rollingstone", `${cacheSlug}.html`);
  const r = await fetchCached(url, cachePath, { timeoutMs: 20000, retries: 1 });
  if (!r.ok) {
    console.warn(`[01_charts_alt] ${sourceName}: fetch failed (${r.error?.message || r.status}) — 0 rows.`);
    return [];
  }
  const $ = cheerio.load(r.text);
  const rows = [];
  $(".pmc-fallback-list-item").each((i, el) => {
    const text = cleanText($(el).clone().find("img,figure,span").remove().end().text());
    // Observed pattern: "Artist Name, 'Song Title'" (curly single/double or straight quotes).
    const m = text.match(new RegExp(`^(.+?),\\s*[${QUOTE_CHARS}](.+?)[${QUOTE_CHARS}]`));
    if (!m) return;
    rows.push({
      artist: cleanText(m[1]),
      title: cleanText(m[2]),
      year: null, // RS galleries don't list a year; resolved later via MusicBrainz.
      region: "INTL",
      genre: genreTag,
      sourceRank: null,
      sources: [sourceName],
    });
  });
  if (Math.abs(rows.length - expectedApprox) > expectedApprox * 0.6) {
    console.warn(
      `[01_charts_alt] ${sourceName}: scraped ${rows.length} entries (partial — rollingstone.com only exposes ` +
        `part of the gallery as static HTML) — using what's available, not fatal.`,
    );
  }
  return rows;
}

// ---------------------------------------------------------------------------
// VH1's 100 Greatest Hard Rock Songs — via a Fandom mirror (list.fandom.com),
// full list. table.wikitable, rows [rank, artist, "title"].
// ---------------------------------------------------------------------------
async function fetchVh1HardRock() {
  const url = "https://list.fandom.com/wiki/VH1_Greatest_Hard_Rock_Songs";
  const cachePath = path.join(RAW, "vh1", "hard-rock-songs.html");
  const r = await fetchCached(url, cachePath, { timeoutMs: 20000, retries: 1 });
  if (!r.ok) {
    console.warn(`[01_charts_alt] vh1_hard_rock: fetch failed (${r.error?.message || r.status}) — 0 rows.`);
    return [];
  }
  const $ = cheerio.load(r.text);
  const rows = [];
  $("table.wikitable")
    .first()
    .find("tr")
    .each((_, tr) => {
      const tds = $(tr).find("td");
      if (tds.length < 3) return;
      const rank = parseInt($(tds[0]).text().trim(), 10);
      const artist = cleanText($(tds[1]).text());
      const title = stripTitleQuotes($(tds[2]).text());
      if (!artist || !title || !Number.isFinite(rank)) return;
      rows.push({
        artist,
        title,
        year: null,
        region: "INTL",
        genre: "rock",
        sourceRank: rank,
        sources: ["vh1_hard_rock"],
      });
    });
  if (rows.length < 50) {
    console.warn(`[01_charts_alt] vh1_hard_rock: only ${rows.length} rows parsed (expected ~100) — page layout may have changed.`);
  }
  return rows;
}

// ---------------------------------------------------------------------------
async function main() {
  const results = {};

  console.log("[01_charts_alt] fetching triplej_hottest100...");
  results.triplej_hottest100 = await fetchTripleJ();
  console.log(`[01_charts_alt] triplej_hottest100: ${results.triplej_hottest100.length} rows.`);

  console.log("[01_charts_alt] fetching triplej_hottest100_alltime...");
  results.triplej_hottest100_alltime = [
    ...(await fetchTripleJAllTime(1998)),
    ...(await fetchTripleJAllTime(2009)),
  ];
  console.log(`[01_charts_alt] triplej_hottest100_alltime: ${results.triplej_hottest100_alltime.length} rows.`);

  console.log("[01_charts_alt] fetching billboard genre number-one lists (Wikipedia)...");
  results.billboard_genre_no1 = await fetchBillboardGenreNumberOnes();
  console.log(`[01_charts_alt] billboard_genre_no1: ${results.billboard_genre_no1.length} rows.`);

  console.log("[01_charts_alt] fetching grammy_hall_of_fame...");
  results.grammy_hall_of_fame = await fetchGrammyHallOfFame();
  console.log(`[01_charts_alt] grammy_hall_of_fame: ${results.grammy_hall_of_fame.length} rows.`);

  console.log("[01_charts_alt] fetching rolling_stone_500 (best-effort)...");
  results.rolling_stone_500 = await fetchRollingStoneGallery(
    "https://www.rollingstone.com/music/music-lists/best-songs-of-all-time-1224767/",
    "rs500",
    "unknown",
    "rolling_stone_500",
    500,
  );
  console.log(`[01_charts_alt] rolling_stone_500: ${results.rolling_stone_500.length} rows.`);

  console.log("[01_charts_alt] fetching rolling_stone_hiphop100 (best-effort)...");
  results.rolling_stone_hiphop100 = await fetchRollingStoneGallery(
    "https://www.rollingstone.com/music/music-lists/100-greatest-hip-hop-songs-of-all-time-105784/",
    "rs-hiphop100",
    "hiphop",
    "rolling_stone_hiphop100",
    100,
  );
  console.log(`[01_charts_alt] rolling_stone_hiphop100: ${results.rolling_stone_hiphop100.length} rows.`);

  console.log("[01_charts_alt] fetching vh1_hard_rock...");
  results.vh1_hard_rock = await fetchVh1HardRock();
  console.log(`[01_charts_alt] vh1_hard_rock: ${results.vh1_hard_rock.length} rows.`);

  for (const [name, rows] of Object.entries(results)) {
    const outPath = path.join(CHARTS_ALT, `${name}.json`);
    // Never let a failed/blocked run replace a previously good scrape with []
    // — that would silently shrink the candidate pool on the next select.
    if (rows.length === 0 && fs.existsSync(outPath)) {
      console.warn(`[01_charts_alt] ${name}: 0 rows this run — keeping the existing ${outPath} instead of emptying it.`);
      continue;
    }
    writeJSON(outPath, rows);
  }

  // Per-sub-source yield, so a source that silently stops parsing (page layout
  // change, block) is visible instead of just shrinking the candidate pool.
  const bySubSource = {};
  for (const rows of Object.values(results)) {
    for (const row of rows) {
      for (const s of row.sources || []) bySubSource[s] = (bySubSource[s] || 0) + 1;
    }
  }
  console.log("[01_charts_alt] rows per sub-source:", bySubSource);
  const empty = Object.entries(results)
    .filter(([, rows]) => rows.length === 0)
    .map(([name]) => name);
  if (empty.length) {
    console.warn(`[01_charts_alt] WARNING — ${empty.length} source(s) produced 0 rows: ${empty.join(", ")}`);
  }

  const total = Object.values(results).reduce((n, rows) => n + rows.length, 0);
  console.log(`[01_charts_alt] done — ${total} total rows across ${Object.keys(results).length} sources.`);
}

main().catch((e) => {
  console.error("[01_charts_alt] fatal:", e.message);
  process.exit(1);
});
