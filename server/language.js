'use strict';

// All native hosts can run this without Intl, including QuickJS. Match the
// highest ranked supported language, preserving client order on ties.
function languageOf(preferences) {
  if (preferences === 'en' || preferences === 'es') return preferences;
  let best = 0, language = 'en';
  if (typeof preferences !== 'string') return language;
  for (const part of preferences.split(',')) {
    const match = /^\s*(en|es)(?:[-_][a-z\d]+)*(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(part);
    if (match && Number(match[2] ?? 1) > best) {
      best = Number(match[2] ?? 1);
      language = match[1].toLowerCase();
    }
  }
  return language;
}

const errors = require('./errors-es.json');

// The canonical error and code stay available to older apps and to logic that
// recognizes a particular failure. Never translate arbitrary response fields.
function localizeError(result, language) {
  const error = result.body?.error;
  if (typeof error !== 'string' || languageOf(language) !== 'es') return result;
  let localizedError;
  if (Object.prototype.hasOwnProperty.call(errors, error)) localizedError = errors[error];
  else if (error.startsWith('Planning Center API unreachable: ')) {
    localizedError = 'No se pudo conectar con la API de Planning Center.';
  } else {
    const http = /^Planning Center API error \(HTTP (\d{3})\)$/.exec(error);
    if (http) localizedError = `Error de la API de Planning Center (HTTP ${http[1]})`;
  }
  // A platform may reuse a status response across clients.
  return localizedError ? { ...result, body: { ...result.body, localizedError } } : result;
}

module.exports = { languageOf, localizeError };
