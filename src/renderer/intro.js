// Startup intro: plays the intro video (assets/intro.mp4) once per start unless turned off in Settings.
// Any button, key or click skips it. The video's own sound follows Settings > Interface sounds.
// (The earlier drawn SVG version is in the 0.2.3 source if it's ever wanted back.)
//
// The intro gets the PC to itself: on a small PC (an EliteDesk with integrated graphics, say) the game scan, the
// Windows helper and the ad blocker starting at the same moment used to eat the first half of the video. So:
//  - nothing else is drawn behind the video while it plays (body.intro-on hides the rest of the page),
//  - it starts only once the window is really on screen,
//  - the heavy loading waits (Intro.clear()) until the CouchDeck title is up, a still picture that a busy PC can't
//    visibly stutter, or until the intro is skipped, turned off or fails,
//  - if loading isn't finished when the title is fully shown, the video holds on the title until Home is ready
//    (Intro.loaded()), then fades straight into Home.
(function () {
  const el = document.getElementById('intro');
  if (!el) return;
  const TITLE_AT = 9.0;   // seconds into the video: the couch has faded out and the CouchDeck title is up
  const HOLD_AT = 9.8;    // still loading here: hold on the title (the video fades it to black from about 10 s)
  const HOLD_MAX = 15000; // never hold the title longer than this
  document.body.classList.add('intro-on');
  const video = document.createElement('video');
  video.src = 'assets/intro.mp4';
  video.preload = 'none'; // nothing is read or decoded until it really plays (it never does when turned off)
  video.playsInline = true;
  video.muted = true; // until settings say otherwise
  el.appendChild(video);
  const skip = document.createElement('div');
  skip.className = 'skip';
  skip.textContent = 'Press any button to skip';
  el.appendChild(skip);

  let done = false, started = false, appReady = false, holding = false, holdTimer = null;
  let clearNow;
  const clear = new Promise((r) => { clearNow = r; });
  function finish() {
    if (done) return;
    done = true;
    clearNow();
    clearTimeout(holdTimer);
    document.body.classList.remove('intro-on');
    el.classList.add('gone');
    setTimeout(() => { try { video.pause(); } catch { /* gone */ } el.remove(); }, 500);
    window.Intro.active = false;
  }
  // Follows the video's own position, frame by frame where the browser can (timeupdate comes only 4 times a second).
  const rvfc = typeof video.requestVideoFrameCallback === 'function';
  function watch() {
    if (done) return;
    const t = video.currentTime;
    if (t >= TITLE_AT) clearNow();
    if (t >= HOLD_AT && !appReady && !holding) {
      holding = true;
      video.pause();
      holdTimer = setTimeout(finish, HOLD_MAX);
      return;
    }
    if (rvfc) video.requestVideoFrameCallback(watch);
  }
  video.addEventListener('timeupdate', () => { if (!rvfc) watch(); });
  // The window is made with show:false: wait until it's on screen (and has painted twice) before playing, so the
  // start of the video isn't spent behind a window that isn't there yet.
  function onScreen() {
    return new Promise((resolve) => {
      let ok = false;
      const go = () => { if (ok) return; ok = true; requestAnimationFrame(() => requestAnimationFrame(resolve)); };
      if (document.visibilityState === 'visible') return go();
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') go(); });
      setTimeout(go, 1500); // never told: play anyway
    });
  }
  function play() {
    return video.play().then(() => { if (rvfc) video.requestVideoFrameCallback(watch); });
  }
  async function start(sounds) {
    if (started || done) return;
    started = true;
    video.preload = 'auto';
    video.muted = !sounds;
    await onScreen();
    if (done) return;
    play().catch(() => { video.muted = true; play().catch(finish); });
  }
  video.addEventListener('ended', finish);
  video.addEventListener('error', finish);
  window.Intro = {
    active: true,
    skip: finish,
    // Called once settings are known: turned off in Settings means it never shows.
    configure(enabled, sounds = true) {
      if (!enabled) { el.style.transition = 'none'; finish(); el.remove(); return; }
      start(sounds);
    },
    // Resolves when the heavy loading may start: the title is up, or the intro was skipped, is off or is gone.
    clear() { return clear; },
    // Home is drawn: a held title fades into it now; a video still playing just ends as usual.
    loaded() {
      appReady = true;
      if (holding) finish();
    },
  };
  setTimeout(() => start(true), 2500); // settings never arrived: play anyway
  setTimeout(clearNow, 20000);          // loading never waits longer than this, whatever the video does
  setTimeout(finish, 30000);            // safety cap
  window.addEventListener('keydown', (e) => { if (!done) { e.preventDefault(); e.stopPropagation(); finish(); } }, true);
  window.addEventListener('mousedown', () => finish(), true);
})();
