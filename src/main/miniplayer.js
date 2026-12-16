// Where the mini player sits and how big it is. The mini player is the web tab itself, shrunk into the
// bottom-right corner with only its video showing (see "mini player" in main.js and tab-preload.js).
//
// Chromium's own picture-in-picture window, which CouchDeck used before 0.4.16, opens at 20% of the screen's
// width. 0.4.16 gave it 25% more area (22.4% of the width), and 0.4.18 another 25% on top of that: each time each
// side grows by sqrt(1.25), so now 0.2 * 1.25 = 25% of the width, about 56% more area than the old window.
const WIDTH_SHARE = 0.2 * 1.25;

// Size and spot inside the launcher window (content size in DIPs), for a video with this width / height ratio.
// The launcher's sizes are in rem: 1rem = min(width / 120, height / 67.5), and its button hints bar along the
// bottom is 3.6rem high, so the player sits just above it and keeps the hints readable. While a launcher pop-up is
// open (the on-screen keyboard, a menu) it moves to the top-right corner instead, under the top bar, so it doesn't
// cover the keyboard's Go key or a menu.
function miniBox(contentWidth, contentHeight, aspect, { top = false } = {}) {
  const w = Math.max(1, contentWidth), h = Math.max(1, contentHeight);
  const rem = Math.min(w / 120, h / 67.5);
  const ratio = Number.isFinite(aspect) && aspect > 0 ? Math.min(2.4, Math.max(1, aspect)) : 16 / 9;
  let width = Math.max(240, Math.round(w * WIDTH_SHARE));
  let height = Math.round(width / ratio);
  // Never taller than 40% of the window (a very small window, or a square video).
  const maxH = Math.round(h * 0.4);
  if (height > maxH) { height = maxH; width = Math.round(height * ratio); }
  width = Math.min(width, w);
  const x = Math.max(0, Math.round(w - width - 1.6 * rem));
  const y = Math.max(0, top ? Math.round(5 * rem) : Math.round(h - height - 4.4 * rem));
  return { x, y, width, height };
}

// The mini player's box as seen from a page shown at `view` (both in window DIPs): what the page's controller
// cursor needs to tell when it is over the mini player. Null when there is no mini player.
function boxInView(box, view) {
  if (!box || !view) return null;
  return { x: box.x - view.x, y: box.y - view.y, w: box.width, h: box.height };
}

// Is a link something R3 may open in a new tab? Only ordinary web pages (no javascript:, file:, data: ...).
function openableLink(url) {
  if (typeof url !== 'string' || url.length > 8192) return false;
  try { const u = new URL(url); return u.protocol === 'https:' || u.protocol === 'http:'; } catch { return false; }
}

module.exports = { WIDTH_SHARE, miniBox, boxInView, openableLink };
