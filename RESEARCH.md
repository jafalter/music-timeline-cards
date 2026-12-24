# RESEARCH — DIY Hitster Extension

> **Status:** Research / brainstorming. This document collects requirements, open
> questions, and candidate approaches. It is refined iteratively until we lock a
> final `PLAN.md`.
>
> **⚠️ Spoiler rule (hard constraint):** No concrete song selections, artist/title
> lists, or "answer" data may ever appear in this file, in `PLAN.md`, in commit
> messages, or in the assistant's visible reasoning/logs. The song set must stay
> unknown to the user so the game stays fun. Selection artifacts (song lists,
> chosen tracks) live only in generated data files that are *not* opened/echoed.

---

## 1. Goal

Build a personal extension to the **Hitster** music card game:

- A **printable PDF**, laid out for **double-sided printing**, that produces cards
  you cut out.
- **Front side:** a **QR code** that, when scanned with a phone, plays a **snippet
  of the song**.
- **Back side:** the **release year**, **artist**, and **song title**.
- Target quantity: **~500 cards**.

## 2. Song selection requirements

- **Exclude** songs already present in **Hitster Classic** and **Hitster Rock**
  editions (user already owns these).
- **Era:** 1950 → present day.
- **Genres:** popular music — **Pop, Rock, Electronic, Hip Hop**.
- **Regional mix:** German-language songs from **Austria** and **Germany**, plus
  **international** music. (User is based in Austria.)
- **Real data source required:** popularity/selection must come from an actual
  queryable source of popular songs per decade — *not* the assistant's training
  data / memory.
- **Distribution:** across decades (and likely across genre/region) should not be
  strictly even, but must avoid large deviations. Roughly balanced, with the
  **1950–1960 era slightly under-weighted** relative to later decades.
- **Friends' bands:** include **exactly 1 song** from each band in a pool of the
  user's friends' favorite bands. The band pool will be provided later.

## 3. Playback / QR architecture — KEY OPEN PROBLEM

The central technical challenge is: **scan QR → hear snippet → without revealing the
answer.**

**User decisions so far:**
- Prefers **direct streaming links** (YouTube / Spotify / iTunes) in the QR.
- Wants to **avoid hosting / running a server** if at all possible.
- The game is played **in person** ("offline" = around a table); phones have
  internet at play time, so **always-online at game time is acceptable**.

**Unresolved tension:** a *direct* streaming link **shows the title + artist on
screen** the moment it opens → the scanner is spoiled. This conflicts with the hard
spoiler rule. So "direct link" and "spoiler-free" cannot both be fully satisfied.

Candidate approaches (re-scoped to the no-server preference):

| Approach | How it works | Server? | Spoiler-safe? |
|---|---|---|---|
| **E. Direct streaming link** | QR → track opens in YouTube/Spotify app. | None | **No** — title shown on screen. |
| **A′. Single static "audio-only" page** | QR → one free static file (GitHub Pages) with `?v=<id>`; plays audio on a **blank screen**, no title/art. | One static file, no maintenance | **Yes** |
| **F. Neutral-DJ workaround** | Use direct links (E) but one non-guessing player ("the DJ") holds the phone and looks away. | None | Partial / social convention |

**DECISION:** approach **E — direct streaming links, spoiler accepted.** No hosting,
no static file. QR encodes a direct link to the track. The user accepts that the
scanner sees the title on screen and will rely on not-looking / not-guessing that
round. (The assistant's own spoiler rule — no song lists in logs/docs — still
applies regardless.)

Consequences:
- **Platform:** leaning **YouTube** direct video links (free, no login, widest
  catalog incl. older & German-language tracks). Spotify links need the app/account
  and premium for on-demand. → confirm YouTube vs Spotify with user.
- **Video-ID resolution** per song is now a required build step: map each chosen
  (artist, title) → a specific YouTube video. Options: YouTube Data API (daily
  quota) or search-result resolution, preferring official / "Topic" (auto-generated
  artist) uploads to avoid covers/live/wrong versions.
- **Snippet start:** direct link plays the full song; can optionally add a start
  time (e.g. YouTube `&t=`) to jump toward the chorus. Minor; decide later.

## 4. Data sources (candidates for "real popular songs per decade")

- **Charts APIs / datasets:**
  - Billboard Hot 100 year-end (US) — via datasets/scrapers.
  - Official Charts (UK).
  - **Offizielle Deutsche Charts** (Germany) & **Ö3 / Austria Top 40** (Austria) —
    for the German-language regional requirement.
- **Music metadata / popularity:**
  - **Spotify Web API** — track popularity score, search, (waning) previews.
  - **MusicBrainz** — canonical metadata, release years, no popularity.
  - **Last.fm API** — play counts / top tracks by tag & period.
  - **iTunes Search API** — metadata + 30s previews, free, no auth.
- **Preview audio (for QR playback):** iTunes Search API, Deezer API, Spotify
  `preview_url`.

We likely need **two** source types: (1) a **popularity/selection** source to pick
*which* songs, and (2) a **preview-audio** source for playback. They may differ.

Open: which combination gives best coverage for 1950s–1970s (charts data thinner,
preview coverage patchier) *and* for Austrian/German repertoire.

## 5. Exclusion data (Hitster Classic + Rock)

We need the **actual card lists** of Hitster Classic and Hitster Rock to exclude
their songs.

- Do these lists exist publicly (community spreadsheets, BGG, fan wikis)?
- Or does the user have them (the physical cards / an export)?
- Matching must be **fuzzy** (artist+title normalization) to catch spelling/feat.
  variations. Possibly also exclude by (artist, year) near-duplicates.

## 6. PDF / print layout

- **Paper:** A4 (EU default) assumed. Cards per sheet? (e.g., 3×3 = 9, or 4×2.)
- **Card size:** Hitster cards are ~**65 × 65 mm** square. Match, or custom?
- **Double-sided alignment:** back must mirror front so year/artist lands on the
  correct card after duplex printing. Needs mirrored column order + registration
  marks / cut guides / bleed.
- **QR:** error-correction level, quiet zone, size for reliable phone scanning.
- **Toolchain:** generate via HTML+CSS → print, or a library (e.g., Python
  `reportlab` / `weasyprint`, or JS). TBD.

## 7. Proposed high-level pipeline (draft)

1. **Acquire** decade/region/genre popularity lists from real source(s).
2. **Acquire** exclusion lists (Hitster Classic + Rock); normalize.
3. **Filter** out excluded songs; filter to target genres/eras/regions.
4. **Sample** ~500 with target distribution (decade × genre × region quotas,
   roughly balanced, not strictly even).
5. **Inject** 1 song per friend-band from the provided pool.
6. **Resolve** each pick to (a) verified year/artist/title and (b) a preview-audio
   source URL / hosted page.
7. **Generate** QR codes pointing at the spoiler-safe player.
8. **Render** the duplex-aligned printable PDF.
9. (Ongoing) keep the selected-song data out of logs/committed plaintext the user
   would see.

## 8. Open questions for the user

See the questions posed alongside this document. Summary of the big ones:

**Resolved:**
- Playback: **direct streaming links, spoiler accepted, no hosting** (§3, approach
  E). In-person play, online at game time OK.
- Preview/audio source: **YouTube** primary (assistant's pick for best coverage).
- Exclusion lists: **source from the community** (fan/BGG spreadsheets).
- Distribution: **roughly balanced with soft quotas** across decades / genres /
  region — even-ish, natural variation allowed, no big deviations. **Exception:**
  the **1950–1960** era gets a **slightly smaller** share than later decades
  (reflects thinner data/recognizability; still represented, just under-weighted).
- Print: **A4, ~65×65 mm square cards** (matches real Hitster), duplex-aligned with
  cut guides.
- Popularity bar: **"well-known is enough"** — charted OR widely-recognized
  classics / genre staples even if they didn't chart high.

- QR platform: **YouTube** direct video links.
- Friends' band pool: **13 artists** provided (1 song each → 13 of the ~500
  reserved). List in §12.
- Snippet start: **jump toward the chorus** (link opens near the recognizable part).

**Chorus-start — needs a feasible method (research item):** there is no free,
per-song "chorus timestamp" dataset with good coverage. Candidate approaches:
- **Heuristic offset:** open at a fixed fraction of the track (e.g. ~40–50% in) or a
  fixed offset (e.g. 45–60s). Cheap, no per-song work, roughly lands in-song.
- **Data-assisted:** use a "most-replayed"/highlights signal where available, else
  fall back to the heuristic.
- **Manual** per song: highest quality, not viable at 500 scale.
**DECISION:** use the **heuristic offset** (open the link at a fixed fraction /
offset into the track). No per-song chorus work. Exact rule validated during
planning.

**All user decisions captured.** Remaining items are assistant research tasks
(no user input needed) — see §9.

## 9. Assistant research tasks before PLAN.md

These require actual investigation (web / API feasibility), not user decisions:

1. **Exclusion lists** — locate reliable community lists of Hitster **Classic** and
   **Rock** card contents (BGG, fan wikis/spreadsheets); assess coverage & format.
2. **Popularity source(s)** — confirm best real per-decade sources covering
   1950→today across US/UK **and** AT/DE (Ö3/Austria Top 40, Offizielle Deutsche
   Charts), plus genre coverage for Electronic/Hip-Hop.
3. **YouTube resolution** — feasibility of mapping (artist, title) → correct video
   at ~500 scale without excessive API quota; preferring official/"Topic" uploads.
4. **Chorus-start heuristic** — validate a simple offset rule; check if a
   most-replayed signal is practically obtainable.
5. **Toolchain** — pick PDF generator (HTML/CSS print vs. Python reportlab/
   weasyprint) and QR library; confirm duplex mirroring approach for A4 / 65mm.

## 10. Research findings (2026-07-06)

### 10.1 Prior art / reusable toolchain
- **`fjlein/hitster`** — Python + **Typst**, pulls a Spotify playlist, generates QR
  codes, outputs a **duplex-printable PDF**. Spotify-only (QR → Spotify). Good
  layout reference; not YouTube.
- **`ruuda/hitsgame`** — Python, `qrcode` lib, **A4 duplex with crop marks/grid**,
  but self-hosted FLAC files. Good print-layout reference.
- **`Tehes/chart-streak`** — a Hitster-like timeline game built on **German charts**:
  ships `scrape-charts.js` (Top 100/year from **offiziellecharts.de**),
  `enrich-charts.js` (metadata via **Deezer**), `merge-charts.js`. Directly useful
  as a chart-scraping + enrichment reference and possibly a ready dataset.

  → **Approach:** likely build our own thin pipeline (we need YouTube links + custom
  distribution logic + exclusion), borrowing layout ideas from these. No single
  existing project matches (YouTube + multi-source popularity + exclusion).

### 10.2 Popularity / chart data sources (confirmed real, queryable)
- **US — Billboard Hot 100:** ready datasets `utdata/rwd-billboard-data`,
  `mhollingshead/billboard-hot-100` (JSON, all charts). **Starts 1958** (Hot 100
  inception) → pre-1958 needs older Billboard "Best Sellers"; **early-1950s coverage
  is thinner** everywhere.
- **UK — Official Charts:** `JackDanHollister/UkTop100Scrape` back to **1952**.
- **Germany — Offizielle Deutsche Charts:** scrapeable via `Tehes/chart-streak`
  tooling; also `chart-history.net/german-complete`.
- **Austria — Ö3 Austria Top 40:** no official API; **austriancharts.at** has
  year-end charts by decade (scrapeable). oe3.orf.at for recent.
- **Deezer** used by chart-streak for enrichment (year/metadata) — free, no auth.

  → Covers US/UK/DE/AT and 1952→today well; **1950–1957 and niche
  Electronic/Hip-Hop** are the thin spots (mitigated by "well-known is enough").

### 10.3 YouTube link resolution (for the QR)
- **`ytmusicapi`** `search()` → returns `videoId` for an (artist, title) query, **no
  API key** needed. Prefer official / auto-generated **"Topic"** channel uploads to
  avoid covers/live/wrong versions.
- `yt-dlp` `ytsearch` as fallback / verification (`--get-title`).
  → Feasible at ~500 scale without Google API quota. Needs a quality-check step
  (right artist, studio version, not a 10-hour loop / cover).

### 10.4 Exclusion lists (Hitster Classic + Rock)
- **Official Spotify playlists exist** per edition (e.g. base "HITSTER" and a Rock
  playlist) → cleanest machine-readable exclusion source via Spotify API.
- **hitster.store** and community pages also list edition contents.
- ⚠️ **Regional caveat:** Hitster's base ("Classic") deck **differs by country/market**.
  The Austrian/German-market deck ≠ the UK/US deck. We must exclude the **editions
  the user actually owns** → need to confirm which market/language version.

### 10.5 Exclusion scope — RESOLVED
- User owns the **German (DE/AT) market** editions.
- Exclude **only** the **German "Hitster" base ("Classic")** deck and **"Hitster
  Rock"** (DE/AT). No other expansions owned.
  → Source the DE/AT edition song lists (official Spotify playlists for the German
  market and/or hitster.store DE), normalize (artist+title, feat./umlaut-aware),
  fuzzy-match to exclude.

---

## 11. Status: research complete

All user decisions captured; data sources, toolchain, exclusion scope, and playback
approach validated. **Ready to draft `PLAN.md`** — a concrete build plan covering:
pipeline stages, chosen libraries, distribution/quota model, exclusion matching,
YouTube resolution + quality checks, the heuristic chorus offset, and the A4 /
65 mm duplex PDF layout. (Selected songs will live only in generated data files,
never echoed into docs, logs, or commits.)

## 12. Friends' band pool (13 artists — 1 song each, reserved)

Band **names** are inputs, not spoilers, so they're recorded here; the specific
song + year chosen per band is a spoiler and will **not** appear in any doc/log.

1. Bloodhound Gang
2. Einstürzende Neubauten
3. Agnes Obel  *(provided as "Agnes Obe" — corrected to Agnes Obel, confirmed)*
4. Queens of the Stone Age
5. Jonathan Coulton  *(provided as "Jonathan Caulton" — corrected to Jonathan Coulton, confirmed)*
6. Charles Mingus
7. Cypress Hill
8. Pink Floyd
9. Robbie Williams
10. Linkin Park
11. Nina Chuba
12. A Klana Indiana
13. Herbert Grönemeyer

**Notes:**
- These are **forced picks**, exempt from the genre/era/popularity rules — e.g.
  **Charles Mingus** is jazz (outside Pop/Rock/Electronic/Hip-Hop) and
  **A Klana Indiana** is Austrian mundart; both included regardless.
- **Nina Chuba** (DE) and **A Klana Indiana** (AT) also reinforce the
  German-language quota.
- Still apply the **exclusion** check: if a forced artist already appears in the
  owned Hitster Classic/Rock decks, pick a *different* song by that artist not in
  those decks.
- These 13 count toward the ~500 total.

## 13. Edition 2 — Rock/Hip-Hop/Electronic expansion (2026-09)

Second, standalone edition (~300 cards, 1960–2026, skewed Rock/Hip-Hop/Electronic).
Full design in `PLAN-edition-02.md`; findings from actually building it below.

### 13.1 Motivation

1. **Wrong printed years from remasters** — Edition 1's friend-band picks resolved
   `year` from Deezer album lookups, which frequently land on a
   remastered/anniversary reissue rather than the original release. Fixed
   structurally for Edition 2 via MusicBrainz (§13.3).
2. **Pop-dominated deck** — Edition 1's sources are singles/airplay charts, which
   structurally under-represent album-era rock acts. Needs different *sources*,
   not just different quotas.

### 13.2 Billboard.com is no longer scrapable — Wikipedia substitute

The original plan called for scraping billboard.com's genre year-end charts
directly (Mainstream Rock, Alternative Airplay, Hot Rap Songs, Dance/Electronic
Songs). Confirmed during implementation: billboard.com (and rollingstone.com,
same publisher family) now sits behind a **Tollbit** paywall/licensing gateway for
automated requests — a plain fetch returns **HTTP 402 Payment Required**, even
with a browser `User-Agent`.

**Resolution:** Wikipedia hosts equivalent "number-one songs" list articles for
all four genres (e.g. *List of Billboard Mainstream Rock number-one songs of the
2010s*, *List of Billboard Alternative Airplay number ones of the 2020s*, *List of
Billboard Hot Rap Songs number ones of the 2010s* / *Billboard Year-End Hot Rap
Songs of \<year>* for 2009+, *List of artists who reached number one on the Hot
Dance/Electronic Songs*), scraped the same way as Triple J (MediaWiki
`action=parse` API + cheerio). Trade-off: these list only #1 hits, a narrower
candidate pool per decade than a full year-end top-40/100 would have given.
User-approved swap (asked explicitly given it changed a "confirmed direction").

`rollingstone.com`'s own gallery pages (RS500, RS 100 Greatest Hip-Hop Songs) are
reachable with a plain browser-UA `fetch` (unlike billboard.com — HTTP 200, not
402) but only render ~50 of the full list as static "fallback" HTML; the rest is
client-side paginated with no discoverable public API (checked the page's
`wp-json` REST endpoints — the list-item relationship isn't exposed there either).
Scraped as **best-effort partial** (whatever the static HTML gives), same
graceful-degradation posture as UK Official Charts in Edition 1.

`list.fandom.com` (VH1's 100 Greatest Hard Rock Songs mirror) intermittently
returned **HTTP 403** to Node's `fetch()` while a plain `curl` with the same
headers got 200 — looked like a Cloudflare bot-fingerprint block at first, but
cleared up on a later retry with no code change, so it's flaky rather than a hard
block. Handled the same way as the existing UK Official Charts source: non-fatal,
retried on re-run, cache-backed so a re-run only pays for what's still missing.

### 13.3 MusicBrainz year resolution — recording search doesn't work, release-group search does

Verified against known remaster-prone tracks before wiring into the selector.
MusicBrainz's **recording** search (`/ws/2/recording?query=artist:...
AND recording:...`) returns hundreds of matches for a well-known song — mostly
unrelated live bootlegs, covers, and remixes — each carrying its own
`first-release-date`, most of them wrong for "when was this song originally
released." Not usable directly.

The **release-group** search (`/ws/2/release-group?query=artist:...
AND releasegroup:...`) is reliable: filter to `primary-type` in
{Single, Album, EP} with no {Compilation, Live, Remix, DJ-mix, Soundtrack, Demo}
`secondary-types`, take the **earliest** `first-release-date` among artist-matched
results. Confirmed correct against two known remaster traps — a query for a
Queen song correctly returned its true 1975 release year (not a 2002-dated
compilation match), and a query for a Nirvana song correctly returned 1991 (not a
2003 reissue-single match).

### 13.4 1960s/1970s candidate supply is genuinely thin

None of the per-year/per-decade Wikipedia chart sources reach earlier than ~1981
(Billboard genre charts) or 1993 (Triple J's annual format). Pre-1980s coverage
depends entirely on the "greatest songs of all time"-style lists (RS500, VH1 Hard
Rock, RS Hip-Hop) — which, once resolved via MusicBrainz, turned out to skew
younger than expected (most entries in even an "all-time" list resolve to the
1990s–2010s). Added **Triple J's "Hottest 100 of All Time"** one-off polls (1998
and 2009 — distinct from the annual countdown) as a further source specifically
for this gap: fan-voted all-time favourites among a rock/alternative-leaning
audience, and its Wikipedia table carries a real `Year` column directly (no
MusicBrainz resolution needed for these). Still not deep: `quotas-alt.json`'s
1960s/1970s decade targets were reduced from the original plan's 20/45 to a
supply-realistic 15/35 after the first real `charts:alt`/`select:alt` run, per
the plan's own "revisit once real candidate-pool sizes are known" note — the
surplus was redirected to 1980s (which has ample supply) rather than left to
`quota.mjs`'s cross-decade borrow silently over-fill it.

### 13.5 Bugs found reviewing the first Edition 2 build (all fixed)

The first build "succeeded" — 301 cards, plausible decade spread, a compiled
PDF — while being unprintable. Every one of these was invisible in the
count/distribution summaries the pipeline logs, which is the lesson: **the
summaries measured the wrong things.** Each fix below now has an assertion or
a per-source count behind it.

1. **Every QR code pointed at the wrong edition.** `05_render.mjs` derived the
   QR output dir from the edition-namespaced `DATA` but still wrote a
   hardcoded `data/qr/<id>.png` path into the Typst source. Because Edition 1's
   `data/qr/` holds identically-named `<id>.png` files, typst resolved all 301
   and compiled silently — a fully printable deck in which every card linked
   to Edition 1's song of the same id. Now derived via `path.relative()` from
   `QR_DIR`, plus `assertQrFilesPresent()` refuses to render if any referenced
   PNG is missing from *this* edition's dir.
   Related: card ids are reassigned on every full rebuild, and
   `generateQrCodes()` skips ids that already exist — so `<DATA>/qr/` must be
   deleted whenever the selection is rebuilt, or stale PNGs get reused.
2. **Two of the four genre sources parsed to zero rows, silently.** The
   "number ones" parser assumed the Mainstream Rock column layout
   (`[Issue date, Song, Artist]` + a `colspan` year-header row). The
   Alternative/Modern Rock and Rap decade pages use
   `[Song, Artist, "Reached number one", Weeks]` with no year headers, so every
   row was rejected and `[]` returned without a warning. Columns are now
   located by header text; recovered 920 rows (547 Alternative + 373 pre-2009
   Rap) with the Mainstream Rock count unchanged. Header-driven lookup also
   skips per-page stats tables that were previously parsed into garbage rows.
3. **Duplicate cards** — 12 of 301 (289 distinct songs), from two independent
   causes: seed-artist picks drew from the same pool as quota sampling and
   preferred the best-ranked entry (i.e. the one already taken), and
   `borrowFill` deduped only within one call while callers pass the same
   pooled leftovers array once per short decade, letting two decades borrow the
   same candidate. Both fixed; `assertDistinct()` now hard-fails the stage.
   (Edition 1 is unaffected — verified 502/502 distinct; its pools were deep
   enough that the borrow path rarely fired.)
4. **Zero electronic cards** in an edition that names electronic as a target
   genre. `quota.mjs` implements a genre *cap*, never a floor, and every
   "number ones" row was emitted with `sourceRank: null` → sorted last (9999)
   behind every ranked row. Since the Dance/Electronic chart was the only
   electronic source, it never won a slot. Those rows now carry
   `sourceRank: 1` — they did reach #1 — which is both more honest and enough
   to fix the imbalance (electronic 0 → 22, and the stray `pop` card is gone).
5. **MusicBrainz matching was too loose.** `titleMatches` accepted containment
   in both directions and the resolver then took the *earliest* year across all
   accepted release-groups — biasing systematically toward too-early years, the
   very bug this module exists to prevent. Of 143 resolved lookups, 74 had
   multiple candidates, 45 spanned ≥10 years (worst: 54), and one resolved to
   the 1930s. Now requires exact normalized title equality plus a 1950 floor.
   This trades coverage for correctness (105/160 resolved, down from 131/170) —
   the right trade when the year is printed on the card.
6. **Wikipedia misses were never cached.** MediaWiki answers a nonexistent page
   with HTTP 200 + `{"error":{"code":"missingtitle"}}`, which the JSON-error
   retry path treated as transient: cache evicted, 3 live requests plus ~4.5s
   of backoff, on *every* run, for every speculative title. This was a real
   contributor to the "rate limiting" that made early runs need 4-5 passes to
   backfill. `fetchJSONCached` now takes `isPermanentJsonError` so permanent
   errors stay cached, and evicts the cache on a `JSON.parse` failure too.

### 13.6 Era rebalance — the Grammy Hall of Fame as a back-catalogue source (2026-09)

The first Edition 2 build landed 9 cards in the 1960s and 24 in the 1970s against
targets of 15/35, with a compensating bulge of 77 in the 1980s. Tracing it found
no tuning bug: **every source in the blend is structurally post-1980.** The
Billboard genre "number ones" lists start when each chart launched (~1981) and
Triple J's per-year countdown starts 1993, so only the year-less "greatest songs"
galleries reach earlier at all — and those depend entirely on MusicBrainz for a
year, which resolves ~62% of them after the strict-title fix (§13.5.5). The 1980s
bulge was `borrowFill` output: with the pre-1980 buckets unable to fill, other
decades' shortfalls were plugged from leftover 1980s candidates, which still land
in the 1980s bucket of the finished deck's histogram.

Two things came out of fixing it that are worth keeping.

**Wikipedia's Grammy Hall of Fame lists are the right shape for this gap.**
Four alphabetical articles (A–D / E–I / J–P / Q–Z), one `table.wikitable` each,
identical columns `Title | Artist | Record label | Year of release | Genre |
Format | Year inducted` — note A–D capitalises "Year Inducted", so match headers
case-insensitively. 1,174 data rows, 737 of them `Format = Single` (an album is
not a card). Three properties none of the other sources have: **`Year of release`
is native**, so no MusicBrainz guessing where the pre-1980 supply was evaporating;
**`Genre` is a real column**, so staying off pop is a filter on metadata rather
than an inference; and induction requires a recording to be 25+ years old, making
it the exact inverse of every chart source. Genre labels are extremely granular
(74 distinct across the singles alone), so families must be matched by
**substring**, and ordering is load-bearing — "folk rock", "country rock", "pop
rock", "funk rock" and "rap rock" have to reach the rock family before the
exclusion default rejects them on "folk"/"country"/"pop". `sourceRank` is the
induction year ascending: a real number, because `dedupeRows` maps a missing rank
to 9999 and sorts the whole source behind every ranked row (§13.5.4).

**`borrowFill` was never an "adjacent-decade" borrow, despite PLAN.md §5 and its
own comment.** `runQuotaSampling` flat-maps every decade into one pool and hands
that same array to every short decade, so a shortfall is filled from wherever the
best-ranked leftovers happen to live. Comment corrected rather than behaviour
changed (with real pre-1980 supply the borrow demand mostly disappears), plus a
per-source-decade cap and per-decade borrow logging — uncapped and unlogged, one
oversupplied decade can contribute an arbitrary share of the deck without that
appearing in any summary.

**Chart year is not song year.** A late-1990s Euro-dance track held a card dated
2020 because a remix of it genuinely placed in that year's countdown — the scrape
was correct, the card was wrong. Same class as Edition 1's remaster-year bug,
entering from the chart side instead of the resolve side. The guard de-versions a
title only when the version marker sits in a *version position* (trailing
parenthetical/bracket, or after a trailing dash) — otherwise "Live Forever" and
"Cover Me" would be caught by a keyword filter pretending to be a year check —
and compares the row year against MusicBrainz's year for the base title.

One catch worth remembering: **the strict exact-title rule from §13.5.5 makes the
guard silently inert on shortened chart titles.** A countdown lists a remix under
a base title that exists nowhere in MusicBrainz verbatim, the lookup returns null,
null means "can't prove it", and the card survives. Fixed with a guard-only
`musicbrainzEarliestYearByTitlePrefix()` that accepts a whole-word title *prefix*
("blah" matches "blah subtitle"; "the wall" still does not match "another brick in
the wall", which is the containment case that caused the too-early-year bug).
Guard-only on purpose: a too-early answer there can only reject an
already-suspicious title, whereas the same looseness in a printed year ships a
wrong card.
