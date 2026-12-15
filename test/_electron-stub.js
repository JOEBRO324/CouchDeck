// The main-process files require('electron'), which isn't installed for these tests: hand them a small stand-in.
// It is one shared object, so a test can change what it answers (require('./_electron-stub') returns it).
const Module = require('module');
const load = Module._load;
const electron = { app: { getPath: () => require('os').tmpdir(), isPackaged: false }, shell: {}, nativeImage: {} };
Module._load = function (request, ...rest) {
  if (request === 'electron') return electron;
  return load.call(this, request, ...rest);
};
module.exports = electron;
