/* Denoize FM TV player (design v1.0). */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var voice = $("voice"), music = new window.DenoizeMusic();
  var cfg = {}, index = [], ep = null, played = {}, shownLine = -2, shownStory = -2, bumperSeg = -1;
  var started = false, cache = {}, mode = "playing";

  /* ---------- data ---------- */
  function get(url) { return fetch(url + (url.indexOf("?") < 0 ? "?" : "&") + "t=" + Date.now()).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }); }
  function loadConfig() { return get("config.json").then(function (c) { cfg = c; music.apply(cfg.music); }).catch(function () {}); }
  function loadIndex() { return get("index.json").then(function (i) { index = i || []; }).catch(function () { index = []; }); }
  function loadEpisode(id) { return cache[id] ? Promise.resolve(cache[id]) : get("episodes/" + id + "/episode.json").then(function (e) { cache[id] = e; return e; }); }
  function status() { return get("status.json").catch(function () { return null; }); }

  function newest() { return index.length && !played[index[0].id] ? index[0] : null; } // only the latest bulletin plays by itself

  function play(entry, from) {
    if (!entry) return index.length ? enterBetween() : waitForFirst();
    leaveBetween();
    return loadEpisode(entry.id).then(function (e) {
      ep = e; played[e.id] = true; shownLine = -2; shownStory = -2; bumperSeg = -1;
      $("stack").innerHTML = "";
      drawTabs(); drawProgress();
      voice.src = e.audio;
      if (from) voice.addEventListener("loadedmetadata", function once() { voice.removeEventListener("loadedmetadata", once); voice.currentTime = from; });
      voice.play().catch(function () {});
    });
  }

  function waitForFirst() {
    status().then(function (s) {
      setStory({ kicker: "Getting the first bulletin ready", takeaway: "Tuning in", summary: s ? s.message : "Run the Station workflow on GitHub to make the first bulletin." });
    });
  }

  /* ---------- drawing ---------- */
  function seg(i) { return (ep && ep.segments[i]) || null; }
  function setSegColor(i) {
    var s = seg(i), c = s ? s.color : "#F3EBDD";
    document.documentElement.style.setProperty("--seg", c);
  }

  function drawTabs() {
    var nav = $("tabs"); nav.innerHTML = "";
    ep.segments.forEach(function (s, i) {
      var t = document.createElement("span"); t.className = "tab"; t.id = "tab" + i;
      var dot = document.createElement("i"); dot.style.background = s.color;
      t.appendChild(dot); t.appendChild(document.createTextNode(s.title)); nav.appendChild(t);
    });
  }
  function setTab(i) {
    ep.segments.forEach(function (s, n) {
      var t = $("tab" + n); if (!t) return;
      var on = n === i; t.className = "tab" + (on ? " on" : ""); t.style.background = on ? s.color : "";
    });
  }

  function bounds() { // where each segment starts and ends on the timeline (bumper gap included)
    var segs = ep.segments, out = [];
    for (var i = 0; i < segs.length; i++) {
      var a = Math.max(0, segs[i].start - 3), b = i + 1 < segs.length ? Math.max(0, segs[i + 1].start - 3) : ep.duration;
      out.push([i === 0 ? 0 : a, b]);
    }
    return out;
  }
  function drawProgress() {
    var p = $("progress"); p.innerHTML = "";
    bounds().forEach(function (b, i) {
      var d = document.createElement("div"), f = document.createElement("span");
      d.style.flex = String(Math.max(1, b[1] - b[0])); f.style.background = ep.segments[i].color; f.id = "fill" + i;
      d.appendChild(f); p.appendChild(d);
    });
  }
  function updateProgress(t) {
    bounds().forEach(function (b, i) {
      var f = $("fill" + i); if (!f) return;
      f.style.width = Math.max(0, Math.min(100, (t - b[0]) / (b[1] - b[0]) * 100)) + "%";
    });
  }

  var FOLLOW_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/></svg>';

  function setStory(o) {
    var box = $("story"); box.className = "story out";
    setTimeout(function () {
      var k = $("kicker"); k.innerHTML = "";
      var a = document.createElement("span"); a.textContent = o.kicker || ""; k.appendChild(a);
      if (o.note) { var n = document.createElement("span"); n.className = "note"; n.innerHTML = FOLLOW_ICON; n.appendChild(document.createTextNode(o.note)); n.firstChild.style.color = "var(--seg)"; k.appendChild(n); }
      var tk = $("takeaway"); tk.textContent = o.takeaway || ""; tk.className = "takeaway display" + ((o.takeaway || "").length > 34 ? " long" : "");
      $("summary").textContent = o.summary || "";
      box.className = "story";
    }, 400);
  }

  function storyText(i) {
    var st = ep.stories[i], s = seg(st.segment), inSeg = ep.stories.filter(function (x) { return x.segment === st.segment; });
    var pos = inSeg.indexOf(st) + 1;
    var note = st.label === "follow_up" ? "Follow-up to an earlier story" : st.label === "repeat" ? "Heard earlier, still worth a listen" : "";
    return { kicker: "Story " + pos + " of " + inSeg.length, note: note, takeaway: st.takeaway, summary: st.summary, seg: s };
  }

  function poster(words, color, sticker) {
    var p = document.createElement("div"); p.className = "poster anton"; p.style.background = color;
    var w = document.createElement("div"); w.className = "words";
    var parts = (words || "Denoize FM").split(/\s+/), a = parts.slice(0, Math.ceil(parts.length / 2)).join(" "), b = parts.slice(Math.ceil(parts.length / 2)).join(" ") || a;
    [[a + " " + a, "faint"], [a, ""], [b, "hi"], [b + " " + b, "faint"]].forEach(function (r, i) {
      var d = document.createElement("div"); d.textContent = r[0]; d.style.paddingLeft = [0, 6, 14, 0][i] + "rem";
      if (r[1] === "faint") d.className = "faint"; if (r[1] === "hi") d.style.color = "#F3EBDD";
      w.appendChild(d);
    });
    p.appendChild(w);
    var s = document.createElement("div"); s.className = "sticker anton"; s.innerHTML = sticker || "DENOIZE<br>FM"; p.appendChild(s);
    return p;
  }

  function pushCard(el, credit) {
    var stack = $("stack"), cards = Array.prototype.slice.call(stack.querySelectorAll(".card"));
    cards.forEach(function (c, n) {
      var depth = cards.length - n;
      c.className = "card " + (depth === 1 ? "back1" : depth === 2 ? "back2" : "gone");
      var v = c.querySelector("video"); if (v) v.pause();
      if (depth > 2) setTimeout(function () { c.remove(); }, 1200);
    });
    var card = document.createElement("div"); card.className = "card enter";
    card.appendChild(el);
    if (credit) { var cr = document.createElement("div"); cr.className = "credit"; cr.textContent = credit; card.appendChild(cr); }
    stack.appendChild(card);
    requestAnimationFrame(function () { requestAnimationFrame(function () { card.className = "card"; }); });
  }

  function showPicture(i) {
    var st = ep.stories[i], s = seg(st.segment), pic = st.picture;
    if (pic && pic.kind === "video") {
      var v = document.createElement("video"); v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true; v.src = pic.url;
      v.onerror = function () { v.replaceWith(poster(st.takeaway, s.color)); };
      pushCard(v, pic.credit); v.play().catch(function () {});
    } else if (pic) {
      var img = new Image(); img.alt = ""; img.className = "zoom"; img.src = pic.url;
      img.onerror = function () { img.replaceWith(poster(st.takeaway, s.color)); };
      pushCard(img, pic.credit);
    } else pushCard(poster(st.takeaway, s.color));
  }

  function lineAt(t) {
    var L = ep.lines, k = -1;
    for (var i = 0; i < L.length; i++) { if (t >= L[i].t - 0.1) k = i; else break; }
    return k;
  }

  function render() {
    if (!ep) return;
    var t = voice.currentTime, k = lineAt(t), L = ep.lines, cur = L[k];
    updateProgress(t);
    music.setSpeaking(!!cur && t < cur.t + estimate(cur) && !voice.paused);
    // bumper: during the 3 s gap before each segment
    var b = -1;
    if (cfg.screen === undefined || cfg.screen.bumpers !== false) {
      ep.segments.forEach(function (s, i) { if (t >= s.start - 3 && t < s.start - 0.2) b = i; });
    }
    if (b !== bumperSeg) showBumper(b);
    if (k === shownLine) return;
    shownLine = k;
    var segIdx = cur ? cur.segment : -1;
    setSegColor(segIdx >= 0 && segIdx < ep.segments.length ? segIdx : -1);
    setTab(segIdx);
    // subtitle: the sentence being spoken, then the next one faded
    var sub = $("subtitle"); sub.innerHTML = "";
    if (cur && (!cfg.screen || cfg.screen.subtitle !== false)) {
      var bb = document.createElement("b"); bb.textContent = cur.text; sub.appendChild(bb);
      var nx = L[k + 1]; if (nx && nx.story === cur.story) sub.appendChild(document.createTextNode(" " + nx.text));
    }
    var story = cur ? cur.story : -1;
    if (story !== shownStory) {
      shownStory = story;
      if (story >= 0) { setStory(storyText(story)); showPicture(story); }
      else if (!cur || cur.segment < 0) {
        setStory({ kicker: ep.title + " bulletin", takeaway: (cfg.tagline || "Creative AI news, minus the noise").replace(/\.$/, ""),
                   summary: ep.stories.length + " stories from " + ep.segments.map(function (s) { return s.title; }).join(", ").replace(/, ([^,]*)$/, " and $1") + "." });
        if (!$("stack").children.length) pushCard(poster("Denoize FM", "#F3EBDD", "ON<br>AIR"));
      } else {
        var hours = cfg.schedule ? cfg.schedule.bulletin_every_hours : 4;
        setStory({ kicker: "That was the " + ep.title + " bulletin", takeaway: "Until next time", summary: "A new bulletin arrives in about " + hours + " hours. Until then you can catch up on stories you missed." });
      }
    }
  }
  function estimate(line) { return line.text.length / 14; } // rough speaking time in seconds

  function showBumper(i) {
    bumperSeg = i;
    var el = $("bumper");
    if (i < 0) { el.className = "bumper"; return; }
    var s = ep.segments[i];
    el.style.setProperty("--seg", s.color);
    $("bGhost").textContent = s.title + " " + s.title;
    var words = s.title.split(" "); $("bName").innerHTML = "";
    words.forEach(function (w) { var sp = document.createElement("span"); sp.textContent = w; sp.style.display = "block"; $("bName").appendChild(sp); });
    $("bFocus").textContent = s.focus || "";
    $("bNum").textContent = ("0" + (i + 1)).slice(-2);
    el.className = "bumper show";
  }

  /* ---------- pause screen ---------- */
  function notesUrl() {
    var base = location.href.replace(/[^/]*([?#].*)?$/, "");
    var story = shownStory >= 0 ? shownStory : 0;
    return base + "notes.html?ep=" + encodeURIComponent(ep ? ep.id : "") + "#story-" + story;
  }
  function showPaused(on) {
    $("paused").className = "paused" + (on ? " show" : "");
    music.setPaused(on);
    if (!on || !ep) return;
    var st = ep.stories[shownStory], s = st ? seg(st.segment) : null;
    var q = $("qSeg"); q.innerHTML = "";
    if (s) { var dot = document.createElement("i"); dot.style.background = s.color; q.appendChild(dot); q.appendChild(document.createTextNode(s.title + ", " + storyText(shownStory).kicker.toLowerCase())); }
    $("qText").textContent = st ? "Opens on your phone at “" + st.takeaway + "” with the link to read more. Every story from this bulletin is there too."
                                : "Opens this bulletin's stories on your phone, each with a link to read more.";
    var box = $("qr"); box.innerHTML = "";
    try {
      var qr = window.qrcode(0, "M"); qr.addData(notesUrl()); qr.make();
      var img = new Image(); img.alt = "QR code for the show notes"; img.src = qr.createDataURL(8, 0); box.appendChild(img);
    } catch (e) { box.textContent = notesUrl(); }
  }

  /* ---------- moving around ---------- */
  function storyStarts() { return ep.stories.map(function (s) { return s.start; }); }
  function jumpStory(dir) {
    if (!ep) return;
    var t = voice.currentTime, starts = [0].concat(storyStarts()), i = 0;
    for (var k = 0; k < starts.length; k++) if (t >= starts[k] - 0.3) i = k;
    if (dir < 0) voice.currentTime = (t - starts[i] > 4 || i === 0) ? starts[i] : starts[i - 1];
    else if (i + 1 < starts.length) voice.currentTime = starts[i + 1];
    else return endEpisode();
    toast(dir < 0 ? "Previous story" : "Next story");
  }
  function jumpLine(dir) {
    if (!ep) return;
    var k = Math.max(0, lineAt(voice.currentTime)), L = ep.lines, n = Math.max(0, Math.min(L.length - 1, k + dir));
    if (dir < 0 && voice.currentTime - L[k].t > 2) n = k;
    voice.currentTime = L[n].t;
    toast(dir < 0 ? "Back one sentence" : "Forward one sentence");
  }
  function endEpisode() { loadIndex().then(function () { var n = newest(); if (n) play(n); else enterBetween(); }); }

  var toastTimer;
  function toast(msg) { var el = $("toast"); el.textContent = msg; el.className = "toast show"; clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.className = "toast"; }, 1500); }

  /* ---------- remote control ---------- */
  var buttons = [$("prevBtn"), $("playBtn"), $("nextBtn")], hideTimer;
  function showControls() {
    $("controls").className = "controls show";
    if (buttons.indexOf(document.activeElement) < 0) $("playBtn").focus();
    clearTimeout(hideTimer);
    hideTimer = setTimeout(function () { if (!voice.paused) { $("controls").className = "controls"; document.activeElement.blur(); } }, 6000);
  }
  function togglePlay() { if (!ep) return; if (voice.paused) voice.play(); else voice.pause(); }
  $("playBtn").onclick = togglePlay;
  $("prevBtn").onclick = function () { jumpStory(-1); };
  $("nextBtn").onclick = function () { jumpStory(1); };

  document.addEventListener("keydown", function (e) {
    var k = e.key, c = e.keyCode;
    if (!started) { if (k === "Enter" || c === 13 || c === 179 || k === " ") { e.preventDefault(); $("tuneBtn").click(); } return; }
    if (mode === "between") { betweenKey(e); return; }
    if (k === "MediaPlayPause" || c === 179 || k === " ") { e.preventDefault(); togglePlay(); return; }
    if (k === "MediaFastForward" || k === "MediaTrackNext" || c === 228) { jumpStory(1); return; }
    if (k === "MediaRewind" || k === "MediaTrackPrevious" || c === 227) { jumpStory(-1); return; }
    if (k === "ArrowUp") { e.preventDefault(); jumpLine(-1); return; }
    if (k === "ArrowDown") { e.preventDefault(); jumpLine(1); return; }
    var shown = $("controls").className.indexOf("show") >= 0;
    showControls();
    if (!shown) { e.preventDefault(); return; }       // the first press only wakes the controls
    var i = buttons.indexOf(document.activeElement);
    if (k === "ArrowRight") { e.preventDefault(); buttons[(i + 1) % buttons.length].focus(); }
    if (k === "ArrowLeft") { e.preventDefault(); buttons[(i + buttons.length - 1) % buttons.length].focus(); }
  });
  document.addEventListener("mousemove", function () { if (started) showControls(); });

  voice.addEventListener("timeupdate", render);
  voice.addEventListener("seeked", render);
  voice.addEventListener("play", function () { document.body.classList.add("playing"); $("playBtn").textContent = "Pause"; $("onairText").textContent = "On air"; showPaused(false); music.resume(); });
  voice.addEventListener("pause", function () {
    if (voice.ended) return;
    document.body.classList.remove("playing"); $("playBtn").textContent = "Play"; $("onairText").textContent = "Paused";
    showPaused(true); showControls();
  });
  voice.addEventListener("ended", endEpisode);
  voice.addEventListener("error", function () { setTimeout(endEpisode, 4000); });

  /* ---------- between bulletins ---------- */
  function musicBetween() {
    var saved = null; try { saved = localStorage.getItem("denoize.betweenMusic"); } catch (e) {}
    if (saved) return saved === "on";
    return !(cfg.music && cfg.music.between === false);
  }
  function drawMusicBtn() {
    var on = musicBetween(), b = $("musicBtn");
    b.className = "musicbtn" + (on ? " on" : ""); b.lastChild.textContent = on ? "Music on" : "Music off";
    if (mode === "between") music.setMuted(!on);
  }
  $("musicBtn").onclick = function () {
    try { localStorage.setItem("denoize.betweenMusic", musicBetween() ? "off" : "on"); } catch (e) {}
    drawMusicBtn(); toast(musicBetween() ? "Music on between bulletins" : "Music off between bulletins");
  };

  function setNextAt() {
    if (!index.length) return;
    var hours = cfg.schedule ? cfg.schedule.bulletin_every_hours : 4, q = cfg.schedule ? cfg.schedule.quiet_hours : null;
    var next = new Date(new Date(index[0].created).getTime() + hours * 3600000);
    next.setMinutes(0, 0, 0); next = new Date(next.getTime() + 3600000 + 17 * 60000); // hourly check at :07, ~10 min to make
    if (q && q.from && q.until) {
      var hm = function (d) { return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2); };
      var t = hm(next), quiet = q.from > q.until ? (t >= q.from || t < q.until) : (t >= q.from && t < q.until);
      if (quiet) { var u = q.until.split(":"); if (t >= q.from) next.setDate(next.getDate() + 1); next.setHours(+u[0], +u[1] + 17, 0, 0); }
    }
    var txt = next.getTime() < Date.now() + 5 * 60000 ? "Next bulletin any minute now"
            : "Next bulletin around " + next.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    $("nextAt").textContent = txt;
  }

  function storyCard(e, st, n) {
    var s = e.segments[st.segment] || { color: "#F3EBDD", title: "" };
    var b = document.createElement("button"); b.className = "scard"; b.style.setProperty("--c", s.color);
    var pic = document.createElement("div"); pic.className = "pic";
    if (st.picture && st.picture.kind === "image") { var im = new Image(); im.alt = ""; im.loading = "lazy"; im.src = st.picture.url; pic.appendChild(im); }
    else if (st.picture) { var v = document.createElement("video"); v.muted = true; v.loop = true; v.playsInline = true; v.preload = "metadata"; v.src = st.picture.url + "#t=0.5"; pic.appendChild(v);
      b.addEventListener("focus", function () { v.play().catch(function () {}); }); b.addEventListener("blur", function () { v.pause(); }); }
    else pic.appendChild(poster(st.takeaway, s.color));
    var txt = document.createElement("div"); txt.className = "txt";
    var sg = document.createElement("div"); sg.className = "seg"; sg.appendChild(document.createElement("i")); sg.appendChild(document.createTextNode(s.title));
    var t = document.createElement("b"); t.textContent = st.takeaway;
    var p = document.createElement("p"); p.textContent = st.summary;
    txt.appendChild(sg); txt.appendChild(t); txt.appendChild(p);
    b.appendChild(pic); b.appendChild(txt);
    b.onclick = function () { play({ id: e.id }, Math.max(0, st.start - 0.3)); };
    return b;
  }

  function enterBetween() {
    mode = "between"; ep = null;
    document.body.classList.remove("playing");
    showBumper(-1); $("paused").className = "paused"; $("controls").className = "controls";
    $("between").className = "between show";
    drawMusicBtn(); setNextAt();
    var rows = $("rows"); rows.innerHTML = "";
    Promise.all(index.slice(0, 3).map(function (x) { return loadEpisode(x.id).catch(function () { return null; }); })).then(function (eps) {
      eps.forEach(function (e) {
        if (!e) return;
        var row = document.createElement("section"); row.className = "row";
        var h = document.createElement("h2"); h.className = "display"; h.textContent = e.title + " bulletin";
        var sp = document.createElement("span"); sp.textContent = e.stories.length + " stories, " + Math.round(e.duration / 60) + " minutes"; h.appendChild(sp);
        var tr = document.createElement("div"); tr.className = "track";
        e.stories.forEach(function (st, n) { tr.appendChild(storyCard(e, st, n)); });
        row.appendChild(h); row.appendChild(tr); rows.appendChild(row);
      });
      var first = rows.querySelector(".scard"); (first || $("musicBtn")).focus();
    });
  }
  function leaveBetween() { if (mode !== "between") return; mode = "playing"; $("between").className = "between"; music.setMuted(false); }

  function betweenKey(e) {
    var k = e.key, c = e.keyCode;
    if (k === "MediaPlayPause" || c === 179 || k === " ") { e.preventDefault(); $("musicBtn").click(); return; }
    var tracks = Array.prototype.slice.call(document.querySelectorAll("#rows .track"));
    var grid = [[$("musicBtn")]].concat(tracks.map(function (t) { return Array.prototype.slice.call(t.children); }));
    var r = 0, col = 0;
    grid.forEach(function (row, i) { var j = row.indexOf(document.activeElement); if (j >= 0) { r = i; col = j; } });
    var nr = r, nc = col;
    if (k === "ArrowRight") nc = col + 1; else if (k === "ArrowLeft") nc = col - 1;
    else if (k === "ArrowDown") nr = r + 1; else if (k === "ArrowUp") nr = r - 1; else return;
    e.preventDefault();
    if (nr < 0 || nr >= grid.length) return;
    nc = Math.max(0, Math.min(grid[nr].length - 1, nr !== r ? Math.min(col, grid[nr].length - 1) : nc));
    var el = grid[nr][nc]; el.focus();
    if (el.classList.contains("scard")) el.scrollIntoView({ block: "nearest", inline: "center" });
    if (nr !== r && nr > 0) { var row = el.closest(".row"); if (row) row.scrollIntoView({ block: "nearest" }); }
  }

  /* ---------- start ---------- */
  function tick() { var t = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); $("clock").textContent = t; $("clock2").textContent = t; }
  setInterval(tick, 10000); tick();

  $("tuneBtn").onclick = function () {
    started = true; $("tune").className = "tune hidden";
    music.init(); music.apply(cfg.music); music.resume();
    var n = newest() || index[0]; play(n);
  };

  // keep up to date: new bulletins, and settings changed in the Studio
  setInterval(function () {
    loadConfig(); loadIndex().then(function () {
      if (!started) return;
      if (mode === "between" && newest()) play(newest());          // a new bulletin is ready
      else if (mode === "between") setNextAt();
      else if (!ep && index.length) play(index[0]);
    });
  }, 60000);

  loadConfig().then(loadIndex).then(function () {
    $("tuneBtn").focus();
    if (!index.length) status().then(function (s) { $("tuneText").textContent = s ? s.message : "No bulletin yet."; });
  });
})();
