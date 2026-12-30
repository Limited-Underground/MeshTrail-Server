'use strict';
// The Gateways page: which Gateways this server knows, what each does, and what an admin can do with one. What needs
// the board itself (restart, Wi-Fi, firmware) has no command yet, so it is there but cannot be chosen.
// Loaded before admin.js and uses its helpers; nothing here runs before that has started.

let devicesShown = 'all';
let naming = null;       // the name of the Gateway in the dialog for its name
let historyOf = null;    // and of the one in the dialog for its history
let keyFor = null;       // the Gateway a key is being made for: { name, fresh }
let madeCertificate = '';

const GATE_WHY = {
  not_found: 'That Gateway is not on the list any more.', offline: 'That Gateway is not connected.', connected: 'That Gateway is connected again, so it stays on the list.',
  name_taken: 'Another Gateway has that name. Choose a different one.', not_saved: 'The server could not save this, so nothing was changed. Check that its disk is not full.',
  no_secure_link: 'The secure link is not ready on this server. See what needs attention.', has_key: 'This Gateway has a key already. Withdraw it first.', no_key: 'It has no key any more.',
  full: 'The list of Gateways is full. Remove one you no longer use.',
  invalid_request: 'The server could not use that. Check what you filled in.',
};
const gateWhy = code => GATE_WHY[code] ?? 'The server did not answer. Look at the list before you try again.';
const GATE_EVENTS = { connected: 'Connected', lost: 'Link lost', restarted: 'Connected again: the Gateway had restarted', off: 'Switched off here', on: 'Switched on here', reconnect: 'Reconnect pressed here' };
const gatewayNow = name => state.gateways.find(g => g.name === name);
const gatewayTitle = name => gatewayNow(name)?.title ?? name;

async function gateAct(path, body, done = '') {
  const code = await serverCall('gateway/' + path, body);
  if (code === 'signed_out') return false;
  tell(code ? gateWhy(code) : '', done);
  return !code;
}

function gatewayMenu(name) {
  const g = gatewayNow(name), later = 'In a future release';
  if (!g) return [];
  return [{ text: 'Name and note', run: () => openGatewayName(g) }, { text: 'Connection history', run: () => openHistory(g) },
    hasKey(g) ? { text: 'Download the certificate', small: 'For its settings', run: () => void downloadCertificate() }
      : { text: 'Make a key', small: state.secureLink.problem ? 'The secure link is not ready' : 'For a secure link', off: Boolean(state.secureLink.problem), run: () => openGatewayKey(g) },
    g.off ? { text: 'Switch on', small: 'It may connect to this server again', run: () => void gateAct('allow', { name, on: true }, g.title + ' may connect again. It tries about once a minute.') }
      : { text: 'Reconnect', small: 'The link is gone for a few seconds', off: !g.connected, run: () => void gateAct('reconnect', { name }, g.title + ' is connecting again.') },
    null, { text: 'Restart the Gateway', small: later, off: true }, { text: 'Change its Wi-Fi', small: later, off: true }, { text: 'Update its firmware', small: later, off: true },
    null, hasKey(g) ? { text: 'Withdraw its key', small: 'The key stops working at once', bad: true, run: () => void withdrawKey(g) } : false,
    g.off ? false : { text: 'Switch off', small: 'This server stops using it', bad: true, run: () => void switchOff(g) },
    { text: 'Remove from the list', small: g.connected ? 'Only when it is not connected' : '', bad: true, off: g.connected, run: () => void removeGateway(g) }].filter(item => item !== false);
}

async function switchOff(g) {
  const last = !state.gateways.some(x => x.connected && x.name !== g.name);
  if (!await confirmed('Switch off ' + g.title + '?', 'This server stops using it until you switch it on again. '
    + (last ? 'No other Gateway is connected, so no messages, places or calls for assistance will come in.' : 'People only it can hear will not reach this server, not even with a call for assistance.')
    + ' The radio itself stays on.', 'Switch off')) return;
  await gateAct('allow', { name: g.name, on: false }, g.title + ' is switched off.');
}

async function removeGateway(g) {
  if (!await confirmed('Remove ' + g.title + ' from the list?', 'Its name, note and history are deleted here. Its groups stay on the Gateway itself, and messages stay on this server. '
    + (hasKey(g) ? 'Its key stops working, so it needs a new one to come back.' : g.off ? 'It is switched off now; once removed it counts as a new Gateway and may connect again.' : 'If it connects again, it counts as a new Gateway.'), 'Remove')) return;
  await gateAct('remove', { name: g.name }, 'Removed.');
}

// ---- the secure link ----

const hasKey = g => g.key === 'made' || g.key === 'used';
const linkOf = g => g.connected ? g.secure ? 'Secure' : 'Not secure' : g.key === 'made' ? 'Key not used yet' : g.key === 'withdrawn' ? 'Key withdrawn' : g.key === 'used' ? 'Secure' : 'Not secure';

function openGatewayKey(g = null) {
  keyFor = { name: g?.name ?? '', fresh: !g };
  byId('gateway-key-title').textContent = g ? 'Make a key for ' + g.title : 'Add a Gateway';
  byId('gateway-key-name').value = keyFor.name;
  byId('gateway-key-name-field').hidden = Boolean(g);
  byId('gateway-key-about').textContent = g ? (g.key === 'none' ? 'Its link stays as it is until the Gateway has the key. After its first secure link, this server no longer takes its name without the key.' : 'The old key stays withdrawn. The Gateway needs the new one.')
    : 'The Gateway gets a key of its own and this server\u2019s certificate, so each knows the other and nobody on the network can listen in.';
  byId('gateway-key-why').textContent = '';
  byId('gateway-key-form').hidden = false;
  byId('gateway-key-made').hidden = true;
  byId('gateway-key-dialog').showModal();
  if (!g) byId('gateway-key-name').focus();
}
async function makeGatewayKey(event) {
  event.preventDefault();
  const mine = signedIn, button = byId('gateway-key-make'), name = keyFor.fresh ? byId('gateway-key-name').value.trim() : keyFor.name;
  if (!name) { byId('gateway-key-why').textContent = 'Give the Gateway a name.'; return; }
  button.disabled = true;
  let answer;
  try { answer = await call('gateway/key', { method: 'POST', body: { name, fresh: keyFor.fresh } }); } catch (error) { answer = { ok: false, code: error.status === 401 ? 'signed_out' : error.code }; }
  button.disabled = false;
  if (mine !== signedIn) return;
  if (answer.code === 'signed_out') { showSignIn(); return; }
  if (!answer.ok) { byId('gateway-key-why').textContent = answer.code === 'invalid_request' ? 'Use a shorter name: at most 32 letters, fewer with accents.' : answer.code ? gateWhy(answer.code) : 'The server did not answer. Close this and look at the list: if the Gateway has a key now, withdraw it and make a new one.'; void refresh(); return; }
  if (!byId('gateway-key-dialog').open) return;
  madeCertificate = answer.certificate;
  byId('gateway-key-title').textContent = 'The key for ' + (gatewayNow(name)?.title ?? name);
  byId('gateway-key').value = answer.key;
  byId('gateway-key-form').hidden = true;
  byId('gateway-key-made').hidden = false;
  byId('gateway-key-copy').focus();
  void refresh();
}
function copyGatewayKey() {
  const box = byId('gateway-key');
  let done = false;
  box.focus();
  box.select();
  try { done = document.execCommand('copy'); } catch { /* said below */ }
  byId('gateway-key-copy').textContent = done ? 'Copied' : 'Press Ctrl+C to copy';
  setTimeout(() => { byId('gateway-key-copy').textContent = 'Copy the key'; }, 3000);
}
async function downloadCertificate() {
  const mine = signedIn;
  let text = madeCertificate;
  if (!text) try { text = (await call('gateway/certificate')).certificate; } catch { /* said below */ }
  if (mine !== signedIn) return;
  if (!text) { tell(gateWhy('no_secure_link')); return; }
  const link = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/x-pem-file' })) });
  link.download = 'meshtrail-server-certificate.pem';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}
async function withdrawKey(g) {
  if (!await confirmed('Withdraw the key of ' + g.title + '?', 'The key stops working at once' + (g.secure ? ', and the link closes. People only this Gateway can hear will not reach this server, not even with a call for assistance' : '')
    + '. To bring this Gateway back, make a new key and put it on the Gateway.', 'Withdraw')) return;
  await gateAct('withdraw', { name: g.name }, 'The key of ' + g.title + ' no longer works.');
}

function openGatewayName(g) {
  naming = g.name;
  byId('gateway-label').value = g.title;
  byId('gateway-note').value = g.note;
  byId('gateway-own').textContent = 'It calls itself ' + g.name + '. Leave the name empty to use that. Only people who sign in here see your name and note.';
  byId('gateway-name-why').textContent = '';
  byId('gateway-name-dialog').showModal();
  byId('gateway-label').select();
}
async function saveGatewayName(event) {
  event.preventDefault();
  const code = await serverCall('gateway/name', { name: naming, label: byId('gateway-label').value, note: byId('gateway-note').value });
  if (code === 'signed_out') return;
  if (code) { byId('gateway-name-why').textContent = gateWhy(code); return; }
  byId('gateway-name-dialog').close();
}

function openHistory(g) {
  historyOf = g.name;
  renderHistory();
  byId('gateway-history').showModal();
}
function renderHistory() {
  const g = historyOf && gatewayNow(historyOf);
  if (!g) return;
  byId('gateway-history-title').textContent = 'Connection history of ' + g.title;
  put('gateway-events', g.history.length ? el('ul', { className: 'gwh' }, ...g.history.map(h => el('li', { className: h.kind === 'lost' || h.kind === 'off' ? 'bad' : '' }, el('time', {}, clockAndDay(h.atUtc)), GATE_EVENTS[h.kind] ?? h.kind)))
    : el('p', { className: 'empty' }, 'Nothing yet.'));
}

function askingCard(a) {
  const answer = on => gateAct('allow', { name: a.name, on }, on ? a.name + ' may connect. It tries about once a minute.' : a.name + ' is switched off.');
  return el('div', { className: 'pane gwx new' }, el('header', {}, icon('antenna'), el('div', {}, el('h1', {}, a.name), el('p', {}, a.firmware ? 'Firmware ' + a.firmware : 'Firmware not known')), el('span', { className: 'warn' }, 'Wants to connect')),
    el('p', { className: 'gwq' }, 'Last tried ' + ago(a.lastTriedUtc) + '. Allow it only if it is yours: a Gateway passes on messages and places.'),
    el('div', { className: 'row' }, el('button', { type: 'button', className: 'btn pri', data: { key: 'gw-allow-' + a.name }, on: () => void answer(true) }, 'Allow'),
      el('button', { type: 'button', className: 'btn', data: { key: 'gw-refuse-' + a.name }, on: () => void answer(false) }, "Don't allow")));
}

function gatewayCard(g, people) {
  const line = (name, value) => el('div', {}, el('dt', {}, name), el('dd', {}, value));
  const keys = new Set((g.groups ?? []).filter(x => x.state === 'active').flatMap(x => (x.members ?? []).filter(m => !isGateway(x, m) && m.lastHeardUtc && !isQuiet(m.lastHeardUtc)).map(m => m.member)));
  const hears = people.filter(p => keys.has(p.member)), old = !g.runsGroups ? 'Too old to run groups: it only passes on positions and messages' : !g.positionGroups ? 'Too old to say which group a position is for' : null;
  const own = [g.title === g.name ? null : 'Calls itself ' + g.name, g.firmware ? 'Firmware ' + g.firmware : 'Firmware not known'].filter(Boolean).join(', ');
  return el('div', { className: 'pane gwx' + (g.connected ? '' : ' off'), data: { gateway: g.name } },
    el('header', {}, icon('antenna'), el('div', {}, el('h1', {}, g.title), g.note ? el('p', { className: 'gwn' }, g.note) : null, el('p', {}, own)),
      el('span', { className: g.connected ? 'on' : 'lost' }, g.connected ? 'Connected' : g.off ? 'Switched off' : 'Not connected'),
      menuButton({ key: 'gw-menu-' + g.name, label: 'Manage ' + g.title, cls: 'btn', items: () => gatewayMenu(g.name) }, el('span', { className: 'dd-v' }, 'Manage'), icon('down'))),
    el('dl', {}, line('Last message', g.lastMessageUtc ? agoShort(g.lastMessageUtc) : 'None yet'), line('Connected since', g.connectedSinceUtc ? clockAndDay(g.connectedSinceUtc) : g.off ? 'Switched off' : 'Not connected'),
      el('div', {}, el('dt', {}, 'Link'), el('dd', { className: g.connected && g.secure ? 'sec' : '' }, g.connected && g.secure ? icon('lock') : null, linkOf(g))),
      line('Groups carried', g.groups ? g.groups.length + ' of ' + state.limits.groups : !g.connected ? 'Not known' : !g.runsGroups ? 'None' : 'Being read\u2026')),
    g.off ? el('div', { className: 'row' }, el('p', { className: 'mut' }, 'You switched it off here. The radio itself may still be on.'), el('button', { type: 'button', className: 'btn', data: { key: 'gw-on-' + g.name }, on: () => gatewayMenu(g.name).find(i => i?.text === 'Switch on')?.run() }, 'Switch on')) : null,
    g.connected ? el('h2', {}, 'Heard ' + plural(hears.length, 'member', 'members') + ' in the last 30 minutes') : null,
    g.connected && hears.length ? el('div', { className: 'hears' }, ...hears.map(p => { const node = el('button', { type: 'button', title: p.name, data: { key: 'hears-' + g.name + p.member }, on: () => { showTab('live'); select(p.member); } }, avatar(p.name, p.marks, isLate(p.heard))); node.setAttribute('aria-label', p.name); return node; })) : null,
    old && g.connected ? el('p', { className: 'fw warn' }, icon('warn'), old) : null);
}

function renderGateway() {
  const people = everyone(), asking = state.gatewaysAsking;
  put('gateway-new', el('button', { type: 'button', className: 'btn pri', disabled: Boolean(state.secureLink.problem), data: { key: 'gw-add' }, on: () => openGatewayKey() }, icon('plus'), 'Add a Gateway'), el('p', {}, el('b', {}, 'New Gateways'), ' ' + (state.gatewaysAskFirst ? 'wait here until you allow them.' : 'connect by themselves.')),
    choice('gw-ask', 'New Gateways', () => [{ value: false, text: 'Let them in', small: 'Easy while you set things up' }, { value: true, text: 'Ask me first', small: 'You allow each one here' }], () => state.gatewaysAskFirst,
      on => void gateAct('ask-first', { on }, on ? 'New Gateways now wait until you allow them.' : 'New Gateways now connect by themselves.')));
  put('gateways', ...asking.map(askingCard), ...state.gateways.map(g => gatewayCard(g, people)), ...(asking.length || state.gateways.length ? []
    : [el('div', { className: 'pane gwx off' }, el('header', {}, icon('antenna'), el('div', {}, el('h1', {}, 'No Gateway yet'), el('p', {}, 'The Gateway is the radio that connects this server to the groups. It shows here once it is on the same network and has the address of this server.'))))]));
  renderHistory();
  const all = network?.devices ?? [], inGroup = new Set(people.filter(p => p.places.length).map(p => p.member.slice(0, 8))), list = all.filter(d => devicesShown === 'all' || !inGroup.has(d.member));
  put('device-pick', all.length ? choice('devices', 'Devices to show', () => [{ value: 'all', text: 'All devices' }, { value: 'none', text: 'Not in a group' }], () => devicesShown, v => { devicesShown = v; renderGateway(); }) : null);
  put('devices', list.length ? el('table', {}, el('thead', {}, el('tr', {}, ...['Device', 'Signal', 'Heard by', 'Last heard'].map(t => el('th', { scope: 'col' }, t)))), el('tbody', {}, ...list.map(d => el('tr', {},
    el('td', {}, el('b', {}, d.name || 'Unknown device'), el('small', {}, 'Radio id ' + d.node)), el('td', {}, ...signalCell({ rssi: d.rssi, snr: d.snr, signalAtUtc: d.lastHeardUtc })), el('td', {}, d.gateway ? gatewayTitle(d.gateway) : ''), el('td', {}, ago(d.lastHeardUtc))))))
    : el('p', { className: 'empty' }, all.length ? 'Every device heard is in a group.' : network ? 'The Gateway has not reported any devices.' : 'Reading the devices\u2026'));
}

async function readNetwork() {
  const mine = signedIn;
  try {
    const answer = await call('network');
    if (mine !== signedIn || !answer) return;
    network = answer;
    renderGateway();
  } catch { /* the refresh of everything else says that the server does not answer */ }
}

// What asks for an admin: add is attention()'s.
function gatewayAttention(add) {
  if (state.storage.gatewaysLostUtc) add('The list of Gateways was lost', 'Its file was damaged when the server started at ' + clockAndDay(state.storage.gatewaysLostUtc) + '. A Gateway you had switched off may have connected again. Check the list.', 'gateway');
  if (state.storage.keysLostUtc) add('The keys of the Gateways were lost', 'Their file was damaged when the server started at ' + clockAndDay(state.storage.keysLostUtc) + '. Every Gateway with a key is refused. Put the file back from a backup, or make new keys. A key you withdrew after that backup works again, so withdraw it once more.', 'gateway', { bad: true });
  const broken = { missing: 'Its certificate is gone. Put it back from a backup: a new one would shut out every Gateway that has a key.', damaged: 'Its certificate is damaged. Put it back from a backup: a new one would shut out every Gateway that has a key.',
    not_readable: 'Its certificate could not be read. Restart the server; if that does not help, put it back from a backup.', not_saved: 'Its certificate could not be saved. Check that the disk is not full, then restart the server.' }[state.secureLink.problem];
  if (broken) add('The secure link for Gateways is not working', broken, 'gateway', { bad: true });
  if (state.gatewaysNoRoomUtc) add('A new Gateway was refused', 'The list of Gateways is full. Remove one you no longer use.', 'gateway');
  for (const a of state.gatewaysAsking) add('A new Gateway wants to connect', a.name + '. Allow it or not on the Gateways page.', 'gateway');
  if (state.gateways.some(g => g.connected)) return;
  const allOff = state.gateways.length > 0 && state.gateways.every(g => g.off);
  add('No Gateway is connected', allOff ? 'You switched it off here. Messages and positions stop until you switch it on.' : 'Messages and positions stop until it is back. Check that it has power and is on the same Wi-Fi.', 'gateway', { bad: true });
}

// On signing out: the admin's names and notes do not stay in the page.
function clearGateways() {
  naming = historyOf = null;
  clearKey();
  for (const id of ['gateway-label', 'gateway-note', 'gateway-key-name']) byId(id).value = '';
  byId('gateway-key-title').textContent = '';
  for (const id of ['gateway-own', 'gateway-history-title', 'gateway-name-why']) byId(id).textContent = '';
  for (const id of ['gateway-new', 'gateway-events']) put(id);
}

// The key is on the page only while its window is open.
function clearKey() {
  keyFor = null;
  madeCertificate = '';
  byId('gateway-key').value = '';
}

function startGateways() {
  byId('gateway-key-form').addEventListener('submit', event => void makeGatewayKey(event));
  byId('gateway-key-copy').addEventListener('click', copyGatewayKey);
  byId('gateway-key-certificate').addEventListener('click', () => void downloadCertificate());
  byId('gateway-key-dialog').addEventListener('close', clearKey);
  byId('gateway-name-form').addEventListener('submit', event => void saveGatewayName(event));
  byId('gateway-history').addEventListener('close', () => { historyOf = null; });
}
