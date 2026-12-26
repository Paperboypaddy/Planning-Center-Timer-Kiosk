'use strict';
const { call } = require('./native-bridge');
module.exports = {
  existsSync: name => call('exists', { name }),
  readFileSync: name => call('readText', { name }),
  writeFileSync: (name, text) => call('writeText', { name, text }),
  renameSync: (from, to) => call('rename', { from, to }),
};
