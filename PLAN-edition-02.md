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
