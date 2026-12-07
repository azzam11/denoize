# Denoize FM

Creative AI news, minus the noise. A calm, all-day radio station that writes and reads its own bulletins, for your TV.

Every few hours a GitHub Action collects creative-AI news (ComfyUI, GitHub, Hugging Face, the wider press), asks Gemini to write a calm radio script, records it with the Kokoro voice "Bella", finds a picture for each story and publishes everything to GitHub Pages. The TV player, the Studio and the show notes all live there. Everything runs on free tiers.

## Set up your station

1. **Gemini key.** Get a free key at https://aistudio.google.com/apikey. In this repo: Settings → Secrets and variables → Actions → New repository secret. Name `GEMINI_API_KEY`, paste the key.
2. **Pages.** Settings → Pages → Build and deployment → Source: **GitHub Actions**.
3. **First bulletin.** Actions → Station → Run workflow. It takes about 10 minutes the first time (it downloads the voice).
4. Open `https://<your-user>.github.io/<repo>/`.

After that a new bulletin arrives on the schedule in `config/station.json` (every 4 hours, quiet 11 PM to 7 AM by default).

## What lives where

| Path | What it is |
|---|---|
| `config/station.json` | Sections, feeds, voice, music, pictures and schedule. The Studio edits this file. |
| `station/generate.py` | Makes one bulletin. `python station/generate.py --force` runs it locally. |
| `.github/workflows/station.yml` | Checks every hour, makes bulletins when due, publishes the site. |
| `web/` | The pages: TV player, Studio and show notes. |
| `station-data` branch | The latest episodes. It's overwritten each time, so the repo doesn't grow. |

## Pictures

For each story the station uses the first of these it finds: the project's own demo (README or model page image, GIF or video, played as a silent loop), the article's photo (off by default, see below), an openly licensed photo from Openverse with its credit, or else the player shows a typographic poster.

Article photos belong to their publishers. They're switched off by default because this site is public. Turn them on in `config/station.json` (`screen.pictures.article_photos`) only if you're comfortable with that.

## Version

Design v1.1 · stage 3: TV player, Studio (`studio.html`) and show notes (`notes.html`). The station check page is at `check.html`.
