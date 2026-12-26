'use strict';

// Validate at both boundaries: a saved config can predate the current API.
// No URL, header, path or HTTP method comes from a controller.
function connection(value) {
  const { address, port } = value || {};
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof address !== 'string') return null;
  const octets = address.split('.');
  if (octets.length !== 4 || !octets.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)) return null;
  const [a, b] = octets.map(Number);
  if (!(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))) return null;
  return { address, port };
}

function rule(value) {
  const { id, itemId, when, seconds, action, value: argument } = value || {};
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id) ||
      typeof itemId !== 'string' || !/^\d{1,32}$/.test(itemId)) return null;
  if (!['start', 'remaining', 'overtime', 'hold', 'release'].includes(when)) return null;
  const cue = { id, itemId, when, action };
  if (when === 'remaining') {
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) return null;
    cue.seconds = seconds;
  }
  if (action === 'clear') return cue;
  if (typeof argument !== 'string') return null;
  if (['macro', 'timerStart', 'timerStop'].includes(action)) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(argument)) return null;
  } else if (action === 'stage') {
    if (!argument.trim() || Array.from(argument).length > 180 || /[\u0000\ud800-\udfff]/u.test(argument)) return null;
  } else return null;
  return { ...cue, value: argument };
}

function rules(values) {
  if (!Array.isArray(values) || values.length > 50) return null;
  const cues = values.map(rule);
  if (cues.includes(null) || new Set(cues.map(cue => cue.id)).size !== cues.length) return null;
  return cues;
}

function send(cueHttp, target, cue) {
  const { address, port } = target;
  if (cue.action === 'macro') return cueHttp(address, port, 'GET', '/v1/macro/' + cue.value + '/trigger', '');
  if (cue.action === 'timerStart' || cue.action === 'timerStop') {
    const command = cue.action === 'timerStart' ? 'start' : 'stop';
    return cueHttp(address, port, 'GET', '/v1/timer/' + cue.value + '/' + command, '');
  }
  if (cue.action === 'stage') return cueHttp(address, port, 'PUT', '/v1/stage/message', cue.value);
  if (cue.action === 'clear') return cueHttp(address, port, 'DELETE', '/v1/stage/message', '');
  throw new Error('Unknown ProPresenter action.');
}

module.exports = { connection, rules, send };
