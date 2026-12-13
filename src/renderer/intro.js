// Startup intro: plays the intro video (assets/intro.mp4) once per start unless turned off in Settings.
// Any button, key or click skips it. The video's own sound follows Settings > Interface sounds.
// (The earlier drawn SVG version is in the 0.2.3 source if it's ever wanted back.)
(function () {
  const el = document.getElementById('intro');
  if (!el) return;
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

  let done = false, started = false;
  function finish() {
    if (done) return;
    done = true;
    el.classList.add('gone');
    setTimeout(() => { try { video.pause(); } catch { /* gone */ } el.remove(); }, 500);
    window.Intro.active = false;
  }
  function start(sounds) {
    if (started || done) return;
    started = true;
    video.preload = 'auto';
    video.muted = !sounds;
    video.play().catch(() => { video.muted = true; video.play().catch(finish); });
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
  };
  setTimeout(() => start(true), 2500); // settings never arrived: play anyway
  setTimeout(finish, 30000);            // safety cap
  window.addEventListener('keydown', (e) => { if (!done) { e.preventDefault(); e.stopPropagation(); finish(); } }, true);
  window.addEventListener('mousedown', () => finish(), true);
})();
