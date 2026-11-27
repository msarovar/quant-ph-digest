# quant-ph digest

A static web app (and iPhone/iPad home-screen PWA) that filters the daily arXiv **quant-ph** listing by your keywords and subject areas.

## How it works

arXiv's API doesn't send CORS headers, so a browser page can't fetch it directly. Instead:

1. A GitHub Actions workflow (`.github/workflows/update-arxiv.yml`) runs shortly after each arXiv announcement (Mon–Fri ~01:30 and 04:30 UTC).
2. `scripts/update_arxiv.py` (standard-library Python) reads `arxiv.org/list/quant-ph/new` — exactly the content of the daily digest: new submissions, cross-lists and replacements — and writes `data/YYYY-MM-DD.json` plus `data/index.json`. On first run it also backfills the previous ~4 announcement days from `/recent` (abstracts via the arXiv API).
3. The workflow commits the data and deploys the site to GitHub Pages. Only days with an actual announcement get a file, so the date dropdown lists only valid dates. The last 90 announcement days are kept.

Your keywords, subject areas, options and saved papers live in the browser's `localStorage` (per device; the home-screen app on iOS has its own storage separate from Safari). Optional sync keeps them in step across devices — see below.

## Sync across devices (optional)

The app can sync keywords, subject areas, the Include toggles and saved papers through a **secret GitHub Gist** in your account (file `quant-ph-digest.json`).

1. Create a token: [github.com/settings/tokens/new?scopes=gist](https://github.com/settings/tokens/new?scopes=gist&description=quant-ph%20digest%20sync) — a classic token with **only** the `gist` scope. Pick an expiration you're comfortable with. (A fine-grained token with account permission *Gists: Read and write* also works.)
2. On each device, open the Filters panel → **Sync across devices**, paste the token, tap **Connect**. The first device creates the gist; later devices find it and merge.

Syncing happens automatically shortly after each change, when the app is reopened, and when you come back online. Changes from different devices merge per item (newest wins), and removals carry over rather than reappearing.

Notes:
- The token is kept in that device's `localStorage` only; it is never written to the gist. With only the `gist` scope it can't touch your repositories.
- A secret gist is unlisted, not encrypted: anyone with its exact URL can read it.
- **Disconnect** removes the token from the device and leaves your data in place. To revoke access everywhere, delete the token on GitHub.

## Deploy to GitHub Pages

1. Create a new repository on GitHub (public, or private with a plan that supports Pages), e.g. `quant-ph-digest`.
2. Push this folder:
   ```bash
   git remote add origin https://github.com/<you>/quant-ph-digest.git
   git push -u origin main
   ```
3. In the repo: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. **Actions** tab → *Update listings and deploy* → **Run workflow** (or just wait for the push-triggered run). The site appears at `https://<you>.github.io/quant-ph-digest/`.

After that, the schedule keeps it current with no further action. (GitHub pauses scheduled workflows after 60 days with no repository activity; the bot's daily data commits count as activity.)

## Add to iPhone / iPad home screen

Open the site in Safari → Share → **Add to Home Screen**. It launches full-screen with its own icon and works offline for previously viewed dates.

## Local development

```bash
python3 scripts/update_arxiv.py   # refresh data/
python3 -m http.server 8765        # then open http://localhost:8765
```

`scripts/make_icons.py` regenerates the icons (requires Pillow).

## Keyword syntax

- Case-insensitive, matched at word starts: `qubit` matches *qubits*.
- Phrases are fine; spaces also match hyphens: `error correction` matches *error-correction*.
- `*` is a wildcard: `error correct*` matches *error correcting*, *error-correction*…
- Comma-separate to add several at once.
- With "Match author names" on, keywords also search the author list.
