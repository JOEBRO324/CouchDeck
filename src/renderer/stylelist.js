// The looks in Settings > Style. Each id matches a :root[data-theme="..."] block in themes.css ("midnight" is the
// default look in styles.css). Shared by the launcher (window.CouchDeckStyles) and the main process and tests
// (require), so a saved style that no longer exists falls back to Midnight everywhere.
(function (root) {
  const STYLES = [
    { id: 'midnight', name: 'Midnight', desc: 'Blue and violet glow on dark (default)' },
    { id: 'glass', name: 'Glass', desc: 'Frosted panels floating over bright colour' },
    { id: 'mono', name: 'Monochrome', desc: 'Black, white and greys, sharp and minimal' },
    { id: 'paper', name: 'Paper', desc: 'Warm paper and ink, flat and calm' },
    { id: 'daylight', name: 'Daylight', desc: 'Light and airy, for bright rooms' },
    { id: 'sunset', name: 'Sunset', desc: 'Coral and pink with a glowing horizon' },
    { id: 'forest', name: 'Forest', desc: 'Moss and lime, leaf-shaped corners' },
    { id: 'ocean', name: 'Ocean', desc: 'Teal and blue with rolling waves' },
    { id: 'synthwave', name: 'Synthwave', desc: 'Neon grid and a striped sun' },
    { id: 'arcade', name: 'Neon Arcade', desc: 'Everything glows, pulsing highlights' },
    { id: 'crimson', name: 'Crimson', desc: 'Red and amber, cut corners, embers' },
    { id: 'crt', name: 'Retro CRT', desc: 'Amber screen with scanlines and flicker' },
    { id: 'terminal', name: 'Terminal', desc: 'Green phosphor, monospace' },
  ];
  const DEFAULT = 'midnight';
  const isStyle = (id) => typeof id === 'string' && STYLES.some((s) => s.id === id);
  const api = { STYLES, DEFAULT, isStyle, valid: (id) => (isStyle(id) ? id : DEFAULT) };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CouchDeckStyles = api;
})(typeof window !== 'undefined' ? window : globalThis);
