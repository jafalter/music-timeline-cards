# PLAN — Edition 2 (Alternative/Rock/Hip-Hop/Electronic expansion)

> **Status:** Approved build plan, not yet implemented. Written for a fresh
> session to pick up and execute. Companion to `RESEARCH.md` / `PLAN.md`
> (Edition 1) — read those first for the base pipeline this extends.
>
> **⚠️ Spoiler rule (hard constraint, unchanged from Edition 1):** No concrete
> song selections, artist/title *pairings*, or "answer" data may appear in
> commits, docs, or the assistant's visible reasoning/logs. Artist **names**
> alone are fine to write down (established precedent: `pipeline/config/friends.json`)
> — it's specific songs picked for the deck that must stay out of anything
> committed or echoed. All selected-song artifacts live only in generated,
> git-ignored `data/` files, never opened/echoed.

---

## Context

Edition 1 (`editions/edition-01.enc`, ~502 cards) is built, sealed, printed,
and in regular play. Two follow-up problems prompted this second edition:

1. **Wrong years from remasters.** Root cause found in code: general chart
   picks get `year` from the chart-appearance year (fine), but the
   **friend-band picks** (`pickFriendTrack` in `pipeline/03_select.mjs`) get
   `year` from `deezerAlbumInfo(t.album?.id).release_date` — Deezer's
   artist/track search frequently resolves to a remastered/anniversary/reissue
   album, so the printed year is the reissue date, not the original release.
   Already hand-fixed for Edition 1's cards; this plan fixes it structurally
   so it doesn't recur.
2. **Pop-dominated deck.** Edition 1's sources (Billboard Hot 100, AT/DE
   Hung Medien singles charts, UK Official) are singles/airplay charts. Many
   album-era rock/metal acts (Led Zeppelin, Hendrix, Pink Floyd, Yes, ZZ
   Top...) barely released singles, so they're structurally invisible to that
   pipeline regardless of quota tuning. This needs different **sources**, not
   just different quotas.

The user wants a second, standalone edition: **~300 cards**, era 1960–2026,
skewed Rock / Hip-Hop / Electronic (incl. dubstep), covering artists like Led
Zeppelin, Jimi Hendrix, Pink Floyd, Yes, AC/DC, ZZ Top, Guns N' Roses,
Metallica, Eminem, Limp Bizkit, Rage Against the Machine, Blink-182,
Bloodhound Gang, Bullet For My Valentine, Linkin Park, Skrillex, Pendulum, The
Prodigy, Eiffel 65, Red Hot Chili Peppers, Lenny Kravitz. It must exclude
everything already in Edition 1 and the owned physical Hitster decks (the
existing exclusion pipeline already handles this — see §5).

## Confirmed direction (already decided with the user — do not re-litigate)

- **Sources — a 3-part blend:**
  1. **Billboard genre charts** — Mainstream Rock Tracks (1981–), Alternative
     Airplay (1988–), Hot Rap Songs (1989–), Dance/Electronic Songs (2013–).
  2. **Triple J Hottest 100** — Australian youth-radio fan-voted poll,
     annually since 1989, one Wikipedia page per year. This is the closest
     thing to a real, queryable "alternative recognizability" chart and lines
     up closely with the user's example-artist list.
  3. **Curated critic/fan "greatest songs" canon lists**, for pre-1981
     coverage and genre staples regardless of chart rank (same "well-known is
     enough" bar Edition 1 already established): Rolling Stone's 500 Greatest
     Songs, VH1's 100 Greatest Hard Rock Songs, Rolling Stone's 100 Greatest
     Hip-Hop Songs.
  All three are scraped **live** from public pages (Wikipedia tables via
  cheerio, same pattern as the existing Hung Medien/AT/DE scraper) — never
  hand-typed from the assistant's memory, matching the project's own "real
  queryable source, not the assistant's training data" rule from
  `RESEARCH.md` §2.
- **Year fix:** resolve `year` via **MusicBrainz** `first-release-date`
  (free, no-auth API, purpose-built for original-vs-reissue) wherever a pick
  isn't already pinned to a real chart-appearance year. Deezer stays in use
  for genre tagging and track duration only, never for `year`.

## Design

### 1. Edition-aware data directory — `pipeline/lib/paths.mjs`

One-line change: `DATA` becomes `data/<EDITION_NAME>` when the `EDITION_NAME`
env var is set, else the current flat `data/` (unchanged default — zero risk
to Edition 1's leftover scratch files, which stay exactly where they are on
disk today: `data/charts/`, `data/exclusions.json`, `data/selection.json`,
`data/qr/`, `data/raw/`). Every existing stage script (`02_exclusions.mjs`,
`04_resolve.mjs`, `05_render.mjs`, `06_seal.mjs` — the last already reads
`EDITION_NAME` for its output filename) imports `DATA` from this one module,
so they all become edition-aware for free with no further edits needed to
them.

To build Edition 2, set `$env:EDITION_NAME = "edition-02"` in the PowerShell
session **before** running any pipeline npm script. Node's `--env-file` does
not override an already-set shell env var, so this cleanly coexists with
`.env`'s own `EDITION_NAME=edition-01` line (see `.env.example`).

Also fixes a real hazard found during planning: `05_render.mjs` currently
writes fixed `cards.typ`/`cards.pdf` at the repo root — **that file on disk
right now is Edition 1's actual printed deck.** Small required edit: name the
compiled output `cards-<EDITION_NAME>.pdf`/`.typ` when `EDITION_NAME` is set,
else keep today's plain `cards.pdf`/`cards.typ` filenames (Edition 1's
workflow stays byte-for-byte unchanged; Edition 2 gets its own files and can
never clobber Edition 1's).

### 2. New chart/list scraper — `pipeline/01_charts_alt.mjs`

Sibling to `01_charts.mjs` (same one-file-per-stage convention the project
already uses), writing to `data/edition-02/charts-alt/*.json`. Reuses
`lib/http.mjs`'s `fetchCached` (disk-cached, so re-runs are free/idempotent)
and the existing circuit-breaker-per-year loop pattern already duplicated
between the AT/DE and UK fetchers in `01_charts.mjs` — a third copy here for
Billboard/Triple J is consistent with how that file already works, not a new
abstraction to introduce.

Sub-fetchers:
- **Billboard genre year-end pages** — one fetch per genre per year (much
  lighter than scraping 52 weekly charts/year). Genres: Mainstream Rock,
  Alternative Airplay, Hot Rap Songs, Dance/Electronic Songs.
- **Triple J Hottest 100** — Wikipedia `action=parse` API + cheerio table
  parse. URL naming changed over the years — handle both
  `Triple_J_Hottest_100,_<year>` and `Triple_J%27s_Hottest_100_of_<year>`
  patterns (verify exact cutover year during implementation).
- **Rolling Stone 500 Greatest Songs** — Wikipedia page, confirmed (via
  research) to have a clean sortable wikitable with artist/title/year; same
  parse approach as Triple J.
  Reference: https://en.wikipedia.org/wiki/Rolling_Stone%27s_500_Greatest_Songs_of_All_Time
- **VH1 100 Greatest Hard Rock Songs** and **Rolling Stone 100 Greatest
  Hip-Hop Songs** — best-effort, same degrade-to-0-rows-with-a-console-warning
  pattern the existing UK fetcher already uses on Cloudflare-block, since
  their page structure is less certain (may live on a Fandom wiki / be a
  listicle rather than one clean table — verify during implementation). A
  scrape failure on either of these two must not be fatal or block the
  build — Billboard genre charts + Triple J + RS500 can carry the load
  either way.

**First implementation step, before writing the full per-year loops:**
spot-fetch one sample page from each new source (1 Billboard genre year-end
page, 1 Triple J year, the RS500 page, the VH1 page and the RS hip-hop page)
and confirm the actual table/URL shape with a throwaway script or WebFetch —
same diligence `pipeline/config/sources.json`'s existing comments document for
the Edition 1 sources ("Confirmed table layout: table.charts, cols
[rank, _, artist a, title a]" etc.). Do not write the full scraper loops
against assumed markup.

### 3. `pipeline/lib/musicbrainz.mjs` (new)

`musicbrainzOriginalYear(artist, title)`:
- Query MusicBrainz's search API for the recording/release-group.
- Confirm the match against the requested artist/title using the existing
  `songKey`/`normalizeArtist` helpers from `pipeline/lib/normalize.mjs`
  (reuse — don't reimplement normalization) before trusting a result; only
  accept a result whose normalized artist/title match closely enough.
- Return the canonical original/first-release year, or `null` on no
  confident match.
- Disk-cache responses under `data/<edition>/raw/musicbrainz/`, same
  `fetchJSONCached`-style pattern already used in `pipeline/lib/deezer.mjs`.
- Respect MusicBrainz's ~1 request/second rate limit with a real
  `User-Agent` header identifying the app (required by MusicBrainz's usage
  policy) and a `sleep(1100)` between calls, mirroring the "polite pacing"
  comment already in `01_charts.mjs`'s Hung Medien fetcher.
- Exact JSON field to read (`first-release-date` on a `recording` result vs.
  the `release-group` search endpoint) needs to be nailed down and
  smoke-tested against a handful of known-remastered tracks during
  implementation before trusting it across ~300 cards — do this before
  wiring it into the selector.

This becomes the `year` source in `03_select_alt.mjs` (§5) wherever a
candidate doesn't already carry a trustworthy chart-appearance year, falling
back to the existing Deezer album-year lookup only when MusicBrainz has no
confident match (better than nothing, flagged as lower-confidence).

### 4. New config

- **`pipeline/config/quotas-alt.json`** — mirrors `quotas.json`'s shape.
  - `totalCards: 300`
  - ~20 seed-artist forced picks (§4 artist list below) → `generalTarget: 280`
  - Proposed decade split (1960s under-weighted like Edition 1 under-weighted
    its 1950s bucket; 2020s partial), sums to 280 — **tunable, not a hard
    commitment**:

    | Decade | Target |
    |---|---:|
    | 1960s | 20 |
    | 1970s | 45 |
    | 1980s | 45 |
    | 1990s | 50 |
    | 2000s | 45 |
    | 2010s | 50 |
    | 2020s (partial) | 25 |

  - `genres.targets: ["rock", "hiphop", "electronic"]` — **no `pop` target**,
    that's the whole point of this edition. `unknown` genre stays eligible
    (well-known tracks Deezer can't classify), same as Edition 1.
  - `electronicFromDecade` / `hiphopFromDecade`: keep `"1980s"` (same as
    Edition 1's `quotas.json` — hip-hop/electronic aren't chart-meaningful
    earlier than that).
  - **No AT/DE region quota by default** — Edition 1's German-language bias
    came from an explicit user requirement that doesn't apply here (this
    edition is explicitly international-alternative, built from Anglo/AU
    sources). Flagged as easy to add back (`region.austria`/`region.germany`
    fractions, same as `quotas.json`) if wanted later — e.g. German
    industrial/metal or hip-hop.
  - `maxSongsPerArtist: 4` (up from Edition 1's `3` — several of the named
    artists have catalogs deep enough that fans would want 2-3 songs each).
  - Reuses `pipeline/lib/quota.mjs` **completely unchanged**. Its
    decade-gated genre eligibility (`eligibleGenresForDecade`) already makes
    1960s/1970s rock-only automatically (hip-hop/electronic aren't eligible
    that early per the config above) — this alone produces most of the
    "mostly rock" tilt for free, without touching shared code Edition 1 also
    depends on.

- **`pipeline/config/alt-artists.json`** — the named-artist seed pool, names
  only (same "names are inputs, not spoilers" precedent as
  `pipeline/config/friends.json`):

  ```json
  {
    "_comment": "Edition 2 seed artists — ensure-representation pool, not exempt from genre/era rules like friends.json. See PLAN-edition-02.md §4.",
    "artists": [
      "Led Zeppelin", "ZZ Top", "Jimi Hendrix", "Pink Floyd", "Yes",
      "AC/DC", "Guns N' Roses", "Metallica", "Eminem", "Limp Bizkit",
      "Rage Against the Machine", "Blink-182", "Bloodhound Gang",
      "Bullet For My Valentine", "Linkin Park", "Skrillex", "Pendulum",
      "The Prodigy", "Eiffel 65", "Red Hot Chili Peppers", "Lenny Kravitz"
    ]
  }
  ```

  Note: Bloodhound Gang, Pink Floyd, and Linkin Park were also in Edition 1's
  `friends.json` — no special handling needed, the existing exclusion index
  (built from `editions/edition-01.enc`) will simply exclude whichever
  specific song was already picked for them in Edition 1; any other song by
  that artist is fair game here.

### 5. New selector — `pipeline/03_select_alt.mjs`

Sibling to `03_select.mjs`, reusing `pipeline/lib/match.mjs` (exclusion —
`02_exclusions.mjs` needs **zero changes**: it already decrypts every
`/editions/*.enc` it finds, so rerunning it after Edition 1 is sealed
automatically folds Edition 1's picks into the exclusion set alongside the
owned hitster.store decks), `pipeline/lib/quota.mjs`, and
`pipeline/lib/normalize.mjs` as-is.

Two differences from `03_select.mjs`:
- Candidate pool is loaded from `data/edition-02/charts-alt/*.json` and
  filtered/quota-sampled against `quotas-alt.json` instead of Edition 1's
  chart sources/`quotas.json`.
- Seed-artist injection (`alt-artists.json`): for each artist, first look for
  it inside the already-scraped alt candidate pool (best-ranked real
  chart/list appearance for that artist, via normalized-artist match — reuse
  `normalizeArtist`) and only fall back to `deezerArtistTopTracks` (today's
  friend-pick method in `03_select.mjs`) if the artist doesn't surface in any
  scraped source. MusicBrainz (§3) supplies `year` either way, fixing the
  original remaster bug at its source for this new pool. This is a quality
  improvement over blindly trusting Deezer's "top tracks" as the recognizability
  signal, which the original `pickFriendTrack` had to do for lack of a better
  candidate pool.

Writes `data/edition-02/selection.json` — same row shape as Edition 1
(`{ id, artist, title, year, region, genre, source, isFriendPick }`, though
consider renaming the flag to `isSeedPick` for clarity since these aren't
literally "friends' bands" this time — cosmetic, keep consistent within
Edition 2's own file). Because the shape matches, **stages 4 (resolve), 5
(render), 6 (seal) run completely unmodified** against it — just point them at
`data/edition-02/selection.json` via the `EDITION_NAME` env var from §1.

### 6. Docs

- Append a short "Edition 2" section to `RESEARCH.md` documenting the source
  blend and year-fix decisions, same style/rigor as the existing §10 findings
  (artist names fine, no song data).
- Update `README.md`'s build instructions to mention the `EDITION_NAME` env
  var and the two new `charts:alt`/`select:alt` npm scripts, alongside the
  existing six-stage walkthrough.

### 7. `package.json`

Add:
```json
"charts:alt": "node --env-file=.env pipeline/01_charts_alt.mjs",
"select:alt": "node --env-file=.env pipeline/03_select_alt.mjs"
```
Existing `exclusions` / `resolve` / `render` / `seal` scripts are reused
as-is (they're already generic per-edition via `EDITION_NAME`) — just run
them with `$env:EDITION_NAME = "edition-02"` set first.

## Files touched

**New:** `pipeline/01_charts_alt.mjs`, `pipeline/03_select_alt.mjs`,
`pipeline/lib/musicbrainz.mjs`, `pipeline/config/quotas-alt.json`,
`pipeline/config/alt-artists.json`.

**Modified:** `pipeline/lib/paths.mjs` (edition-aware `DATA`),
`pipeline/05_render.mjs` (edition-aware output filename), `package.json` (two
new scripts), `RESEARCH.md`, `README.md`.

**Untouched:** `02_exclusions.mjs`, `04_resolve.mjs`, `06_seal.mjs`,
`lib/http.mjs`, `lib/deezer.mjs`, `lib/match.mjs`, `lib/normalize.mjs`,
`lib/quota.mjs`, `lib/youtube.mjs`, `lib/crypto.mjs`, `lib/bin.mjs`,
`lib/qr.mjs`, `templates/card.typ`, and all of Edition 1's existing
config/data/output on disk.

## Verification

Run the pipeline end to end with `$env:EDITION_NAME = "edition-02"` set in the
session:

```powershell
$env:EDITION_NAME = "edition-02"
npm run charts:alt   # 01 — data/edition-02/charts-alt/*.json
npm run exclusions   # 02 — data/edition-02/exclusions.json (hitster decks + edition-01.enc)
npm run select:alt   # 03 — data/edition-02/selection.json
npm run resolve      # 04 — YouTube ids + verify + fallback
npm run render       # 05 — cards-edition-02.pdf
npm run seal         # 06 — editions/edition-02.enc
```

At each step, only inspect the **count/distribution console output**
(decade/region/genre summaries — same convention `03_select.mjs` already
logs), never open/print `data/edition-02/selection.json` (spoiler file, per
project convention).

Confirm:
- Source fetch counts are non-zero and plausible per source (log only, no
  titles).
- Final distribution roughly matches `quotas-alt.json`'s targets (soft, not
  exact — same tolerance Edition 1 accepted).
- `cards-edition-02.pdf`/`.typ` compile; Edition 1's `cards.pdf`, `cards.typ`,
  and everything under the flat `data/` (non-namespaced) directory are
  byte-for-byte untouched on disk after the whole run.
- `editions/edition-01.enc` decrypts correctly in stage 2 (its songs show up
  in the exclusion count), so Edition 2 provably can't duplicate an Edition 1
  pick.
- `npm run guard` (spoiler guard) still passes cleanly — it already matches
  anything under `data/` regardless of the new edition subfolder, so no
  change needed there, just re-confirm.

## Open items to revisit at/before implementation

1. Exact Billboard genre year-end URL slugs and page markup — unverified,
   spot-check first (§2).
2. Exact Wikipedia table markup for Triple J / RS500 / VH1 / RS hip-hop pages
   — unverified, spot-check first (§2).
3. Exact MusicBrainz JSON field/endpoint for original-release-year — verify
   and smoke-test against a few known-remastered tracks before trusting it at
   scale (§3).
4. Decade-target numbers and the "no AT/DE quota" default in `quotas-alt.json`
   (§4) are proposals — fine to adjust once real candidate-pool sizes per
   decade are known from the first `charts:alt` run.

---

# Amendment A — Era rebalance (2026-09-03)

**Status:** implemented 2026-09-03 (branch `patch-amendment-a`). Outcomes
recorded in A.8 below; all nine A.7 checks pass.
**Scope:** incremental top-up of the *existing* Edition 2 deck. **Not a rebuild.**
`data/edition-02/selection.json` and `editions/edition-02.enc` already hold a
finished, resolved, verified 300-card deck; this amendment adds and removes a
small number of cards in place and leaves every other card — including its `id`,
and therefore its already-generated QR PNG — untouched.

> **⚠️ Spoiler rule still applies, unchanged.** No concrete song selections,
> artist/title *pairings*, or "answer" data in commits, docs, or visible
> reasoning/logs. Artist **names** alone are fine. Everything selected lives only
> in generated, git-ignored `data/` files.

## A.0 Motivation (measured, not estimated)

The shipped deck's decade curve is badly skewed toward the 1980s and starved
before 1980:

```
       1960s  1970s  1980s  1990s  2000s  2010s  2020s     total
built      9     24     77     58     49     52     31       300
target    15     35     55      -      -      -      -
```

Three findings from tracing this (2026-09-03):

1. **Every existing source is structurally post-1980.** The Billboard genre
   "number-one" lists begin when each chart launched (~1981); Triple J's per-year
   Hottest 100 begins 1993. Only RS500, RS-hiphop, VH1 hard rock and the two
   Triple J all-time polls reach further back at all.

2. **The two most 60s/70s-weighted existing sources carry no year and no rank.**
   Every row in `charts-alt/rolling_stone_500.json` and
   `charts-alt/rolling_stone_hiphop100.json` has `year: undefined` and
   `sourceRank: undefined` — rollingstone.com's `.pmc-fallback-list-item` markup
   is just an `h2` holding `Artist, 'Title'`, with no year anywhere in it. Their
   years therefore depend *entirely* on MusicBrainz, which resolves ~62% after the
   strict-exact-title fix; the rest are silently dropped for having a null year.
   That is why 50 rows became 11 cards and 50 rows became 3.

3. **The 1980s bulge is `borrowFill` output, not oversampling.** With the pre-1980
   buckets unable to fill, `runQuotaSampling` borrowed ~22 leftover 1980s
   candidates to plug other decades' shortfalls. Those cards still *are* 1980s
   songs, so they land in the 1980s bucket of any histogram of the finished deck.

   Note a real doc/code mismatch found while confirming this: `quota.mjs`'s
   `borrowFill` is documented as an *"adjacent-decade borrow"*, but
   `runQuotaSampling` builds `allLeftovers` by flat-mapping **every** decade and
   passes that single global pool. Borrowing is global, not adjacent. Fixing the
   comment (or the behaviour) is in scope for A.4.

Dead ends confirmed, so nobody re-tries them: the full RS500 is unreachable
(`?page=2` 301-redirects back to page 1, `/2/` is 404, both Fandom mirrors 403,
Wikipedia's own RS500 article has only 60 rows); acclaimedmusic.net 403s on every
path tried.

## A.1 Confirmed direction (decided with the user — do not re-litigate)

- **The genre mix is correct as shipped** (rock 135 / hip-hop 74 / electronic 22 /
  unknown 69). Do not try to "improve" it.
- **No pop source.** A Billboard Year-End Hot 100 backbone was considered for its
  perfectly even per-year coverage and **rejected** on these grounds.
- **`alt-artists.json` is advisory.** A seed artist that cannot be filled with a
  *good* pick must simply be skipped. It is not a requirement that all 21 appear.
- **Only the year distribution changes.** Sources, genre policy, per-artist cap,
  and card design all stay as they are.

## A.2 New source — Grammy Hall of Fame (`01_charts_alt.mjs`)

Wikipedia carries the Grammy Hall of Fame in four alphabetical list articles:

```
List of Grammy Hall of Fame Award recipients (A–D)   279 rows
List of Grammy Hall of Fame Award recipients (E–I)   250 rows
List of Grammy Hall of Fame Award recipients (J–P)   285 rows
List of Grammy Hall of Fame Award recipients (Q–Z)   364 rows
```

All four are `table.wikitable` with a stable, identical column layout (verified
2026-09-03 — note the inconsistent capitalisation of the last header across
articles, so match headers case-insensitively):

```
Title | Artist | Record label | Year of release | Genre | Format | Year inducted
```

Why this source and not another:

- **`Year of release` is native.** No MusicBrainz guessing — which is precisely
  where the existing 60s/70s supply was evaporating (A.0 finding 2).
- **`Genre` is a real column**, so staying off pop is a filter on actual metadata
  rather than an inference.
- **`Format` distinguishes Single from Album** (737 of 1,174 parsed rows are
  singles); albums must be dropped.
- **It is structurally back-catalogue.** Hall of Fame eligibility requires a
  recording to be at least 25 years old — the exact inverse of every current
  source.

### Measured supply

Parsed 1,174 rows; 737 `Format = Single`. Genre-filtered singles by decade:

```
1950s: 67    1960s: 116    1970s: 60    1980s: 5
```

Restricted to 1960–1979 and run against the existing 1,120-entry
`exclusions.json` (Edition 1 + the owned physical decks), on exact `songKey`
match:

```
1960–1979 genre-filtered singles     176
  collide with exclusions             43   (24%)
  SURVIVING                          133   →  1960s: 89   1970s: 44
```

Split by genre family, 1960–1979, post-exclusion:

```
rock family      58    (1960s 36, 1970s 22)
soul/R&B/funk    81    (1960s 54, 1970s 27)
blues             5    (1960s  5)
```

### Implementation notes

- New `fetchGrammyHallOfFame()`, writing
  `data/<edition>/charts-alt/grammy_hall_of_fame.json` in the same row shape as
  every other source (`artist, title, year, region, genre, sourceRank, sources`).
- Region is `INTL`, as for all Edition 2 sources.
- **Genre labels are extremely granular** — 51 distinct labels appear in the
  1960–79 slice alone (`psychedelic soul`, `blue-eyed soul`, `swamp pop`,
  `chicago soul`, `british beat`, `car song`, and so on). Match by **substring
  family**, never exact string equality.
- Proposed mapping into this pipeline's taxonomy:
  - `/rock|psychedel|garage|surf|metal|punk|new wave/` maps to `"rock"`
  - `/soul|r&b|funk|motown|disco|blues/` maps to `"unknown"` (eligible and
    uncapped — `selectForDecade` only applies its genre cap to non-`unknown`
    genres)
  - everything else (`pop`, `traditional pop`, `country`, `jazz`, `gospel`,
    `folk`, `classical`, `soundtrack`, `musical theatre`, `easy listening`,
    `spoken`, `comedy`, …) is **excluded at the scraper**, so the no-pop-source
    rule is enforced at acquisition rather than relied on downstream.
  - Beware ordering: `folk rock`, `country rock`, `pop rock`, `funk rock` must
    hit the rock family before the exclusion list rejects them on `folk` /
    `country` / `pop`. Test these specific labels.
- **`sourceRank` must be a real number, not null.** `dedupeRows` maps a missing
  rank to `9999`, which sorts a whole source to the very back of every decade
  bucket — the same defect that produced zero electronic cards in the first
  build. Use **`Year inducted` (ascending)** as the rank: the earliest inductions
  are the most canonical recordings, which is exactly the ordering wanted.
- Title cells are quoted; reuse the existing `stripTitleQuotes` (it already
  handles both straight and curly, double and single).
- Follow the established per-sub-source logging: yield counts, a warning at zero
  rows, and never overwrite a good previous scrape with an empty array.

## A.3 Selector — top-up mode (`03_select_alt.mjs`)

`03_select_alt.mjs` already refuses to reshuffle an existing selection: `main()`
branches to `appendMissingSeeds()` whenever `selection.json` exists. But that path
only appends **missing seed artists** — it cannot add general quota picks and
cannot remove anything. It needs a sibling.

Add `topUpSelection(exclusionIndex)`, taking the same branch, which:

1. Loads the existing selection and builds `takenKeys` from it (`songKey` of every
   existing card), exactly as `appendMissingSeeds` does.
2. Loads, dedupes and year-resolves the candidate pool as usual, then filters with
   `filterCandidates` **plus** `!takenKeys.has(...)`.
3. **Removes**, per A.4's deltas: the worst-ranked **non-seed** cards in each
   over-target decade, plus any card flagged by A.5's version guard.
4. **Adds** from the filtered pool per decade deficit, honouring
   `maxSongsPerArtist` against artist counts recomputed over the *kept* cards.
5. Assigns new `id`s continuing from `max(existing id) + 1` — **never renumbers a
   kept card.** Card `id` is the QR PNG filename; renumbering would silently
   repoint every QR code, which is the exact defect caught in the last review.
6. Runs the existing `assertDistinct` over the final set.
7. Writes `selection.json` and logs the before/after decade histogram — counts
   only, never titles.

Guard rails to add alongside it:

- **`assertIdStability(before, after)`** — every `id` present in both must carry an
  identical `artist`, `title`, `year` and `videoId`. Throw otherwise. This is the
  single most important assertion in the amendment: it is what makes "incremental"
  actually true rather than merely intended.
- Removals must never drop a card whose `isSeedPick` is true, except the one
  explicitly retired under A.5.

## A.4 Quota rebalance (`config/quotas-alt.json`)

Target curve, chosen to stay at exactly 300 cards so the print layout and sheet
count are unchanged:

```
        1960s  1970s  1980s  1990s  2000s  2010s  2020s   total
built       9     24     77     58     49     52     31     300
target     18     37     56     58     49     52     30     300
delta      +9    +13    −21      0      0      0     −1       0
```

22 added, 22 removed. Supply check against A.2's post-exclusion figures: the
1960s needs 9 against 36 rock-family candidates (4× headroom); the 1970s needs 13
against 22 (1.7× headroom).

**The 1970s is the tight one.** If the rock-family allowlist cannot fill it — the
0.9-threshold fuzzy exclusion matcher will cut somewhat more than the 24%
exact-key estimate — widen that decade to include the soul/R&B/funk family, which
adds 27 more 1970s candidates. Prefer widening the *genre* allowlist over lowering
the 1970s target, and record which was done.

Also in scope here:

- Reconcile the `borrowFill` "adjacent-decade" comment with its actual global
  behaviour (A.0 finding 3) — either implement adjacency or correct the comment.
  With real 60s/70s supply the borrow demand should mostly disappear on its own,
  so correcting the comment is the cheaper honest fix.
- Consider a per-decade borrow cap so no single decade can again absorb ~22
  borrowed cards without that showing up anywhere in the logs.

## A.5 Seed-pick version guard (`pickSeedTrack`)

The shipped deck contains one **Eiffel 65** card whose chart year is 2020 — a
remix that genuinely placed in the Triple J Hottest 100 of 2020 (verified against
the cached raw HTML; the scrape is correct). It is a bad *card* regardless: the
printed answer is 2020 while every player will place the song in the late 1990s.

Two mechanisms combined to produce it, and neither is a scraping bug:

1. Eiffel 65 is a seed artist, so the selector was obliged to find them a track.
2. That single remix row is the **only** Eiffel 65 entry across all six sources —
   none of them cover late-1990s Euro-dance — so `pickSeedTrack` had exactly one
   candidate and took it.

The pipeline has no concept of **chart year ≠ song year**. Same class of defect as
the Edition 1 remaster-year bug, entering from the chart side instead of the
resolve side. Add to `pickSeedTrack`, and to the general candidate filter:

- Reject a candidate whose title carries a version marker
  (`/\b(remix|live|edit|version|rework|re-?master(ed)?|cover|mix)\b/i`, including
  inside a trailing parenthetical or after a dash) **when** its row year is more
  than ~5 years later than `musicbrainzOriginalYear()` for the de-versioned base
  title. Songs whose chart year genuinely matches their release stay eligible.
- Deezer's `/search/track` exposes a `title_version` field that isolates the
  version suffix from the base title — cheaper and more reliable than parsing the
  suffix out of the title string, and Deezer is already wired in.
- On rejection, fall through to the existing Deezer "artist top tracks" fallback,
  which may well find the artist's actual signature track. If that is excluded
  too, **return `null` and move on** — per A.1, seeds are advisory. Log the count
  of unfilled seeds; do not fail the build.

## A.6 Run sequence

```
npm run charts:alt      # adds grammy_hall_of_fame.json; all other sources are
                        # disk-cached and untouched
npm run exclusions      # see the warning below
npm run select:alt      # takes the new top-up branch (selection.json exists)
npm run resolve         # idempotent: skips verified:true rows, resolves only new
npm run render          # skips existing QR PNGs, generates only new ids,
                        # re-renders the full cards-edition-02.pdf
npm run seal            # overwrites editions/edition-02.enc
```

> **⚠️ `npm run exclusions` now reads `editions/edition-02.enc`.**
> `02_exclusions.mjs` ingests *every* `editions/*.enc`, and Edition 2 is now
> sealed and committed. This is correct and necessary here — it stops the top-up
> re-picking a song already in the deck — but it means **deleting
> `selection.json` and re-running from scratch would now exclude the entire deck
> from itself.** Do not do that. If a genuine full rebuild is ever wanted, move
> `editions/edition-02.enc` aside first.

Removing 22 cards orphans their QR PNGs in `data/edition-02/qr/`. Harmless —
`assertQrFilesPresent` checks for presence, not for orphans — but they can be
deleted for tidiness.

Note also that the 22 removed songs drop out of `edition-02.enc` on reseal and so
become available to future editions again. That is intended.

## A.7 Verification (all counts only — never print titles)

1. `selection.json` has exactly 300 cards, 300 distinct `songKey`s
   (`assertDistinct`), and 300 distinct `videoId`s.
2. `assertIdStability` passes: all 278 retained cards keep identical
   `id` / `artist` / `title` / `year` / `videoId`.
3. Decade histogram matches A.4's target curve within ±2 per decade.
4. Genre mix still reads roughly rock-dominant with hip-hop second and electronic
   third — the shipped shape the user explicitly approved. Report it; investigate
   only if it has moved materially.
5. Every card has a QR PNG (`assertQrFilesPresent`), and every card is
   `verified: true` or explicitly reported as unverified.
6. No card carries a version-marker title whose year fails the A.5 guard.
7. `grammy_hall_of_fame.json` scraped more than 0 rows from **all four** articles
   — a silent zero from one letter range would cost ~25% of the new supply and is
   invisible in the totals.
8. **Edition 1 is byte-for-byte untouched**: `cards.pdf`, `cards.typ`,
   `data/selection.json`, `editions/edition-01.enc`.
9. `npm run guard` passes (no spoilers staged).

## A.8 Open items — resolved 2026-09-03

1. **No genre widening was needed.** The 1970s filled all 13 slots from a
   post-exclusion pool of 44 candidates in that decade (the amendment estimated
   22 from the rock family alone). The allowlist as specified in A.2 already
   routes the soul/R&B/funk/blues family to `"unknown"`, which is eligible and
   uncapped, so both families were in play from the start without any change to
   the 1970s target. Additions split rock 8 / soul-family 5.
2. **The 1960s did not skew away from rock**, so the allowlist was left alone.
   Its 9 additions split rock 5 / soul-family 4, and the deck's rock share rose
   from 135 to 148 cards while `unknown` fell from 69 to 57 — the mix moved
   *toward* the approved shape, not away from it.
3. `rolling_stone_500` / `rolling_stone_hiphop100` remain year-less and
   rank-less (A.0 finding 2) — still out of scope, unchanged. They contributed
   nothing to this top-up: all 22 additions came from the Grammy source.
4. The 1-sheet print-registration test still has not been run on
   `cards-edition-02.pdf`, and **must be redone** now that it has been
   re-rendered. Still open.

## A.9 Deviations from the amendment as written (2026-09-03)

Two things the amendment did not anticipate, both found by running it:

1. **A.5's guard needed a looser MusicBrainz lookup to fire at all.** As
   specified — de-version the title, ask `musicbrainzOriginalYear()` for the base
   — the guard flagged *nothing*, including the Eiffel 65 card it exists to
   retire. Cause: that chart row's title is already shortened, so its de-versioned
   base is a title MusicBrainz holds nowhere verbatim, `titleMatches`' exact
   normalized equality (RESEARCH.md §13.5) returns no match, and "no confident
   match" means "keep". Added `musicbrainzEarliestYearByTitlePrefix()` as a
   guard-only fallback accepting a whole-word title *prefix* — narrow enough to
   still reject the containment match that caused the too-early-year bug, and
   never usable for a printed year. With it the guard rejects the intended card
   (row year vs. original: +22 years) and correctly keeps two genuine recent
   remixes whose chart year really is their release year.
2. **The retired seed artist could not be re-filled, and was skipped.** Per A.1
   seeds are advisory: their only pool row is the rejected remix, and every
   Deezer artist-top-tracks fallback candidate failed the exclusion or year
   check. The deck ships 19 seed picks instead of 20; logged, not fatal.

Also worth noting for future runs: `quotas-alt.json`'s `decades` are now
**whole-deck** targets (they sum to 300, seed picks included), which is what
`topUpSelection()` reconciles against. The from-scratch `runQuotaSampling()` path
still reads them as general-pick targets and adds seeds on top — see the
`_decadesNote` in that file. That path is retired for this edition anyway (A.6).
