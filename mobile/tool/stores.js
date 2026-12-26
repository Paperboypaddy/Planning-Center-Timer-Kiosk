'use strict';

// Hands finished builds to testers. It never touches a public release:
//   node stores.js play <package> <name> <track>=<file.aab>...
//     Puts each bundle on its internal track, all in one change.
//   node stores.js testflight <bundle id> <IOS|TV_OS|MAC_OS> <build number> <internal group> [external group]
//     Waits until Apple has processed the build, then gives it to the internal group.
//     With an external group, also sends it to Apple's beta review for that group.
// Keys come from GOOGLE_SERVICE_ACCOUNT (the JSON file's text), or from
// APP_STORE_KEY_ID, APP_STORE_ISSUER_ID and APP_STORE_PRIVATE_KEY.
const crypto = require('node:crypto');
const fs = require('node:fs');

const PLAY = 'https://androidpublisher.googleapis.com';
const APPLE = 'https://api.appstoreconnect.apple.com/v1';
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

function token(header, claims, key) {
  const text = `${encode(header)}.${encode({ iat: Math.floor(Date.now() / 1000), ...claims })}`;
  return `${text}.${crypto.sign('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
const inMinutes = minutes => Math.floor(Date.now() / 1000) + minutes * 60;

// Errors name the request and the store's reason, never a key.
async function call(url, bearer, { method = 'GET', body, type = 'application/json' } = {}) {
  const response = await fetch(url, { method, headers: { ...(bearer && { Authorization: `Bearer ${bearer}` }), 'Content-Type': type },
    body: body === undefined || Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await response.text();
  let data = {};
  try { data = JSON.parse(text || '{}'); } catch { /* An error page. */ }
  if (!response.ok) {
    const reason = data.errors?.[0]?.detail || data.error?.message || data.error_description || '';
    throw new Error(`${method} ${new URL(url).pathname}: ${response.status} ${reason}`.trim());
  }
  return data;
}

async function play(account, name, releases, version) {
  if (!releases.length || releases.some(({ track }) => !/^(?:[a-z]+:)?internal$/.test(track))) throw new Error('Only internal tracks are allowed.');
  const { access_token: bearer } = await call('https://oauth2.googleapis.com/token', null, { method: 'POST', type: 'application/x-www-form-urlencoded',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: token({ alg: 'RS256', typ: 'JWT' },
      { iss: account.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', exp: inMinutes(30) }, account.private_key) }).toString() });
  const base = `/androidpublisher/v3/applications/${name}/edits`;
  const edit = `${base}/${(await call(PLAY + base, bearer, { method: 'POST', body: {} })).id}`;
  try {
    for (const { track, data } of releases) {
      const bundle = await call(`${PLAY}/upload${edit}/bundles?uploadType=media`, bearer, { method: 'POST', body: data, type: 'application/octet-stream' });
      if (bundle.sha256?.toLowerCase() !== crypto.createHash('sha256').update(data).digest('hex')) throw new Error(`Google received a different file for ${track}.`);
      const code = String(bundle.versionCode);
      await call(`${PLAY}${edit}/tracks/${encodeURIComponent(track)}`, bearer, { method: 'PUT',
        body: { track, releases: [{ name: `${version} (${code})`, versionCodes: [code], status: 'completed' }] } });
      console.log(`${name}: ${code} is ready for ${track}`);
    }
    await call(`${PLAY}${edit}:commit`, bearer, { method: 'POST' });
  } catch (error) {
    // Nothing changes for anyone until the commit.
    await call(PLAY + edit, bearer, { method: 'DELETE' }).catch(() => {});
    throw error;
  }
}

async function testflight({ keyId, issuer, key }, bundle, platform, number, groupName, externalName, wait = ms => new Promise(done => setTimeout(done, ms))) {
  // Tokens last 20 minutes at most, and processing can take longer.
  const apple = (path, options) => call(`${APPLE}/${path}`, token({ alg: 'ES256', kid: keyId, typ: 'JWT' },
    { iss: issuer, exp: inMinutes(15), aud: 'appstoreconnect-v1' }, key), options);
  const app = (await apple(`apps?filter[bundleId]=${bundle}`)).data.find(({ attributes }) => attributes.bundleId === bundle);
  if (!app) throw new Error(`No app ${bundle}.`);
  const groups = (await apple(`apps/${app.id}/betaGroups?limit=200`)).data;
  const group = groups.find(({ attributes }) => attributes.name === groupName);
  if (!group?.attributes.isInternalGroup) throw new Error(`${groupName} is not an internal group.`);
  const external = externalName && groups.find(({ attributes }) => attributes.name === externalName);
  if (externalName && external?.attributes.isInternalGroup !== false) throw new Error(`${externalName} is not an external group.`);
  const builds = filter => apple(`builds?filter[app]=${app.id}&sort=-uploadedDate&${filter}`);
  let build;
  for (let tries = 0; ; tries++) {
    build = (await builds(`filter[preReleaseVersion.platform]=${platform}&filter[version]=${number}&limit=1`)).data[0];
    const state = build?.attributes.processingState;
    if (state === 'VALID') break;
    if (state === 'FAILED' || state === 'INVALID') throw new Error(`Apple refused build ${number}: ${state}.`);
    if (tries >= 90) throw new Error(`Apple is still processing build ${number}. Add it to ${groupName} by hand.`);
    await wait(30000);
  }
  if (build.attributes.usesNonExemptEncryption == null) {
    // The owner answered Apple's encryption question for an earlier build of this
    // app. Its platforms share the same code for this.
    const answered = (await builds('limit=20')).data.find(({ attributes }) => attributes.usesNonExemptEncryption != null);
    if (!answered) throw new Error(`Answer Apple's encryption question for build ${number} once, in App Store Connect.`);
    await apple(`builds/${build.id}`, { method: 'PATCH', body: { data: { type: 'builds', id: build.id,
      attributes: { usesNonExemptEncryption: answered.attributes.usesNonExemptEncryption } } } });
  }
  const give = ({ id }) => apple(`betaGroups/${id}/relationships/builds`, { method: 'POST', body: { data: [{ type: 'builds', id: build.id }] } });
  if (!group.attributes.hasAccessToAllBuilds) await give(group);
  console.log(`${bundle}: ${number} is ready for ${groupName}`);
  if (!external) return;

  // Apple reviews what outside testers get, and wants to know what to test.
  const change = (type, id, attributes) => apple(`${type}/${id}`, { method: 'PATCH', body: { data: { type, id, attributes } } });
  const notes = (await apple(`builds/${build.id}/betaBuildLocalizations`)).data;
  const whatsNew = 'Please try pairing, signing in and running the timer, and report anything that looks wrong.';
  if (!notes.length) {
    await apple('betaBuildLocalizations', { method: 'POST', body: { data: { type: 'betaBuildLocalizations', attributes: { locale: 'en-US', whatsNew },
      relationships: { build: { data: { type: 'builds', id: build.id } } } } } });
  }
  for (const note of notes) if (!note.attributes.whatsNew) await change('betaBuildLocalizations', note.id, { whatsNew });
  const detail = async () => (await apple(`builds/${build.id}/buildBetaDetail`)).data;
  let state = await detail();
  await change('buildBetaDetails', state.id, { autoNotifyEnabled: true });
  await give(external);
  // The answer to the encryption question takes a moment to arrive here.
  for (let tries = 0; ['PROCESSING', 'MISSING_EXPORT_COMPLIANCE'].includes(state.attributes.externalBuildState) && tries < 20; tries++) {
    await wait(30000);
    state = await detail();
  }
  const now = state.attributes.externalBuildState;
  if (now === 'READY_FOR_BETA_SUBMISSION') {
    await apple('betaAppReviewSubmissions', { method: 'POST', body: { data: { type: 'betaAppReviewSubmissions',
      relationships: { build: { data: { type: 'builds', id: build.id } } } } } });
  } else if (!['WAITING_FOR_BETA_REVIEW', 'IN_BETA_REVIEW', 'BETA_APPROVED', 'READY_FOR_BETA_TESTING', 'IN_BETA_TESTING'].includes(now)) {
    throw new Error(`Build ${number} cannot go to ${externalName}: ${now}.`);
  }
  console.log(`${bundle}: ${number} goes to ${externalName} when Apple approves it`);
}

async function main([command, ...args]) {
  const env = process.env;
  if (command === 'play') {
    const [name, version, ...files] = args;
    return play(JSON.parse(env.GOOGLE_SERVICE_ACCOUNT), name, files.map(item => {
      const at = item.indexOf('=');
      return { track: item.slice(0, at), data: fs.readFileSync(item.slice(at + 1)) };
    }), version);
  }
  if (command === 'testflight') {
    return testflight({ keyId: env.APP_STORE_KEY_ID, issuer: env.APP_STORE_ISSUER_ID, key: env.APP_STORE_PRIVATE_KEY }, ...args);
  }
  throw new Error('Use play or testflight.');
}

module.exports = { play, testflight };
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(`::error::${error.message}`); process.exit(1); });
