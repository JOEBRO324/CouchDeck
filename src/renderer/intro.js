// Startup intro: plays the intro video (assets/intro.mp4) once per start unless turned off in Settings.
// Any button, key or click skips it. The video's own sound follows Settings > Interface sounds.
// (The earlier drawn SVG version is in the 0.2.3 source if it's ever wanted back.)
//
// The intro gets the PC to itself: on a small PC (an EliteDesk with integrated graphics, say) the game scan, the
// Windows helper and the ad blocker starting at the same moment used to eat the first half of the video. So:
//  - nothing else is drawn behind the video while it plays (body.intro-on hides the rest of the page),
//  - it starts only once the window is really on screen,
//  - the game scan waits (Intro.clear()) until the couch has faded out (the screen is black, then the CouchDeck
//    title fades in slowly: nothing that a busy PC can visibly stutter), or until the intro is skipped, turned off
//    or fails; the Windows helper and the ad blocker wait until Home is drawn,
//  - Home takes over while the title is up and the logo sound is still ringing; the sound plays on to its end
//    under Home instead of being cut off,
//  - if Home isn't drawn by then, the title stays on screen (a still copy of the frame) while the sound finishes,
//    and fades into Home as soon as it's drawn.
(function () {
  const el = document.getElementById('intro');
  if (!el) return;
  const CLEAR_AT = 6.9;    // seconds into the video: the couch has faded out; the title fades in from about 7.3 s
  const HANDOFF_AT = 9.5;  // the title is fully up and the logo sound (from about 7.5 s to 11 s) is still ringing
  const HOLD_MAX = 15000;  // never hold the title longer than this
  const FADE_MS = 450;     // matches #intro.gone in intro.css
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
  function remove() {
    try { video.pause(); } catch { /* gone */ }
    el.remove();
  }
  // Fades the intro into Home. letSoundFinish: the video keeps playing under Home until its sound ends (it's
  // see-through by then); otherwise (skipped, failed, cut short) it stops once the fade is done.
  function finish(letSoundFinish = false) {
    if (done) return;
    done = true;
    clearNow();
    clearTimeout(holdTimer);
    document.body.classList.remove('intro-on');
    el.classList.add('gone');
    window.Intro.active = false;
    if (letSoundFinish && !video.paused && !video.ended && !video.muted) {
      video.addEventListener('ended', remove, { once: true });
      setTimeout(remove, Math.max(FADE_MS + 50, ((video.duration || 12) - video.currentTime) * 1000 + 500)); // ended never came
    } else setTimeout(remove, FADE_MS + 50);
  }
  // Home isn't drawn yet at the hand-off: keep the title on screen as a still picture, and let the video (and its
  // sound) play on underneath to its end. If the frame can't be copied, hold the video itself, as before.
  function hold() {
    holding = true;
    holdTimer = setTimeout(() => finish(true), HOLD_MAX);
    try {
      const still = document.createElement('canvas');
      still.width = video.videoWidth;
      still.height = video.videoHeight;
      still.getContext('2d').drawImage(video, 0, 0);
      still.className = 'still';
      el.insertBefore(still, skip);
    } catch {
      video.pause();
    }
  }
  // Follows the video's own position, frame by frame where the browser can (timeupdate comes only 4 times a second).
  const rvfc = typeof video.requestVideoFrameCallback === 'function';
  function watch() {
    if (done || holding) return;
    const t = video.currentTime;
    if (t >= CLEAR_AT) clearNow();
    if (t >= HANDOFF_AT) {
      if (appReady) return finish(true);
      return hold();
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
    play().catch(() => { video.muted = true; play().catch(() => finish()); });
  }
  // Ended on its own: only before the hand-off (the hand-off came too late to see), or while the title is held a
  // little longer, the still picture stays up until Home is drawn.
  video.addEventListener('ended', () => { if (!holding) finish(); });
  video.addEventListener('error', () => finish());
  window.Intro = {
    active: true,
    skip: () => finish(),
    // Called once settings are known: turned off in Settings means it never shows.
    configure(enabled, sounds = true) {
      if (!enabled) { el.style.transition = 'none'; finish(); el.remove(); return; }
      start(sounds);
    },
    // Resolves when the heavy loading may start: the title is up, or the intro was skipped, is off or is gone.
    clear() { return clear; },
    // Home is drawn: a held title fades into it now (the sound plays on); a video still playing hands over to Home
    // when it reaches the title.
    loaded() {
      appReady = true;
      if (holding) finish(true);
    },
  };
  setTimeout(() => start(true), 2500); // settings never arrived: play anyway
  setTimeout(clearNow, 20000);          // loading never waits longer than this, whatever the video does
  setTimeout(() => finish(), 30000);   // safety cap
  window.addEventListener('keydown', (e) => { if (!done) { e.preventDefault(); e.stopPropagation(); finish(); } }, true);
  window.addEventListener('mousedown', () => finish(), true);
})();
