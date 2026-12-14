// Tiny synthesized UI sounds (no audio files, near-zero CPU). Muted from Settings.
(function () {
  let ctx = null;
  let enabled = true;
  const TONES = {
    move: [880, 0.025, 0.05, 'sine'],
    select: [660, 0.06, 0.09, 'triangle', 990],
    back: [520, 0.05, 0.07, 'triangle', 390],
    tab: [740, 0.04, 0.06, 'sine', 880],
    key: [1200, 0.018, 0.03, 'sine'],
    error: [220, 0.08, 0.12, 'square', 180],
    launch: [440, 0.25, 0.1, 'triangle', 880],
  };
  // An open audio context keeps an audio thread running even in silence, so it is paused a few seconds after the
  // last sound and woken up again by the next one.
  let restTimer = null;
  function rest() {
    clearTimeout(restTimer);
    restTimer = setTimeout(() => { if (ctx && ctx.state === 'running') ctx.suspend().catch(() => {}); }, 4000);
  }
  function play(name) {
    if (!enabled) return;
    const t = TONES[name];
    if (!t) return;
    try {
      ctx = ctx || new AudioContext({ latencyHint: 'interactive' });
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      rest();
      const [f, dur, vol, type, f2] = t;
      const o = ctx.createOscillator(), g = ctx.createGain();
      const now = ctx.currentTime;
      o.type = type;
      o.frequency.setValueAtTime(f, now);
      if (f2) o.frequency.exponentialRampToValueAtTime(f2, now + dur);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(vol, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      o.connect(g).connect(ctx.destination);
      o.start(now);
      o.stop(now + dur + 0.02);
    } catch { /* audio unavailable */ }
  }
  window.Sound = { play, set enabled(v) { enabled = v; }, get enabled() { return enabled; } };
})();
