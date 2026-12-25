'use strict';

// The Linux app hashes passwords in compiled code on another thread. The
// hashes are ordinary bcrypt, so accounts from older kiosks keep working.
const { run } = require('../native-bridge');
module.exports = {
  hash: password => run('hash', { password }),
  compare: (password, hash) => run('verify', { password, hash }),
};
