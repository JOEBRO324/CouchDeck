// The main-process files require('electron'), which isn't installed for these tests: hand them a small stand-in.
const Module = require('module');
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return { app: { getPath: () => require('os').tmpdir(), isPackaged: false }, shell: {}, nativeImage: {} };
  return load.call(this, request, ...rest);
};
