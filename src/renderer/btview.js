// "Pair a Bluetooth device" in the quick menu: what the screen says and which rows it has, for a given state from
// the main process (src/main/bluetooth.js). Both quick menus use it: the see-through one over games (quick.js)
// and the one inside CouchDeck (app.js), so they always show the same thing. Each row has an act; the menu that
// draws it carries the act out.
(function (root) {
  const TITLE = 'Pair a Bluetooth device';
  const back = { key: 'back', label: 'Back', act: { type: 'back' } };

  // ui: what only the screen knows ({ forgetAsk: id } while asking "Forget this device?").
  function view(s, ui = {}) {
    const rows = [];
    if (!s || s.radio === null || s.radio === undefined) return { title: TITLE, note: 'Checking Bluetooth…', rows: [back] };
    if (s.radio === 'none') return { title: TITLE, note: 'This PC has no Bluetooth, or it is turned off in Device Manager.', rows: [back] };
    if (s.radio === 'error') return { title: TITLE, note: 'Bluetooth couldn\'t be started from Couch Deck on this PC. Report a bug includes the details.', rows: [back] };
    if (s.radio === 'turning') return { title: TITLE, note: 'Turning Bluetooth on…', rows: [back] };
    if (s.radio === 'off') return { title: TITLE, note: 'Bluetooth is off.', rows: [{ key: 'radio', label: 'Turn Bluetooth on', primary: true, act: { type: 'radioOn' } }, back] };

    const j = s.job;
    if (j) {
      const name = j.name || 'the device';
      switch (j.step) {
        case 'pairing':
          return { title: TITLE, note: `Pairing with ${name}… Keep it in pairing mode.`, rows: [{ key: 'cancel', label: 'Cancel', act: { type: 'cancel' } }] };
        case 'confirm':
          return { title: 'Check the code', note: `Does ${name} show ${j.pin}? (If it has no screen, choose Yes.)`, pin: j.pin, rows: [
            { key: 'yes', label: 'Yes, they match', primary: true, act: { type: 'confirm', yes: true } },
            { key: 'no', label: 'No, cancel', act: { type: 'confirm', yes: false } },
          ] };
        case 'display':
          return { title: 'Type the code', note: `Type ${j.pin} on ${name}, then press its Enter key.`, pin: j.pin, rows: [{ key: 'cancel', label: 'Cancel', act: { type: 'cancel' } }] };
        case 'paired': {
          const audio = j.kind === 'headphones' || j.kind === 'speaker' || j.kind === 'other';
          if (j.output && j.output.isDefault) return { title: TITLE, note: `${name} is paired. Sound already plays on it.`, rows: [{ key: 'done', label: 'Done', primary: true, act: { type: 'dismiss' } }] };
          if (j.output) return { title: TITLE, note: `${name} is paired.`, rows: [
            { key: 'output', label: `Play sound on ${j.output.name}`, primary: true, act: { type: 'output', id: j.output.id, name: j.output.name } },
            { key: 'done', label: 'Not now', act: { type: 'dismiss' } },
          ] };
          if (audio && j.waitingOutput) return { title: TITLE, note: `${name} is paired. Waiting for Windows to add it as a sound output…`, rows: [{ key: 'done', label: 'Done', act: { type: 'dismiss' } }] };
          return { title: TITLE, note: j.kind === 'controller' ? `${name} is paired and ready to play.` : `${name} is paired.`, rows: [{ key: 'done', label: 'Done', primary: true, act: { type: 'dismiss' } }] };
        }
        case 'failed':
          return { title: TITLE, note: j.message || `Couldn't pair ${name}.`, rows: [
            { key: 'again', label: 'Try again', primary: true, act: { type: 'pair', id: j.id } },
            { key: 'done', label: 'Back to the list', act: { type: 'dismiss' } },
          ] };
        case 'forgetting':
          return { title: TITLE, note: `Forgetting ${name}…`, rows: [{ key: 'wait', label: 'One moment…', act: { type: 'none' } }] };
        case 'info':
          return { title: TITLE, note: j.message || '', rows: [{ key: 'done', label: 'OK', primary: true, act: { type: 'dismiss' } }] };
        default: break;
      }
    }

    if (ui.forgetAsk) {
      const d = (s.paired || []).find((x) => x.id === ui.forgetAsk);
      if (d) return { title: `Forget ${d.name}?`, note: 'It won\'t connect any more until you pair it again. Turning it off and on doesn\'t need this.', rows: [
        { key: 'cancel', label: 'Cancel', act: { type: 'forgetCancel' } },
        { key: 'forget', label: `Forget ${d.name}`, danger: true, act: { type: 'forget', id: d.id } },
      ] };
    }

    const found = s.found || [];
    const paired = s.paired || [];
    for (const d of found) rows.push({ key: 'f:' + d.id, icon: d.icon, label: d.name, value: 'Pair', act: { type: 'pair', id: d.id } });
    for (const d of paired) rows.push({ key: 'p:' + d.id, icon: d.icon, label: d.name, value: d.connected ? 'Connected' : 'Paired', act: { type: 'forgetAsk', id: d.id } });
    rows.push(back);
    const note = found.length
      ? 'Pick your device to pair it. Still looking for more…'
      : 'Looking for devices… Put your controller, headphones or speaker in pairing mode. (Xbox controller: hold the small pair button on top until the logo flashes fast.)';
    return { title: TITLE, note, rows };
  }

  // B on the Bluetooth screen: one step back (the forget question, a finished or failed pairing, a pairing in
  // progress), and only from the list itself back to the quick menu ('leave').
  function backAct(s, ui = {}) {
    const j = s && s.job;
    if (j && ['pairing', 'confirm', 'display'].includes(j.step)) return { type: j.step === 'confirm' ? 'confirm' : 'cancel', yes: false };
    if (j && j.step === 'forgetting') return { type: 'none' };
    if (j) return { type: 'dismiss' };
    if (ui.forgetAsk) return { type: 'forgetCancel' };
    return { type: 'back' };
  }

  // Show the menu entry? Only with a Bluetooth adapter (on or off), or before CouchDeck has looked.
  // 'unknown': Extreme performance mode doesn't look before you open it.
  const available = (radio) => radio === 'on' || radio === 'off' || radio === 'turning' || radio === 'unknown';

  const api = { view, backAct, available, TITLE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BtView = api;
})(typeof window !== 'undefined' ? window : globalThis);
