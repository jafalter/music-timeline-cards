# jj-hitster-extension

A DIY expansion for the **Hitster** music card game: build a duplex-printable deck
of ~500 cards. Front = QR code → opens a YouTube snippet; back = release year,
artist, title. See **[PLAN.md](PLAN.md)** for the full design and **[RESEARCH.md](RESEARCH.md)**
for the decisions behind it.

> **Spoiler rule:** the selected songs are kept out of the repo in plaintext. The
> final songlist lives only in `data/` (git-ignored) and as an **encrypted**
> `editions/*.enc` file. Don't open/print the answer data if you want to play.

## Setup

Requires **Node ≥ 20** and two external CLIs on PATH:

- **`yt-dlp`** — YouTube link verification.
- **`typst`** — PDF rendering.

```sh
npm install
cp .env.example .env      # then fill in EDITION_KEY (see below)
```

### EDITION_KEY

Encrypts the committed songlist so past picks can be excluded from future editions
without being casually readable.

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Put the value in `.env` **and your password manager**. If lost, past editions can't
be decrypted for exclusion — there's no recovery.

## Build pipeline

Each stage reads the previous stage's output and is independently re-runnable:

```sh
npm run charts      # 01 — scrape/normalize popularity data  -> data/charts/
npm run exclusions  # 02 — scrape owned Hitster decks + prior editions -> data/exclusions.json
npm run select      # 03 — filter + quota sampling + friends -> data/selection.json
npm run resolve     # 04 — YouTube videoId + verify + fallback (idempotent)
npm run render      # 05 — QR codes + cards.pdf (via typst)
npm run seal        # 06 — encrypt final list -> editions/<name>.enc (commit this)
# or:
npm run build       # all six in order
```

### Building a second/later edition

Every stage is edition-aware via the `EDITION_NAME` env var (defaults to
`edition-01`'s flat `data/` layout when unset). To build Edition 2
(Rock/Hip-Hop/Electronic — see `PLAN-edition-02.md` and `RESEARCH.md` §13), set it
in the shell **before** running any pipeline script:

```powershell
$env:EDITION_NAME = "edition-02"
npm run charts:alt  # 01 — Edition 2's own sources -> data/edition-02/charts-alt/
npm run exclusions  # 02 — unchanged; also decrypts editions/edition-01.enc into the exclusion set
npm run select:alt  # 03 — Edition 2's own quotas/seed-artist pool -> data/edition-02/selection.json
npm run resolve     # 04 — unchanged
npm run render      # 05 — unchanged; writes cards-edition-02.pdf/.typ (never cards.pdf/.typ)
npm run seal        # 06 — unchanged; writes editions/edition-02.enc
```

> **Rebuilding an existing edition:** card ids are reassigned on every full
> selection rebuild, and stage 5 skips QR codes whose `<id>.png` already
> exists — so delete `data/<edition>/qr/` (and `data/<edition>/selection.json`,
> which stage 3 otherwise only appends to) before rebuilding, or the deck gets
> rendered with the previous run's QR images.

`charts:alt`/`select:alt` swap in a different source blend (Wikipedia chart/list
scrapes + MusicBrainz year resolution, see RESEARCH.md §13) and config
(`pipeline/config/quotas-alt.json`, `pipeline/config/alt-artists.json`) — stages
2, 4, 5, 6 are the exact same code Edition 1 uses, just pointed at
`data/edition-02/` and never touching Edition 1's on-disk files.

> Status: all six stages are implemented and have been run end to end.
>
> Chart sources: US (Billboard Hot 100 dataset) and AT (austriancharts.at) scrape
> reliably. DE (germancharts.com) and UK (officialcharts.com) can be blocked on
> networks that Cloudflare/WAFs flag as automated (both fail fast with a warning
> instead of hanging — already-cached years are kept, so a re-run from an
> unblocked network backfills them for free). `yt-dlp`/`typst` are auto-detected
> even right after a fresh install (winget PATH updates need a shell restart to
> propagate — the pipeline falls back to searching the winget package cache).

## Printing

- **Paper:** A4. **Cards:** 65 × 65 mm, 12 per sheet (3 × 4).
- Print `cards.pdf` **double-sided**, flip on the **long edge**, at **100% scale**
  (disable "fit to page" / "shrink to fit").
- The back sheet's columns are pre-mirrored so year/artist/title land on the correct
  card after the flip.
- **Do a 1-sheet test print first** — check front/back registration marks align
  before running all ~42 sheets, then cut along the crop grid.
