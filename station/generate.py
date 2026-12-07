#!/usr/bin/env python3
"""Denoize station: makes one bulletin and saves it for the player.

Runs in GitHub Actions on a schedule (or on your Mac for testing):
  python station/generate.py            make a bulletin if one is due
  python station/generate.py --force    make one now

Steps: read config/station.json -> fetch feeds -> Gemini writes the script
-> find a picture for each story -> Kokoro (Bella) reads it sentence by
sentence -> AAC audio + episode.json with exact timings for the player.
Music is not baked in: the player mixes it live, so moods change instantly.
"""
import html
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import wave
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from hashlib import sha1
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "config" / "station.json"
DATA = Path(os.environ.get("DATA_DIR", ROOT / "site-data")).resolve()
EPISODES = DATA / "episodes"
UA = "Mozilla/5.0 (compatible; DenoizeFM/1.0; +https://github.com)"
RATE = 24000
LEAD_S = 1.5
PAUSE_SENTENCE, PAUSE_STORY, PAUSE_SEGMENT = 0.35, 1.0, 3.0
GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "")


def log(msg):
    print(f"[{datetime.now():%H:%M:%S}] {msg}", flush=True)


def load_json(path, default):
    try:
        return json.loads(Path(path).read_text())
    except Exception:
        return default


def save_json(path, obj):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(obj, indent=1, ensure_ascii=False))


def set_status(state, message):
    save_json(DATA / "status.json", {"state": state, "message": message,
                                     "updated": datetime.now(timezone.utc).isoformat(timespec="seconds")})
    log(message)


# ------------------------------------------------------------------ fetching

def fetch(url, as_json=False, timeout=20, limit=None, headers=None):
    h = {"User-Agent": UA, "Accept": "*/*"}
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, headers=h)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        body = r.read(limit) if limit else r.read()
        ctype = r.headers.get("Content-Type", "")
    if as_json:
        return json.loads(body)
    return body


def fetch_typed(url, limit=25_000_000, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(limit), r.headers.get("Content-Type", "")


def gh_headers(raw=False):
    h = {"Accept": "application/vnd.github.raw" if raw else "application/vnd.github+json"}
    if GITHUB_TOKEN:
        h["Authorization"] = f"Bearer {GITHUB_TOKEN}"
    return h


def clean(text, limit=320):
    text = html.unescape(re.sub(r"<[^>]+>", " ", text or ""))
    text = re.sub(r"\s+", " ", text).strip()
    return text[:limit] + ("…" if len(text) > limit else "")


def first_img(raw_html):
    m = re.search(r'<img[^>]+src="(https?://[^"]+)"', html.unescape(raw_html or ""))
    return m.group(1) if m else ""


def domain(url):
    host = urllib.parse.urlparse(url or "").netloc.lower()
    return host[4:] if host.startswith("www.") else host


MEDIA = "{http://search.yahoo.com/mrss/}"
ATOM = "{http://www.w3.org/2005/Atom}"


def parse_feed(raw, limit=8):
    root = ET.fromstring(raw)
    items = []
    if root.tag == f"{ATOM}feed":
        for e in root.findall(f"{ATOM}entry")[:limit]:
            link = e.find(f"{ATOM}link")
            body = e.findtext(f"{ATOM}content") or e.findtext(f"{ATOM}summary") or ""
            thumb = e.find(f"{MEDIA}thumbnail")
            href = link.get("href") if link is not None else ""
            items.append({"title": clean(e.findtext(f"{ATOM}title"), 200), "link": href, "summary": clean(body),
                          "photo": thumb.get("url") if thumb is not None else first_img(body),
                          "source": domain(href)})
    else:
        for e in root.iter("item"):
            link = (e.findtext("link") or "").strip()
            desc = e.findtext("description") or ""
            img = ""
            for tag in (f"{MEDIA}content", f"{MEDIA}thumbnail", "enclosure"):
                el = e.find(tag)
                if el is not None and el.get("url") and "image" in (el.get("type") or "image"):
                    img = el.get("url")
                    break
            src = e.find("source")
            items.append({"title": clean(e.findtext("title"), 200), "link": link, "summary": clean(desc),
                          "photo": img or first_img(desc),
                          "source": (src.text or "").strip() if src is not None and src.text else domain(link)})
            if len(items) >= limit:
                break
    for it in items:  # Reddit images are the post itself: treat them as demos
        if "redd.it" in (it["photo"] or "") or "reddit" in it["source"]:
            it["demo"] = it.pop("photo")
    return [i for i in items if i["title"]]


def src_rss(f):
    return parse_feed(fetch(f["url"]))


def src_google_news(f):
    q = urllib.parse.quote(f'{f["query"]} when:2d')
    items = parse_feed(fetch(f"https://news.google.com/rss/search?q={q}&hl=en-US&gl=US&ceid=US:en"), limit=6)
    for it in items:
        if it["source"] and it["title"].endswith(" - " + it["source"]):
            it["title"] = it["title"][: -len(it["source"]) - 3]
    return items


def src_github(f):
    since = (datetime.now(timezone.utc) - timedelta(days=14)).strftime("%Y-%m-%d")
    q = urllib.parse.quote(f'{f["query"]} created:>{since}')
    data = fetch(f"https://api.github.com/search/repositories?q={q}&sort=stars&order=desc&per_page=6",
                 as_json=True, headers=gh_headers())
    return [{"title": f'{r["full_name"]} ({r["stargazers_count"]} stars)', "link": r["html_url"],
             "summary": clean(r.get("description") or ""), "source": "GitHub", "repo": r["full_name"]}
            for r in data.get("items", [])]


HF_THUMB = "https://cdn-thumbnails.huggingface.co/social-thumbnails"


def src_hf_models(f):
    data = fetch("https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=10", as_json=True)
    return [{"title": f'{m["id"]} ({m.get("pipeline_tag") or "model"}, {m.get("likes", 0)} likes)',
             "link": f'https://huggingface.co/{m["id"]}', "summary": "", "source": "Hugging Face",
             "hf": ("models", m["id"])} for m in data]


def src_hf_spaces(f):
    data = fetch("https://huggingface.co/api/spaces?sort=trendingScore&direction=-1&limit=8", as_json=True)
    out = []
    for m in data:
        card = m.get("cardData") or {}
        out.append({"title": f'{m["id"]} ({m.get("likes", 0)} likes)', "link": f'https://huggingface.co/spaces/{m["id"]}',
                    "summary": clean(card.get("short_description") or card.get("title") or ""),
                    "source": "Hugging Face", "hf": ("spaces", m["id"])})
    return out


def src_hf_papers(f):
    data = fetch("https://huggingface.co/api/daily_papers?limit=8", as_json=True)
    out = []
    for p in data[:8]:
        paper = p.get("paper", p)
        pid = paper.get("id", "")
        out.append({"title": clean(paper.get("title") or p.get("title"), 200),
                    "link": f"https://huggingface.co/papers/{pid}", "summary": clean(paper.get("summary") or "", 500),
                    "source": "Hugging Face Papers", "demo": p.get("thumbnail") or f"{HF_THUMB}/papers/{pid}.png"})
    return out


SOURCES = {"rss": src_rss, "google_news": src_google_news, "github": src_github,
           "hf_models": src_hf_models, "hf_spaces": src_hf_spaces, "hf_papers": src_hf_papers}


def feed_id(feed):
    """The same id the Studio uses to show each feed's health."""
    return f'{feed.get("kind")}:{feed.get("url") or feed.get("query") or ""}'


def gather(cfg, seen):
    sections, report, now = [], {}, datetime.now(timezone.utc).isoformat(timespec="seconds")
    for sec in cfg["sections"]:
        if not sec.get("on", True):
            continue
        fresh, old, keys = [], [], set()
        for feed in sec.get("feeds", []):
            if not feed.get("on", True):
                continue
            fn = SOURCES.get(feed.get("kind"))
            if not fn:
                continue
            try:
                items = fn(feed)
                report[feed_id(feed)] = {"items": len(items), "at": now}
            except Exception as e:
                log(f"  skipped a feed in {sec['title']} ({feed.get('url') or feed.get('query') or feed['kind']}): {e}")
                report[feed_id(feed)] = {"items": 0, "error": str(e)[:120], "at": now}
                continue
            for it in items:
                key = sha1((it["link"] or it["title"]).encode()).hexdigest()[:16]
                if key in keys:
                    continue
                keys.add(key)
                it["key"] = key
                (old if key in seen else fresh).append(it)
        picked = (fresh + old)[:18]
        for n, it in enumerate(picked, 1):
            it["ref"] = f'{sec["id"]}.{n}'
        log(f"  {sec['title']}: {len(fresh)} new, {len(old)} heard before")
        sections.append({**sec, "items": picked})
    save_json(DATA / "feeds.json", report)
    return sections


# ------------------------------------------------------------------ script

def write_script(cfg, sections, recent):
    key = os.environ.get("GEMINI_API_KEY", "")
    if not key:
        raise RuntimeError("GEMINI_API_KEY is missing. Add it as a repository secret.")
    model = os.environ.get("GEMINI_MODEL", "gemini-flash-latest")
    minutes = cfg["schedule"].get("minutes_per_bulletin", 10)
    words = int(minutes * 140)
    n_stories = sum(int(sec.get("stories", 3)) for sec in sections if sec["items"]) or 1
    per_story = max(70, int(words * 0.9 / n_stories))
    now = datetime.now(ZoneInfo(cfg.get("timezone", "UTC")))
    part = "morning" if now.hour < 12 else "afternoon" if now.hour < 18 else "evening"
    material = []
    for sec in sections:
        lines = [f'## SEGMENT {sec["id"]}: {sec["title"]} (up to {sec.get("stories", 3)} stories)\nFocus: {sec.get("focus", "")}']
        for it in sec["items"]:
            lines.append(f'[{it["ref"]}] {it["title"]} ({it["source"]})\n   {it["summary"]}')
        material.append("\n".join(lines))
    recent_txt = "\n".join(f"- {h}" for h in recent) or "- (none)"
    prompt = f"""You are {cfg.get('host_name', 'Bella')}, host of {cfg.get('name', 'Denoize FM')}, a calm, all-day radio show about creative AI.
The listener works in AI creative design (Figma, ComfyUI, node-based pipelines) and listens in the background,
so the tone is warm, unhurried and soothing, like late-night radio. It's {part}, {now:%A %d %B}.

Write the next bulletin, at least {words} words of speech in total (this matters: it fills about {minutes} minutes), using ONLY the material below.
- For each segment use exactly the number of stories given when the material has enough good ones; skip weak or duplicate ones.
- Tell each story in your own words in 6 to 8 sentences (about {per_story} words): what happened, how it works in plain words, and why it matters for creative people.
- Plain spoken sentences only: no URLs, markdown, emoji or lists. Say model and repo names in a speakable way.
- Begin each story with a gentle transition. Don't invent facts beyond the material.
- If a segment has nothing worthwhile, leave it out.

Stories already covered in recent bulletins:
{recent_txt}

Reply as JSON exactly like this:
{{"intro": "short welcome",
  "segments": [{{"id": "segment id from the material",
                 "stories": [{{"ref": "the [x.y] id of the material item",
                               "takeaway": "the key point in under 45 characters, sentence case, no full stop",
                               "summary": "one plain sentence under 110 characters",
                               "script": "the spoken text for this story",
                               "image_query": "2 to 4 words to search for a photo that fits",
                               "follow_up": true or false (true only if it continues a story in the recent list)}}]}}],
  "outro": "short calm sign-off"}}

MATERIAL:
{chr(10).join(material)}"""
    body = json.dumps({"contents": [{"parts": [{"text": prompt}]}],
                       "generationConfig": {"temperature": 0.8, "responseMimeType": "application/json"}}).encode()
    # Busy servers are common on the free tier: wait and retry, then fall back to the lighter model.
    models = [model] + [m for m in ("gemini-flash-lite-latest",) if m != model]
    data, last = None, ""
    for m in models:
        for wait in (0, 30, 90, 180):
            if wait:
                log(f"  Gemini is busy, trying {m} again in {wait}s")
                time.sleep(wait)
            req = urllib.request.Request(f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent",
                                         data=body, method="POST",
                                         headers={"Content-Type": "application/json", "x-goog-api-key": key, "User-Agent": UA})
            try:
                with urllib.request.urlopen(req, timeout=180) as r:
                    data = json.loads(r.read())
                break
            except urllib.error.HTTPError as e:
                detail = e.read().decode(errors="replace")
                try:
                    last = json.loads(detail)["error"]["message"]
                except Exception:
                    last = detail[:200]
                if e.code in (429, 500, 503):
                    continue
                if e.code == 404:  # model name not available: try the next one
                    break
                raise RuntimeError(f"Gemini refused the request ({e.code}): {last}")
            except (urllib.error.URLError, TimeoutError) as e:
                last = str(e)
                continue
        if data:
            if m != model:
                log(f"  Script written with {m}")
            break
    if not data:
        raise RuntimeError(f"Gemini was too busy to write the script ({last.strip()}). The station tries again at the next hourly check.")
    text = "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"])
    text = re.sub(r"^```(?:json)?|```$", "", text.strip()).strip()
    return json.loads(text)


def sentences(text):
    parts = re.split(r"(?<=[.!?…])[\"”’)]?\s+", re.sub(r"\s+", " ", text or "").strip())
    out = []
    for p in parts:
        p = p.strip()
        if not p:
            continue
        if out and len(out[-1]) < 25:
            out[-1] = f"{out[-1]} {p}"
        else:
            out.append(p)
    return out


# ------------------------------------------------------------------ pictures

BADGE = re.compile(r"shields\.io|badge|sponsor|logo|icon|avatar|\.svg(\?|$)|buymeacoffee|ko-fi|discord|twitter|license", re.I)
VIDEO_EXT = (".mp4", ".webm", ".mov", ".gif")


def readme_media(md, base):
    """Demo media in a README: uploaded videos first, then images in order (badges skipped)."""
    vids = re.findall(r"https://github\.com/user-attachments/assets/[0-9a-f-]{20,}", md)
    if vids:
        return vids[0]
    cands = re.findall(r"!\[[^\]]*\]\(\s*<?([^)\s>]+)", md) + re.findall(r'<(?:img|source|video)[^>]+src=["\']([^"\']+)', md)
    for c in cands:
        if BADGE.search(c):
            continue
        return urllib.parse.urljoin(base, c)
    return ""


def demo_url(item):
    if item.get("demo"):
        return item["demo"]
    try:
        if item.get("repo"):
            md = fetch(f'https://api.github.com/repos/{item["repo"]}/readme', headers=gh_headers(raw=True),
                       limit=300_000).decode("utf-8", "replace")
            url = readme_media(md, f'https://raw.githubusercontent.com/{item["repo"]}/HEAD/')
            return url or f'https://opengraph.githubassets.com/1/{item["repo"]}'
        if item.get("hf"):
            kind, rid = item["hf"]
            prefix = "spaces/" if kind == "spaces" else ""
            md = fetch(f"https://huggingface.co/{prefix}{rid}/raw/main/README.md", limit=300_000).decode("utf-8", "replace")
            url = readme_media(md, f"https://huggingface.co/{prefix}{rid}/resolve/main/")
            return url or f"{HF_THUMB}/{kind}/{rid}.png"
    except Exception:
        pass
    return ""


def og_image(url):
    if not url or "news.google.com" in url:
        return ""
    try:
        page = fetch(url, timeout=12, limit=400_000).decode("utf-8", "replace")
    except Exception:
        return ""
    for pat in (r'<meta[^>]+(?:property|name)=["\'](?:og:image|twitter:image)["\'][^>]*content=["\']([^"\']+)',
                r'<meta[^>]+content=["\']([^"\']+)["\'][^>]*(?:property|name)=["\'](?:og:image|twitter:image)'):
        m = re.search(pat, page, re.I)
        if m:
            return urllib.parse.urljoin(url, html.unescape(m.group(1)))
    return ""


def openverse(query):
    if not query:
        return None
    try:
        q = urllib.parse.quote(query)
        data = fetch(f"https://api.openverse.org/v1/images/?q={q}&page_size=8&mature=false", as_json=True)
    except Exception:
        return None
    for r in data.get("results", []):
        if (r.get("width") or 0) >= 800 and r.get("url"):
            lic = f'CC {r.get("license", "").upper()} {r.get("license_version", "")}'.replace("CC CC0", "CC0").replace("CC PDM", "Public domain")
            return {"url": r["url"], "credit": f'Photo: {r.get("creator") or "Openverse"}, {lic.strip()}'}
    return None


def probe_width(path):
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width",
                              "-of", "csv=p=0", str(path)], capture_output=True, text=True, timeout=30).stdout
        return int(out.strip().split("\n")[0])
    except Exception:
        return 0


def save_media(url, dest_stem):
    """Download a picture or clip. Videos/GIFs become a short silent mp4 loop, stills a jpg."""
    if not url:
        return None
    tmp = dest_stem.with_suffix(".download")
    try:
        data, ctype = fetch_typed(url)
        if len(data) < 3000:
            return None
        tmp.write_bytes(data)
        if probe_width(tmp) < 400:
            return None
        is_video = ctype.startswith("video/") or "gif" in ctype or url.lower().split("?")[0].endswith(VIDEO_EXT)
        if is_video:
            out = dest_stem.with_suffix(".mp4")
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(tmp), "-t", "10", "-an",
                            "-vf", "scale='trunc(min(1280,iw)/2)*2':-2,fps=24", "-c:v", "libx264", "-preset", "veryfast",
                            "-crf", "28", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(out)], check=True, timeout=180)
            return {"kind": "video", "file": out.name}
        out = dest_stem.with_suffix(".jpg")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(tmp), "-frames:v", "1",
                        "-vf", "scale='min(1280,iw)':-2", "-q:v", "4", str(out)], check=True, timeout=60)
        return {"kind": "image", "file": out.name}
    except Exception:
        return None
    finally:
        tmp.unlink(missing_ok=True)


def find_picture(item, image_query, cfg, ep_dir, n):
    pics = cfg.get("screen", {}).get("pictures", {})
    stem = ep_dir / f"pic{n}"
    if pics.get("demos", True):
        got = save_media(demo_url(item), stem)
        if got:
            return {**got, "credit": f'Demo from {item.get("source") or "the project"}', "type": "demo"}
    if pics.get("article_photos", False):
        got = save_media(item.get("photo") or og_image(item.get("link")), stem)
        if got:
            return {**got, "credit": f'Photo: {item.get("source", "")}', "type": "photo"}
    if pics.get("openverse", True):
        ov = openverse(image_query)
        if ov:
            got = save_media(ov["url"], stem)
            if got:
                return {**got, "credit": ov["credit"], "type": "openverse"}
    return None  # the player shows the typographic poster


# ------------------------------------------------------------------ voice

_pipes = {}


def speak(text, voice, speed):
    import numpy as np
    from kokoro import KPipeline
    lang = voice[0] if voice[:1] in ("a", "b") else "a"
    if lang not in _pipes:
        _pipes[lang] = KPipeline(lang_code=lang)
    chunks = []
    for r in _pipes[lang](text, voice=voice, speed=speed, split_pattern=r"\n+"):
        audio = r[2] if isinstance(r, tuple) else r.audio
        if audio is None:
            continue
        audio = audio.detach().cpu().numpy() if hasattr(audio, "detach") else np.asarray(audio)
        chunks.append(audio.astype(np.float32))
    return np.concatenate(chunks) if chunks else np.zeros(1, dtype=np.float32)


def write_wav(path, audio):
    import numpy as np
    pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm)


def record(cfg, plan, out_m4a):
    import numpy as np
    v = cfg.get("voice", {})
    name, speed = v.get("name", "af_bella"), float(v.get("speed", 0.92))
    parts, lines, pos = [np.zeros(int(LEAD_S * RATE), dtype=np.float32)], [], int(LEAD_S * RATE)
    prev_seg = None
    for block in plan:
        gap = PAUSE_SEGMENT if (prev_seg is not None and block["segment"] != prev_seg) else (PAUSE_STORY if prev_seg is not None else 0)
        if gap:
            parts.append(np.zeros(int(gap * RATE), dtype=np.float32))
            pos += int(gap * RATE)
        prev_seg = block["segment"]
        for text in block["lines"]:
            audio = speak(text, name, speed)
            lines.append({"t": round(pos / RATE, 2), "text": text, "segment": block["segment"], "story": block["story"]})
            parts.append(audio)
            pos += len(audio)
            parts.append(np.zeros(int(PAUSE_SENTENCE * RATE), dtype=np.float32))
            pos += int(PAUSE_SENTENCE * RATE)
    parts.append(np.zeros(int(2 * RATE), dtype=np.float32))
    pos += 2 * RATE
    wav = out_m4a.with_suffix(".wav")
    write_wav(wav, np.concatenate(parts))
    # AAC in mp4: browsers seek exactly, unlike MP3
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav), "-af", "loudnorm=I=-18:TP=-2",
                    "-ar", "44100", "-c:a", "aac", "-b:a", "80k", "-movflags", "+faststart", str(out_m4a)], check=True)
    wav.unlink(missing_ok=True)
    return pos / RATE, lines


VOICES = ["af_bella", "af_heart", "bf_emma", "am_michael", "bm_george"]
SAMPLE = ("Good evening, and welcome to Denoize FM. Here's a calm look at what's new in creative AI, "
          "from fresh ComfyUI workflows to the models everyone is trying this week.")


def voice_samples(cfg):
    """Short previews for the Studio's voice picker, made once and kept."""
    folder = DATA / "voices"
    folder.mkdir(parents=True, exist_ok=True)
    speed = float(cfg.get("voice", {}).get("speed", 0.92))
    for v in VOICES:
        out = folder / f"{v}.m4a"
        if out.exists():
            continue
        try:
            wav = folder / f"{v}.wav"
            write_wav(wav, speak(SAMPLE, v, speed))
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav), "-c:a", "aac", "-b:a", "64k",
                            "-movflags", "+faststart", str(out)], check=True)
            wav.unlink(missing_ok=True)
            log(f"  voice sample ready: {v}")
        except Exception as e:
            log(f"  couldn't make a sample for {v}: {e}")


# ------------------------------------------------------------------ bulletin

def due(cfg, force):
    if force:
        return True, "forced"
    tz = ZoneInfo(cfg.get("timezone", "UTC"))
    now = datetime.now(tz)
    q = cfg["schedule"].get("quiet_hours") or {}
    if q.get("from") and q.get("until"):
        f, u, t = q["from"], q["until"], now.strftime("%H:%M")
        quiet = (f <= t or t < u) if f > u else (f <= t < u)
        if quiet:
            return False, "quiet hours"
    index = load_json(DATA / "index.json", [])
    if not index:
        return True, "first bulletin"
    last = datetime.fromisoformat(index[0]["created"])
    hours = float(cfg["schedule"].get("bulletin_every_hours", 4))
    if datetime.now(timezone.utc) - last >= timedelta(hours=hours, minutes=-10):
        return True, "due"
    return False, f"next one about {hours:g}h after {last.astimezone(tz):%H:%M}"


def build_plan(cfg, script, sections, ep_dir, ep_id, seen):
    by_ref = {it["ref"]: it for s in sections for it in s["items"]}
    sec_by_id = {s["id"]: s for s in sections}
    segs, stories, plan, used = [], [], [], []
    plan.append({"segment": -1, "story": -1, "lines": sentences(script.get("intro", ""))})
    order = {s["id"]: i for i, s in enumerate(sections)}  # keep the running order from the Studio
    ordered = sorted(script.get("segments", []), key=lambda sg: order.get(sg.get("id"), 99))
    for seg in ordered:
        sec = sec_by_id.get(seg.get("id")) or next((s for s in sections if s["title"] == seg.get("title")), None)
        items = [s for s in seg.get("stories", []) if s.get("script")]
        if not sec or not items:
            continue
        si = len(segs)
        segs.append({"id": sec["id"], "title": sec["title"], "color": sec.get("color", "#F3EBDD"), "focus": sec.get("focus", "")})
        for st in items[: int(sec.get("stories", 3))]:
            item = by_ref.get(str(st.get("ref", "")).strip("[] "), {})
            n = len(stories)
            label = "repeat" if item.get("key") in seen else ("follow_up" if st.get("follow_up") else None)
            pic = find_picture(item, st.get("image_query", ""), cfg, ep_dir, n) if item else None
            if pic:
                pic["url"] = f"episodes/{ep_id}/{pic.pop('file')}"
            stories.append({"segment": si, "headline": item.get("title", ""), "takeaway": st.get("takeaway") or item.get("title", ""),
                            "summary": st.get("summary", ""), "source": item.get("source", ""), "link": item.get("link", ""),
                            "picture": pic, "label": label})
            if item.get("key"):
                used.append(item["key"])
            plan.append({"segment": si, "story": n, "lines": sentences(st["script"])})
    plan.append({"segment": len(segs), "story": -1, "lines": sentences(script.get("outro", ""))})
    return segs, stories, [b for b in plan if b["lines"]], used


def make_bulletin(force=False):
    cfg = load_json(CONFIG, None)
    ok, why = due(cfg, force)
    if not ok:
        log(f"No bulletin needed ({why}).")
        return False
    EPISODES.mkdir(parents=True, exist_ok=True)
    seen = {k: v for k, v in load_json(DATA / "seen.json", {}).items() if v > time.time() - 7 * 86400}
    index = load_json(DATA / "index.json", [])
    recent = [s["takeaway"] for ep in index[:2] for s in load_json(EPISODES / ep["id"] / "episode.json", {}).get("stories", [])]
    try:
        set_status("working", "Collecting today's stories")
        sections = gather(cfg, seen)
        if not any(s["items"] for s in sections):
            raise RuntimeError("No stories could be fetched from any feed.")
        set_status("working", "Writing the script")
        script = write_script(cfg, sections, recent)
        stamp = datetime.now(timezone.utc)
        ep_id = stamp.strftime("%Y%m%d-%H%M")
        ep_dir = EPISODES / ep_id
        ep_dir.mkdir(parents=True, exist_ok=True)
        set_status("working", "Finding pictures")
        segs, stories, plan, used = build_plan(cfg, script, sections, ep_dir, ep_id, seen)
        set_status("working", "Recording Bella")
        duration, lines = record(cfg, plan, ep_dir / "voice.m4a")
        for s in segs:
            s["start"] = next((l["t"] for l in lines if l["segment"] == segs.index(s)), 0)
        for n, st in enumerate(stories):
            st["start"] = next((l["t"] for l in lines if l["story"] == n), 0)
        local = stamp.astimezone(ZoneInfo(cfg.get("timezone", "UTC")))
        episode = {"id": ep_id, "created": stamp.isoformat(timespec="seconds"),
                   "title": f"{local:%A} {local:%-I %p}", "duration": round(duration, 2),
                   "audio": f"episodes/{ep_id}/voice.m4a", "segments": segs, "stories": stories, "lines": lines}
        save_json(ep_dir / "episode.json", episode)
        index.insert(0, {"id": ep_id, "created": episode["created"], "title": episode["title"],
                         "duration": episode["duration"], "stories": len(stories)})
        keep = int(cfg["schedule"].get("keep_episodes", 6))
        for old in index[keep:]:
            shutil.rmtree(EPISODES / old["id"], ignore_errors=True)
        save_json(DATA / "index.json", index[:keep])
        for k in used:
            seen[k] = time.time()
        save_json(DATA / "seen.json", seen)
        voice_samples(cfg)
        set_status("ready", f"{episode['title']} bulletin is ready: {len(stories)} stories, {round(duration / 60)} min")
        return True
    except Exception as e:
        if "ep_dir" in locals():
            shutil.rmtree(ep_dir, ignore_errors=True)
        set_status("error", f"Couldn't make a bulletin: {e}")
        raise


if __name__ == "__main__":
    if "--check" not in sys.argv and not shutil.which("ffmpeg"):
        sys.exit("ffmpeg is missing")
    force = "--force" in sys.argv or os.environ.get("FORCE") == "true"
    if "--check" in sys.argv:  # cheap test used by the workflow before installing anything
        ok, why = due(load_json(CONFIG, None), force)
        log(f"Bulletin due: {ok} ({why})")
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a") as fh:
                fh.write(f"due={'true' if ok else 'false'}\n")
        sys.exit(0)
    make_bulletin(force=force)
