/* Denoize FM background music, generated live in the browser.
   Four moods, no audio files, nothing to license. The voice is a separate
   track, so the mood, volume and on/off switch change instantly. */
(function () {
  var A = window.AudioContext || window.webkitAudioContext;

  function Music() {
    this.ctx = null; this.mood = null; this.bus = null; this.timer = null;
    this.volume = 0.35; this.on = true; this.ducked = false; this.duckOn = true;
  }

  Music.prototype.init = function () {
    if (this.ctx || !A) return;
    var c = this.ctx = new A();
    this.master = c.createGain(); this.master.gain.value = 0;
    this.duck = c.createGain(); this.duck.gain.value = 1;
    // a soft room: two feedback delays through a low-pass filter
    this.room = c.createGain(); this.room.gain.value = 0.3;
    var lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 2200;
    var d1 = c.createDelay(1), d2 = c.createDelay(1), f1 = c.createGain(), f2 = c.createGain();
    d1.delayTime.value = 0.37; d2.delayTime.value = 0.53; f1.gain.value = 0.42; f2.gain.value = 0.38;
    this.room.connect(lp); lp.connect(d1); lp.connect(d2);
    d1.connect(f1); f1.connect(d1); d2.connect(f2); f2.connect(d2);
    d1.connect(this.duck); d2.connect(this.duck);
    this.duck.connect(this.master); this.master.connect(c.destination);
  };

  Music.prototype.resume = function () { if (this.ctx && this.ctx.state === "suspended") this.ctx.resume(); };

  Music.prototype.apply = function (cfg) {
    cfg = cfg || {};
    this.on = cfg.on !== false;
    this.volume = typeof cfg.volume === "number" ? cfg.volume : 0.35;
    this.duckOn = cfg.duck !== false;
    if (!this.ctx) return;
    var mood = cfg.mood || "calm-pad";
    if (mood !== this.mood) this.start(mood);
    this.level();
  };

  Music.prototype.level = function () {
    if (!this.ctx) return;
    var target = this.on && !this.paused && !this.muted ? this.volume * 0.5 : 0;
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.6);
  };

  Music.prototype.setPaused = function (p) { this.paused = p; this.level(); };
  Music.prototype.setMuted = function (m) { this.muted = m; this.level(); };

  Music.prototype.setSpeaking = function (speaking) {
    if (!this.ctx) return;
    var want = speaking && this.duckOn;
    if (want === this.ducked) return;
    this.ducked = want;
    this.duck.gain.setTargetAtTime(want ? 0.45 : 1, this.ctx.currentTime, want ? 0.25 : 1.2);
  };

  Music.prototype.start = function (mood) {
    var c = this.ctx, old = this.bus;
    if (old) { old.gain.setTargetAtTime(0, c.currentTime, 1); setTimeout(function () { old.disconnect(); }, 5000); }
    clearInterval(this.timer);
    this.mood = mood;
    var bus = this.bus = c.createGain(); bus.gain.value = 0;
    bus.connect(this.duck); bus.connect(this.room);
    bus.gain.setTargetAtTime(1, c.currentTime + 0.5, 1.5);
    var self = this, next = c.currentTime + 0.3, step = 0;
    var parts = {
      "calm-pad": function (t) { if (step % 8 === 0) pad(c, bus, t, chord(step / 8), 9, 0.08, 900); return 1; },
      "ambient-piano": function (t) { if (Math.random() < 0.55) note(c, bus, t, pick(PENTA), 0.11); if (step % 16 === 0) pad(c, bus, t, chord(step / 16).slice(0, 2), 16, 0.035, 600); return 1.1; },
      "rain-keys": function (t) { if (step === 0) rain(c, bus); if (Math.random() < 0.35) note(c, bus, t, pick(PENTA), 0.08); return 1.3; },
      "lo-fi": function (t) {
        var beat = step % 8, bar = Math.floor(step / 8);
        if (beat === 0 && bar % 2 === 0) pad(c, bus, t, chord(bar / 2).map(function (f) { return f / 2; }), 6.6, 0.06, 700);
        if (beat === 0 || beat === 5) kick(c, bus, t);
        if (beat % 2 === 1) hat(c, bus, t);
        if (beat === 4) hat(c, bus, t, 0.05);
        return 60 / 72 / 2;
      }
    };
    var play = parts[mood] || parts["calm-pad"];
    function tick() { // schedule a little ahead of time so timing stays smooth
      while (next < c.currentTime + 1.5) { var len = play(next); next += len; step++; }
    }
    tick(); this.timer = setInterval(tick, 400);
  };

  // A minor colour: Am9, Fmaj7, Cmaj7, G6
  var CHORDS = [[220, 261.63, 329.63, 392, 493.88], [174.61, 220, 261.63, 329.63, 392], [130.81, 196, 246.94, 329.63, 392], [196, 246.94, 293.66, 329.63, 392]];
  var PENTA = [440, 523.25, 587.33, 659.25, 783.99, 880, 1046.5];
  function chord(i) { return CHORDS[Math.floor(i) % CHORDS.length]; }
  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }

  function pad(c, out, t, freqs, len, level, cutoff) {
    var lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = cutoff; lp.Q.value = 0.3;
    var g = c.createGain(); g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + len * 0.35); g.gain.linearRampToValueAtTime(level * 0.8, t + len * 0.7);
    g.gain.linearRampToValueAtTime(0, t + len + 2);
    lp.connect(g); g.connect(out);
    freqs.forEach(function (f, i) {
      [-4, 5].forEach(function (cents, j) {
        var o = c.createOscillator(); o.type = j ? "sine" : "triangle"; o.frequency.value = f; o.detune.value = cents + i;
        o.connect(lp); o.start(t); o.stop(t + len + 2.2);
      });
    });
  }

  function note(c, out, t, f, level) {
    var g = c.createGain(); g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0008, t + 3.2);
    g.connect(out);
    [[1, 1], [2, 0.22], [3, 0.07]].forEach(function (h) {
      var o = c.createOscillator(), hg = c.createGain(); o.type = "sine"; o.frequency.value = f * h[0]; hg.gain.value = h[1];
      o.connect(hg); hg.connect(g); o.start(t); o.stop(t + 3.3);
    });
  }

  var noiseBuf = null;
  function noise(c) {
    if (noiseBuf) return noiseBuf;
    noiseBuf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    var d = noiseBuf.getChannelData(0), b = 0;
    for (var i = 0; i < d.length; i++) { b = 0.97 * b + 0.03 * (Math.random() * 2 - 1); d[i] = b * 3 + (Math.random() * 2 - 1) * 0.15; }
    return noiseBuf;
  }
  function rain(c, out) {
    var s = c.createBufferSource(); s.buffer = noise(c); s.loop = true;
    var bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 1400; bp.Q.value = 0.5;
    var g = c.createGain(); g.gain.value = 0.16;
    s.connect(bp); bp.connect(g); g.connect(out); s.start();
  }
  function kick(c, out, t) {
    var o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    g.gain.setValueAtTime(0.22, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + 0.4);
  }
  function hat(c, out, t, level) {
    var s = c.createBufferSource(); s.buffer = noise(c);
    var hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 6500;
    var g = c.createGain(); g.gain.setValueAtTime(level || 0.025, t); g.gain.exponentialRampToValueAtTime(0.0005, t + 0.06);
    s.connect(hp); hp.connect(g); g.connect(out); s.start(t, Math.random()); s.stop(t + 0.08);
  }

  window.DenoizeMusic = Music;
})();
