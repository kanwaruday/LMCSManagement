// Shared loader for the 17 Dec hierarchy gates (G1-G3): the real .gs files in one vm context, sheets faked, synthetic rows only.
const vm = require('vm'), fs = require('fs'), path = require('path');
module.exports = function load(files) {
  const ctx = vm.createContext({ console: { log() {} } });
  files.forEach((f) => vm.runInContext(fs.readFileSync(path.join(__dirname, '../../apps-script', f), 'utf8'), ctx));
  return ctx;
};
