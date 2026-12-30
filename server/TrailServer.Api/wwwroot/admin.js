'use strict';
// Admin screen, in the "Watch" design (docs/design/watch).
// Everything it knows comes from GET /api/admin/v1/gateway/state; everything it changes goes through
// POST /api/admin/v1/gateway/commands. The board is the truth, so nothing is shown as done before the
// board said so. What the Gateway does not send (battery, device type, asking to join) is not on this
// screen. The server's own location comes with the state, so it is gone after signing out.
const byId = id => document.getElementById(id);
const POLL_MS = 4000, LATE_MS = 15 * 60 * 1000, QUIET_MS = 30 * 60 * 1000, DELIVERY_FOR_MS = 10 * 60 * 1000, BACKUP_LATE_MS = 48 * 60 * 60 * 1000, CLOCK_OFF_MS = 60 * 1000, RING_MS = 3000;
const TABS = ['live', 'board', 'people', 'messages', 'gateway', 'settings'], SET_TABS = ['use', 'general', 'map', 'board', 'access', 'backups', 'firmware', 'about'];
const RULES = { off: 'Location sharing is off', optional: 'Each person chooses', required: 'Required' };

let state = null;          // the last answer
let clockOffset = 0;       // server time minus this device's time
let running = false;       // one command at a time from this screen
let invite = null;         // { gateway, group, name, until, before } while the dialog is open
let network = null;        // the devices the Gateways hear, while that page is open
let selected = null;       // whose card is open, on the Map and Groups pages
let settingsSaves = 0;     // counts saves, to drop an answer asked for before the last one
let placeShown = null;     // the saved place as last put in the boxes, to tell an edited one
let audio = null;          // the alarm's sound
let stateAsked = 0, stateShown = 0; // the state: how often it was asked for, and which answer is shown
let secure = null;         // what the server says about its encrypted pages; needs no sign-in
let signedIn = 0;          // counts sign-outs, so a late answer from before one is dropped
const muted = new Set();       // alarms silenced on this device: id and how often they had asked
const told = new Map();        // group -> how far its end went, or 'unknown'
const noDelivery = new Set();  // texts the board no longer knows
const askedAt = new Map();
const groupNames = new Map();  // kept after a group is cleared, for the list of what happened

const FRAMES = ['map-frame', 'group-map', 'board-map'];
const PAGE_TITLE = document.title;
const serverNow = () => Date.now() + clockOffset;
const bytes = text => new TextEncoder().encode(text).length;
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

const WHY = {
  offline: 'The Gateway is not connected, so nothing was changed.',
  no_server: 'The server did not answer, so this may or may not have happened. Check the list before you try again.',
  no_answer: 'The Gateway did not answer. Try again.',
  uncertain: "The Gateway did not confirm this, so it may or may not have happened. Check the list before you try again.",
  unsupported: "This Gateway's firmware can't do that yet.",
  not_found: 'The Gateway no longer has this. The list is being read again.',
  not_admin: 'This Gateway does not run that group, so it cannot change it.',
  refused: "The Gateway can't do that while the group is in this state. The list is being read again.",
  full: 'There is no room for that on the Gateway.',
  busy: 'The Gateway is busy, usually because someone is joining. Try again in up to 3 minutes.',
  unavailable: 'The Gateway cannot do that right now. Nothing was changed. Try again.',
};
// The Gateway also says "busy" for a group text when only calls for assistance are waiting on the board: nobody is joining then.
const BUSY_TEXT = 'This text was not sent. Someone may be joining: try again in 3 minutes. If it still fails, the Gateway is probably full of "Need assistance" texts for people out of reach. It takes new texts again when they are back, or after 24 hours at most.';
const why = (code, command) => code === 'busy' && command === 'group.send' ? BUSY_TEXT : WHY[code] ?? 'That did not work (' + code + '). Nothing else was tried.';
function el(tag, options = {}, ...children) {
  const { data, on, ...rest } = options;
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(rest)) node[key] = value;
  for (const [key, value] of Object.entries(data ?? {})) node.setAttribute('data-' + key, value);
  if (on) node.addEventListener('click', on);
  node.append(...children.filter(c => c !== null && c !== undefined));
  return node;
}

// The second click of a double click must not press what has moved to where the first button was: the next team in the list,
// or somebody else's call for assistance. Keys and scripts have no detail.
let pressed = { key: '', at: -1e9, box: null };
document.addEventListener('click', event => {
  if (!event.detail) return;
  const button = event.target.closest('button'), key = button?.getAttribute('data-key') ?? button?.id ?? '';
  if (button && key !== pressed.key && event.timeStamp - pressed.at < 700 && pressed.box && event.clientX > pressed.box.left - 6 && event.clientX < pressed.box.right + 6 && event.clientY > pressed.box.top - 6 && event.clientY < pressed.box.bottom + 6) { event.preventDefault(); event.stopImmediatePropagation(); return; }
  pressed = { key, at: event.timeStamp, box: button?.getBoundingClientRect() ?? null };
}, true);

// Swaps a box's content only when it changed, so a button keeps its focus between refreshes.
function fill(box, ...nodes) {
  const next = el('div', {}, ...nodes);
  if (next.innerHTML === box.innerHTML) return;
  const key = box.contains(document.activeElement) ? document.activeElement.getAttribute('data-key') : null;
  box.replaceChildren(...next.childNodes);
  if (key) byKey(box, key)?.focus();
}
const put = (id, ...nodes) => fill(byId(id), ...nodes);
const byKey = (box, key) => [...box.querySelectorAll('[data-key]')].find(n => n.getAttribute('data-key') === key);
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  svg.setAttribute('class', 'ic');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

// ---- menus and dropdowns: one box for all, filled when it opens ----

let menu = null;         // { key, items, multi, head, note } while one is open
let pressedOpen = false; // the press that closes a menu must not open it again

// A button stays as long as it looks the same, so items() must look things up when it runs, not when the button was made.
// It gives, each time it opens: { text, small, icon, mark, bad, off, on, run }, or null for a line. "on" is there for a choice.
function menuButton({ key, label = '', cls = '', items, multi = false, head = '', note = '' }, ...inside) {
  const node = el('button', { type: 'button', className: 'dd-b ' + cls, data: { key } }, ...inside);
  if (label) node.setAttribute('aria-label', label);
  node.setAttribute('aria-haspopup', 'menu');
  node.setAttribute('aria-expanded', String(menu?.key === key));
  node.addEventListener('pointerdown', () => { pressedOpen = menu?.key === key; });
  node.addEventListener('click', () => {
    const close = pressedOpen;
    pressedOpen = false;
    closeMenu();
    if (!close) openMenu(node, { key, items, multi, head, note });
  });
  return node;
}

function fillMenu() {
  const list = menu.items();
  byId('menu').replaceChildren(...[menu.head ? el('h2', {}, menu.head) : null, menu.note && !list.length ? el('p', {}, menu.note) : null, ...list.map(item => {
    if (!item) return el('hr');
    const node = el('button', { type: 'button', className: 'opt' + (item.bad ? ' bad' : ''), disabled: Boolean(item.off), on: () => {
      if (menu.multi) { menu.last = item.text; item.run(); refillMenu(); return; }
      closeMenu();
      item.run();
    } }, item.icon ? icon(item.icon) : null, item.mark === undefined ? null : dot(item.mark), el('span', {}, item.text, item.small ? el('small', {}, item.small) : null));
    node.setAttribute('role', item.on === undefined ? 'menuitem' : menu.multi ? 'menuitemcheckbox' : 'menuitemradio');
    if (item.on !== undefined) { node.setAttribute('aria-checked', String(item.on)); const tick = el('span', { className: 'tick' }, icon('check')); tick.style.flex = 'none'; node.append(tick); }
    return node;
  })].filter(Boolean));
}

// After a choice in a list of several, and once more when it is saved: the keyboard stays where it was.
function refillMenu() {
  if (!menu) return;
  fillMenu();
  [...byId('menu').querySelectorAll('.opt')].find(n => n.querySelector('span').firstChild.textContent === menu.last)?.focus();
}

function openMenu(button, open) {
  menu = open;
  const box = byId('menu');
  (button.closest('dialog') ?? document.body).append(box); // a dialog makes everything outside it unreachable
  fillMenu();
  button.setAttribute('aria-expanded', 'true');
  const at = button.getBoundingClientRect();
  box.style.minWidth = Math.max(at.width, 190) + 'px';
  box.showPopover();
  const wide = box.offsetWidth, high = box.offsetHeight;
  box.style.left = Math.max(8, Math.min(at.left + wide > innerWidth - 8 ? at.right - wide : at.left, innerWidth - wide - 8)) + 'px';
  box.style.top = Math.max(8, at.bottom + 6 + high > innerHeight - 8 && at.top - high - 6 > 8 ? at.top - high - 6 : at.bottom + 6) + 'px';
  (box.querySelector('[aria-checked=true]') ?? box.querySelector('.opt'))?.focus({ preventScroll: true });
}

function closeMenu() { if (menu) byId('menu').hidePopover(); }
function menuClosed(event) {
  if (event.newState !== 'closed' || !menu) return;
  const button = byKey(document, menu.key), inside = byId('menu').contains(document.activeElement);
  menu = null;
  button?.setAttribute('aria-expanded', 'false');
  if (inside) button?.focus();
}
function menuKeys(event) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key], all = [...byId('menu').querySelectorAll('.opt:not(:disabled)')];
  if (!step || !all.length) return;
  event.preventDefault();
  all[(all.indexOf(document.activeElement) + step + all.length) % all.length].focus();
}

// A choice of one: its value on the button, the others in the list.
const choice = (key, label, options, now, run, cls = '') => menuButton({ key, label, cls, items: () => options().map(o => ({ ...o, on: o.value === now(), run: () => run(o.value) })) },
  el('span', { className: 'dd-v' }, options().find(o => o.value === now())?.text ?? ''), icon('down'));
function toggle(key, label, on, disabled, run) {
  const box = el('input', { type: 'checkbox', disabled, data: { key } });
  box.toggleAttribute('checked', on);
  box.setAttribute('aria-label', label);
  box.addEventListener('change', () => run(box.checked));
  return el('label', { className: 'sw' }, box, el('i'));
}
const dot = mark => el('i', { className: 'dot g' + mark });
function ago(utc, round = Math.round) {
  const seconds = Math.max(0, Math.round((serverNow() - Date.parse(utc)) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = round(seconds / 60);
  if (minutes < 60) return minutes + ' min ago';
  const hours = round(minutes / 60);
  return hours < 48 ? hours + ' h ago' : round(hours / 24) + ' days ago';
}
const clock = utc => new Date(utc).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const clockAndDay = utc => (dayOf(utc) === dayOf(serverNow()) ? '' : new Date(utc).toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ') + clock(utc);
function span(ms) {
  const minutes = Math.round(Math.abs(ms) / 60000), hours = Math.round(minutes / 60);
  return minutes < 2 ? Math.round(Math.abs(ms) / 1000) + ' s' : minutes < 90 ? minutes + ' min' : hours < 48 ? hours + ' h' : Math.round(hours / 24) + ' days';
}
function agoShort(utc) {
  const seconds = Math.max(0, Math.round((serverNow() - Date.parse(utc)) / 1000));
  return seconds < 60 ? seconds + ' s ago' : ago(utc);
}

// ---- where someone is, and how well the Gateway hears them ----

const EARTH_M = 6371008.8, NEAR_M = 30, SIGNAL_OLD_MS = 10 * 60000;
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const COMPASS_WORDS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
const radians = degrees => degrees * Math.PI / 180;

function distanceTo(from, to) {
  const a = Math.sin(radians(to.lat - from.lat) / 2) ** 2
    + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(radians(to.lon - from.lon) / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

function bearingTo(from, to) {
  const turn = radians(to.lon - from.lon), a = radians(from.lat), b = radians(to.lat);
  const angle = Math.atan2(Math.sin(turn) * Math.cos(b), Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(turn));
  return (angle * 180 / Math.PI + 360) % 360;
}

function distanceText(metres, units) {
  if (units === 'km') return metres < 995 ? Math.round(metres / 10) * 10 + ' m' : (metres / 1000).toFixed(metres < 99500 ? 1 : 0) + ' km';
  const miles = metres / 1609.344, feet = Math.round(metres / 0.3048 / 10) * 10;
  return feet <= 1000 ? feet.toLocaleString('en-US') + ' ft' : miles.toFixed(miles < 99.5 ? 1 : 0) + ' mi';
}

// When a position was last heard. The Gateway repeats it without a time for a while, so then
// the server gives the earliest it can have been.
function positionAge(p) {
  const text = ago(p.heardUtc, p.heardExact ? Math.round : Math.ceil); // "in the last" must not be too short
  return p.heardExact || !text.endsWith(' ago') ? text : 'in the last ' + text.replace(' ago', '');
}

// How long they have been in one place; sinceKnown is false when it may be longer.
function stay(p) {
  const text = ago(p.sinceUtc, p.sinceKnown ? Math.round : Math.floor); // nor "at least" too long
  return text === 'just now' ? (p.sinceKnown ? 'Less than a minute' : 'Not known yet') : (p.sinceKnown ? '' : 'At least ') + text.replace(' ago', '');
}

// A board shares one radio for all its groups, so being heard in one counts for all.
const lastHeard = member => allGroups().flatMap(({ group }) => group.members ?? []).filter(m => m.member === member && m.lastHeardUtc)
  .map(m => m.lastHeardUtc).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);

// A position counts only for the group it was shared in. One without a group, from an older
// Gateway, counts for all. No group given: the newest.
const positionOf = (member, group) => state.positions.filter(p => p.member === member && (!group || !p.group || p.group === group))
  .sort((a, b) => Date.parse(b.heardUtc) - Date.parse(a.heardUtc))[0];

// Where someone is from the server: { arrow, text, bearing, age, setPlace }. No arrow close by: GPS is not exact enough for a direction.
function whereIs(member, group) {
  const p = positionOf(member, group), from = state.settings.location;
  if (!p) return { text: 'Not sharing' };
  const age = positionAge(p);
  if (!from) return { setPlace: true, age };
  const metres = distanceTo(from, p);
  if (metres <= NEAR_M) return { text: state.settings.units === 'km' ? 'Within 30 m' : 'Within 100 ft', age, metres };
  const bearing = bearingTo(from, p), point = Math.round(bearing / 45) % 8;
  return { text: distanceText(metres, state.settings.units) + ' ' + COMPASS[point], bearing, words: COMPASS_WORDS[point], age, metres };
}

function whereCell(member, key, group) {
  const w = whereIs(member, group), age = w.age ? el('small', { className: 'age', title: 'How old the position is' }, w.age) : null;
  if (w.setPlace) return [el('button', { type: 'button', className: 'link', data: { key: 'where-' + key }, on: () => { showTab('settings'); showSet('general'); editPlace(); } }, 'Set server location'), age];
  if (w.bearing === undefined) return [w.age ? w.text : el('span', { className: 'mut' }, w.text), age];
  const arrow = el('span', { className: 'arrow', title: 'Direction from the server, north up' });
  arrow.setAttribute('aria-hidden', 'true');
  arrow.style.transform = 'rotate(' + Math.round(w.bearing) + 'deg)';
  return [arrow, el('span', { title: 'To the ' + w.words }, w.text), age];
}

const signalLevel = m => { const level = m.rssi >= -90 ? 4 : m.rssi >= -105 ? 3 : m.rssi >= -115 ? 2 : 1; return Number.isFinite(m.snr) && m.snr < -7 && level > 1 ? level - 1 : level; };
function signalCell(m) {
  if (!Number.isFinite(m?.rssi)) return ['\u2013'];
  const level = signalLevel(m), bars = el('span', { className: 'bars l' + level }, ...[1, 2, 3, 4].map(() => el('i')));
  bars.setAttribute('aria-hidden', 'true');
  const old = serverNow() - Date.parse(m.signalAtUtc) > SIGNAL_OLD_MS;
  return [el('span', { className: old ? 'reading old' : 'reading' }, bars, el('span', { className: 'word' }, ['', 'Very weak', 'Weak', 'Good', 'Strong'][level])),
    el('small', { className: 'age', title: 'From the last message the Gateway received directly from this person' }, m.rssi + '\u00a0dBm, ' + (m.signalAtUtc ? ago(m.signalAtUtc) : 'age not known'))];
}

// ---- people ----

// Everyone in the active groups, once each, and anyone else whose position the server has.
function everyone() {
  const found = new Map();
  for (const { g, group } of allGroups()) if (group.state === 'active') for (const m of group.members ?? []) {
    if (isGateway(group, m)) continue;
    if (!found.has(m.member)) found.set(m.member, { member: m.member, name: m.name, places: [] });
    found.get(m.member).places.push({ g, group, m });
  }
  for (const p of state.positions) if (!found.has(p.member)) found.set(p.member, { member: p.member, name: p.name, places: [] });
  return [...found.values()].map(p => ({ ...p, heard: lastHeard(p.member) ?? (p.places.length ? undefined : positionOf(p.member)?.heardUtc),
    marks: [...new Set(p.places.map(x => markOf(x.group.group)))],
    signal: p.places.map(x => x.m).filter(m => Number.isFinite(m.rssi)).sort((a, b) => (Date.parse(b.signalAtUtc) || 0) - (Date.parse(a.signalAtUtc) || 0))[0] }));
}

const initials = name => name.trim().split(/\s+/).map(w => [...w][0]).join('').slice(0, 2).toUpperCase();
// Their circle in the color of their group (both colors for someone in two), hollow after 15 minutes.
function avatar(name, marks = [], late = false) {
  const node = el('i', { className: 'av' + (marks.length ? ' g' + marks[0] : ' none') + (marks.length > 1 ? ' two' + marks[1] : '') + (late ? ' old' : '') }, initials(name));
  node.setAttribute('aria-hidden', 'true');
  return node;
}
const isLate = heard => Boolean(heard) && serverNow() - Date.parse(heard) > LATE_MS;

const SORTS = [{ value: 'need', text: 'Problems first' }, { value: 'group', text: 'By group' }, { value: 'far', text: 'Farthest first' }, { value: 'name', text: 'By name' }];
let sort = 'need';
const urgency = p => isMissing(p.member, p.heard) ? 0 : p.places.some(x => x.m.connected === false) ? 1 : p.signal && signalLevel(p.signal) < 3 ? 2 : 3;
// Where they are among the open alarms, newest first. They come before everyone in every list, however it is sorted.
const callAt = member => { const at = openAlarms().findIndex(a => a.member === member); return at < 0 ? 999 : at; };
const isCalling = member => callAt(member) < 999;
function sorted(list, group) {
  const byName = (a, b) => a.name.localeCompare(b.name) || (a.member < b.member ? -1 : 1), order = activeGroups().map(g => g.id);
  const place = p => p.places.length ? Math.min(...p.places.map(x => order.indexOf(x.group.group))) : 99, far = p => whereIs(p.member, group).metres ?? -1;
  const by = { need: (a, b) => urgency(a) - urgency(b) || (urgency(a) === 0 ? Date.parse(a.heard) - Date.parse(b.heard) : 0) || byName(a, b),
    group: (a, b) => place(a) - place(b) || byName(a, b), far: (a, b) => far(b) - far(a) || byName(a, b), name: byName }[sort];
  return list.sort((a, b) => callAt(a.member) - callAt(b.member) || by(a, b));
}
const sortButton = (key, inGroup = false) => choice(key, 'Sort people', () => SORTS.filter(s => !inGroup || s.value !== 'group'), () => inGroup && sort === 'group' ? 'name' : sort, v => { sort = v; render(); });

// key: which table this is; found: the group's tab when it is one group's table.
function peopleTable(key, list, found = null) {
  const only = found?.group.group, heads = [['Name'], only ? null : ['Group', 'c-g'], ['Signal'], ['From server'], ['Last heard'], ['']].filter(Boolean);
  const rows = sorted(list, only).map(p => {
    const mine = found && p.places.find(x => x.group === found.group && x.g === found.g)?.m, links = p.places.map(x => x.m), late = isMissing(p.member, p.heard);
    const waiting = mine ? mine.connected === false : links.length > 0 && links.every(m => m.connected === false);
    return el('tr', { className: (isCalling(p.member) ? 'call ' : '') + (p.member === selected ? 'sel' : ''), data: { person: p.name } },
      el('td', {}, el('button', { type: 'button', className: 'pn', data: { key: key + p.member }, on: () => select(p.member) }, avatar(p.name, only ? [markOf(only)] : p.marks, isLate(p.heard)),
        el('span', { className: 'name' }, p.name, isCalling(p.member) ? ' ' : '', isCalling(p.member) ? el('small', { className: 'needs' }, 'Needs assistance') : ''), mine?.role === 'admin' ? el('small', {}, 'Runs the group') : null)),
      only ? null : el('td', { className: 'c-g' }, ...(p.places.length ? [dot(p.marks[0]), [...new Set(p.places.map(x => groupName(x.group)))].join(', ')] : [el('span', { className: 'mut' }, 'Not known')])),
      el('td', { data: { label: 'Signal' } }, ...signalCell(only ? mine : p.signal)),
      el('td', { data: { label: 'Direction' } }, ...whereCell(p.member, key + p.member, only)),
      el('td', { className: late ? 'late' : '', data: { label: 'Heard' } }, waiting ? el('span', { className: 'warn' }, 'Not connected yet') : p.heard ? ago(p.heard) : el('span', { className: 'mut' }, 'Not heard yet')),
      el('td', { className: 'ac' }, personMenu(key, p.member, p.name, only)));
  });
  for (const m of found?.group.members ?? []) if (isGateway(found.group, m)) rows.push(el('tr', { data: { person: m.name } },
    el('td', { colSpan: heads.length }, el('span', { className: 'pn' }, avatar(m.name), el('span', { className: 'name' }, m.name), el('small', {}, 'This Gateway' + (m.role === 'admin' ? ', runs the group' : ''))))));
  return el('table', { className: 'pt' }, el('thead', {}, el('tr', {}, ...heads.map(([text, cls = '']) => el('th', { scope: 'col', className: cls }, text)))), el('tbody', {}, ...rows));
}

const personMenu = (key, member, name, group) => menuButton({ key: 'more-' + key + member, label: 'More for ' + name, cls: 'mini', items: () => {
  const p = everyone().find(p => p.member === member), places = (p?.places ?? []).filter(x => !group || x.group.group === group);
  const removable = places.filter(({ g, group, m }) => group.admin && m.role !== 'admin' && !g.unsupported.includes('group.remove'));
  const trip = tripOf(member);
  return [trip ? { text: 'Is out: open', small: trip.backByUtc ? 'Back by ' + clockAndDay(trip.backByUtc) : 'No set time', icon: 'board', run: () => openTrip(trip.id) } : { text: 'Sign ' + name + ' out', small: 'Write down where they go', icon: 'board', run: () => openOut(member, name) },
    positionOf(member) ? { text: 'Show on map', icon: 'map', run: () => showOnMap(member) } : null,
    offersPrivate(member) ? { text: 'Message', small: 'Only they and admins see it', icon: 'chat', run: () => messagePerson(member) } : null,
    ...places.map(x => ({ text: 'Message ' + groupName(x.group), icon: 'chat', run: () => openFeed(x.group.group) })),
    ...removable.map((x, i) => [i ? null : 'line', { text: 'Remove from ' + groupName(x.group), bad: true, off: running || !x.g.connected, run: () => void removeMember(x.g, x.group, x.m) }]).flat(),
  ].filter(Boolean).map(item => item === 'line' ? null : item);
} }, icon('more'));

function compass(bearing) {
  const make = (tag, attributes) => { const node = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v); return node; };
  const svg = make('svg', { viewBox: '0 0 60 60', class: 'compass', 'aria-hidden': 'true' });
  svg.append(make('circle', { cx: 30, cy: 30, r: 27 }), make('path', { class: 'ticks', d: 'M30 3v6M30 51v6M3 30h6M51 30h6' }));
  if (bearing !== undefined) svg.append(make('path', { class: 'needle', transform: 'rotate(' + Math.round(bearing) + ' 30 30)', d: 'M30 10l7 24-7-4-7 4z' }));
  return svg;
}

// One person, on the right of the Map page, and of the Groups page for the group that is open there.
function personCard(key, group) {
  const p = selected && everyone().find(p => p.member === selected);
  if (!p || (group && !p.places.some(x => x.group.group === group))) return [];
  const position = positionOf(p.member, group), names = [...new Set(p.places.map(x => groupName(x.group)))], quiet = isMissing(p.member, p.heard), where = whereIs(p.member, group);
  const sharedIn = [...new Set(allGroups().filter(({ group }) => state.positions.some(x => x.member === p.member && x.group === group.group)).map(x => groupName(x.group)))];
  const line = (name, ...value) => el('div', {}, el('dt', {}, name), el('dd', {}, ...value));
  const trip = tripOf(p.member), waiting = p.places.filter(x => x.m.connected === false).map(x => groupName(x.group)), first = p.places[0]?.group;
  const open = offersPrivate(p.member) ? el('button', { type: 'button', className: 'btn pri', data: { key: 'message-' + key, at: p.member }, on: () => messagePerson(p.member) }, 'Message')
    : first ? el('button', { type: 'button', className: 'btn pri', data: { key: 'message-' + key, at: first.group }, on: () => openFeed(first.group) }, 'Message group') : el('span');
  const close = el('button', { type: 'button', className: 'ib', data: { key: 'close-' + key }, on: () => select(null) }, icon('x'));
  close.setAttribute('aria-label', 'Close');
  return [el('div', { className: p.marks.length ? 'g' + (group ? markOf(group) : p.marks[0]) : '' },
    el('header', {}, avatar(p.name, group ? [markOf(group)] : p.marks, isLate(p.heard)), el('div', {}, el('h3', {}, p.name), el('p', {}, names.join(', ') || 'Not in a group this server knows')), close),
    isCalling(p.member) ? el('p', { className: 'alert needs' }, icon('warn'), 'Needs assistance, asked ' + ago(openAlarms()[callAt(p.member)].lastAtUtc)) : null,
    quiet ? el('p', { className: 'alert' }, icon('warn'), 'Last heard ' + ago(p.heard)) : null,
    waiting.length ? el('p', { className: 'alert warn' }, icon('warn'), 'Not connected yet in ' + waiting.join(', ')) : null,
    el('div', { className: 'pcg' }, position && state.settings.location ? compass(where.bearing) : null, el('dl', {},
      line('From server', ...whereCell(p.member, key, group)), line('Signal', ...signalCell(p.signal)), line('Last heard', p.heard ? ago(p.heard) : 'Not heard yet'))),
    position || sharedIn.length || trip ? el('dl', { className: 'more' }, trip ? line('Out', (trip.backByUtc ? 'back by ' + clockAndDay(trip.backByUtc) : 'no set time') + (trip.where ? ', ' + trip.where : '')) : null, position ? line('In one place', stay(position)) : null, sharedIn.length ? line('Shares position in', sharedIn.join(', ')) : null) : null,
    el('footer', {}, open, personMenu('card-' + key, p.member, p.name)),
    el('small', {}, "Signal is from the last message the Gateway received directly from this person. Grey: more than 10 minutes old."))];
}

// Picked in a table, in a warning or on a map: their card opens and both maps go there.
function select(member, fromMap = false) {
  selected = member;
  if (member && byId('live').hidden && byId('people').hidden) showTab('live');
  const open = groupTabs().find(t => t.key === groupTab);
  if (member && !byId('people').hidden && open && !open.group.members?.some(m => m.member === member)) openGroupTab(EVERYONE);
  render();
  if (!fromMap) for (const frame of FRAMES) byId(frame).contentWindow?.postMessage({ type: 'show', id: member?.slice(0, 8) ?? null }, location.origin);
  const card = byId(byId('live').hidden ? 'group-person' : 'selected');
  if (member && innerWidth <= 1180) card.scrollIntoView({ block: 'nearest' });
  if (!member) document.querySelector('tr.sel button')?.focus();
}

// "Show on map": on a phone the map stays in view, with their card below it.
function showOnMap(member) {
  showTab('live');
  select(member);
  if (innerWidth <= 1180) byId('map-frame').scrollIntoView({ block: 'center' });
}

function notice(text, bad = false) {
  byId('notice').removeAttribute('data-lost');
  byId('notice').textContent = text;
  byId('notice').hidden = !text;
  byId('notice').classList.toggle('bad', bad);
}

// ---- talking to the server ----

async function call(path, options = {}) {
  const response = await fetch('/api/admin/v1/' + path, { cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    signal: AbortSignal.timeout(options.wait ?? 8000), method: options.method ?? 'GET',
    headers: { 'X-MeshTrail-Admin': '1', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}) });
  if (response.status === 204) return null;
  const answer = await response.json().catch(() => null);
  // Signing in without encryption was switched off while this page was open: its own sign-in is over too.
  const over = answer?.code === 'secure_page_needed' && path !== 'session';
  if (!response.ok) throw Object.assign(new Error(String(response.status)), { status: over ? 401 : response.status, code: answer?.code, wait: answer?.waitSeconds });
  return answer;
}

// Runs one command. Returns the board's answer, or { ok:false, code }.
async function ask(gateway, command, fields = {}) {
  try {
    return await call('gateway/commands', { method: 'POST', body: { gateway, command, ...fields }, wait: 90000 });
  } catch (error) {
    if (error.status === 401) { showSignIn(); return { ok: false, code: 'signed_out' }; }
    if (error.code) return { ok: false, code: error.code };
    // No answer from the server itself (no network, or the web front answered for it):
    // it may have got the request, so a change may have gone through.
    return { ok: false, code: 'no_server' };
  }
}

// A command someone pressed a button for. done(answer) runs before the page can be used again, to empty
// the box the command came from. An answer that comes after signing out is dropped.
async function act(doing, gateway, command, fields, done = () => {}) {
  if (running) return { ok: false, code: 'running' };
  running = true;
  const mine = signedIn;
  notice(doing);
  render();
  const answer = await ask(gateway, command, fields);
  running = false;
  if (mine !== signedIn) return { ok: false, code: 'signed_out' };
  notice(answer.ok ? '' : why(answer.code, command), !answer.ok);
  done(answer);
  await refresh();
  return mine === signedIn ? answer : { ok: false, code: 'signed_out' };
}

// How long the server has been running, for the corner of the page.
function upText(seconds) {
  const minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
  return minutes < 1 ? 'under 1 min' : hours < 1 ? minutes + ' min'
    : days < 1 ? hours + ' h ' + minutes % 60 + ' min' : days + (days === 1 ? ' day ' : ' days ') + hours % 24 + ' h';
}
function showUptime(data) {
  const box = byId('uptime'), known = Number.isFinite(data?.upSeconds);
  if (!box) return;
  box.hidden = !known;
  if (!known) return;
  box.textContent = 'Server up ' + upText(data.upSeconds);
  box.title = 'Running since ' + new Date(Date.parse(data.serverTimeUtc) - data.upSeconds * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

async function refresh() {
  const mine = signedIn, saves = settingsSaves, turn = ++stateAsked;
  try {
    const next = await call('gateway/state');
    if (mine !== signedIn) return; // asked before signing out: must not bring the page back
    if (turn < stateShown) return; // a later one is here already: this is how it was before a change
    stateShown = turn;
    if (saves !== settingsSaves) return; // it may still have the old settings; the save asks again
    clockOffset = Date.parse(next.serverTimeUtc) - Date.now();
    const first = state === null;
    state = next;
    if (first) showApp(); // which page is first depends on what the server is for
    const said = byId('notice').getAttribute('data-lost'); // what stood there before the server was silent
    if (said !== null) notice(said, Boolean(said));
    render();
    showUptime(next);
    void readDirect();
    if (!byId('gateway').hidden) void readNetwork();
    void checkDelivery();
  } catch (error) {
    if (mine !== signedIn) return;
    showUptime(null);
    if (error.status === 401) return showSignIn();
    if (error.status === 503) return showSignIn('Admin sign-in is switched off on this server.');
    if (state) {
      // A command that got no answer has said so already, and that message stays.
      const box = byId('notice'), said = !box.hidden && box.classList.contains('bad') ? box.textContent : '';
      if (box.getAttribute('data-lost') === null && said !== WHY.no_server) {
        notice((said ? said + ' ' : '') + 'The server did not answer. What you see may be out of date. Trying again…', true);
        box.setAttribute('data-lost', said); // that something was not done must not go away with this
      }
    } else showSignIn('The server did not answer. Try again.');
  }
}

// ---- reading the state ----

const runsGroups = () => state.gateways.filter(g => g.runsGroups);
const can = (g, command) => g.connected && !g.unsupported.includes(command);
const allGroups = () => state.gateways.flatMap(g => (g.groups ?? []).map(group => ({ g, group })));
const groupName = group => group.name ?? 'Unnamed group';

// The groups in use, once each when two Gateways are in the same one, in the order they are listed.
function activeGroups() {
  return onePerGroup(({ group }) => group.state === 'active').map(({ g, group }) => ({ id: group.group, name: groupName(group), mark: markOf(group.group), g, group }));
}
// With two Gateways in a group: the one that is still in it, runs it and is connected, in that order.
function onePerGroup(want) {
  const score = ({ g, group }) => (group.state === 'active' ? 4 : 0) + (group.admin ? 2 : 0) + (g.connected ? 1 : 0), best = new Map();
  for (const tab of groupTabs().filter(want)) if (!best.has(tab.group.group) || score(tab) > score(best.get(tab.group.group))) best.set(tab.group.group, tab);
  return [...best.values()];
}
// Each group keeps one color everywhere; the server remembers which.
const markOf = id => { const all = allGroups(), found = all.find(x => x.group.group === id); return found?.group.mark ?? Math.max(0, all.indexOf(found)) % 4; };

// ---- the frame: who is heard, the time, the Gateways ----

// Everyone in the active groups of a connected Gateway, once each: heard, quiet (the same rule as
// "Needs attention") or not known yet, as after a restart of the Gateway.
function heardCounts() {
  const people = new Map();
  for (const { g, group } of allGroups())
    if (g.connected && group.state === 'active')
      for (const m of group.members ?? []) if (!isGateway(group, m)) people.set(m.member, { member: m.member, at: lastHeard(m.member), linked: people.get(m.member)?.linked || m.connected !== false });
  const all = [...people.values()], late = all.filter(p => isMissing(p.member, p.at));
  const quiet = late.filter(p => p.linked).length, unknown = all.filter(p => !p.at).length + late.length - quiet;
  return { all: all.length, quiet, unknown, heard: all.length - quiet - unknown };
}

function renderFrame() {
  const first = isFamily() ? ['Home', '#i-home'] : isRescue() ? ['Search', '#i-rescue'] : ['Who is out', '#i-board'];
  for (const [part, text] of [['span', first[0]], ['use', first[1]]]) { const node = byId('tab-board').querySelector(part); if (part === 'use') node.setAttribute('href', text); else node.textContent = text; }
  byId('tab-board').title = first[0];
  const { all, quiet, unknown, heard } = heardCounts(), items = attention();
  const part = (n, text) => [el('b', {}, String(n)), ' ' + text];
  put('heard', ...(!state.gateways.some(g => g.connected) ? [el('button', { type: 'button', className: 'bad', data: { key: 'lost' }, on: () => showTab('gateway') }, 'No Gateway connected')]
    : all === 0 || isFamily() || isRescue() ? [] : [
      el('button', { type: 'button', className: quiet ? 'extra' : '', data: { key: 'heard' }, title: 'Heard in the last 30 minutes', on: () => openGroupTab(EVERYONE) }, ...part(heard, 'of ' + all + ' heard')),
      quiet ? el('button', { type: 'button', className: 'bad', data: { key: 'quiet' }, title: 'Not heard for more than 30 minutes', on: () => { showTab('live'); select(sorted(everyone().filter(p => isMissing(p.member, p.heard)))[0]?.member ?? null); } }, ...part(quiet, 'not heard')) : null,
      unknown ? el('span', { className: 'extra', title: 'Not heard since the Gateway started, or still connecting' }, ...part(unknown, 'not known yet')) : null,
    ].filter(Boolean)), ...boardFacts());
  put('side-gateways', ...(state.gateways.length ? [el('h2', {}, 'Gateways'),
    ...state.gateways.map(g => el('button', { type: 'button', data: { key: 'side-' + g.name }, on: () => showTab('gateway') }, el('span', { className: g.connected ? 'on' : 'lost' }, g.title),
      el('small', {}, g.connected ? agoShort(g.lastMessageUtc) : g.off ? 'Switched off' : 'Not connected')))] : []));
  put('bell-box', menuButton({ key: 'bell', label: items.length ? 'Needs attention: ' + items.length : 'Needs attention: nothing', head: 'Needs attention', note: 'Nothing right now.',
    items: () => attention().map(i => ({ text: i.title, small: i.detail, icon: 'warn', run: () => goTo(i) })) }, icon('bell'),
    items.length ? el('b', { className: 'cnt' + (items.some(i => i.bad) ? ' bad' : '') }, String(items.length)) : null));
  put('account-box', menuButton({ key: 'account', label: 'Admin', cls: 'acct', items: () => [{ text: 'Server settings', icon: 'server', run: () => showTab('settings') },
    { text: 'See the public view', icon: 'map', run: () => { location.href = '/map.html'; } }, null, { text: 'Sign out', run: () => void signOut() }] }, icon('user'), el('span', {}, 'Admin'), icon('down')));
  showClock();
}

// ---- the bars on top: someone needs assistance, and what is shown is old ----

const openAlarms = () => state?.alarms.filter(a => !a.confirmedAtUtc) ?? [];
const alarmKey = a => a.id + ':' + a.count; // they ask again: a new one for the sound

function alarmBar(a) {
  const position = positionOf(a.member), where = position && whereIs(a.member);
  const place = !position ? 'No place known.' : 'Last place ' + positionAge(position) + (where.metres === undefined ? '' : ': ' + where.text) + '.';
  const button = (key, text, run, cls = '') => el('button', { type: 'button', className: 'btn ' + cls, data: { key: key + '-' + a.id, asked: a.count }, on: run }, text);
  const group = groupNames.get(a.group), team = teamHelp(a.member);
  return el('div', { className: 'bar help' }, icon('warn'),
    el('div', {}, el('b', {}, a.name + ' needs assistance'), el('small', {}, [a.onlyPrivate ? 'In a private message' : group ? 'In ' + group : 'In a group', ' at ' + clockAndDay(a.lastAtUtc) + ', ' + ago(a.lastAtUtc),
      a.count > 1 ? ', asked ' + a.count + ' times since ' + clockAndDay(a.atUtc) : '', '. ', place, team ? ' ' + team + '.' : ''].join(''))),
    el('div', { className: 'row' }, position ? button('alarm-map', 'Show on map', () => showOnMap(a.member)) : null,
      offersPrivate(a.member) ? button('alarm-chat', 'Message', () => messagePerson(a.member))
        : reachable().some(g => g.id === a.group) ? button('alarm-chat', 'Message group', () => openFeed(a.group)) : null,
      button('alarm-ok', "I've got this", () => void confirmAlarm(a.id, a.count), 'yes')));
}

function renderBars() {
  const alarms = openAlarms(), late = lateTrips(), missed = missedTeams(), { lostUtc, sinceStart, part } = state.radio, lost = lostSearch(), bars = [...alarms.map(alarmBar), ...(lost ? [lostBar(lost)] : []), ...missed.map(missedBar), ...late.map(lateBar)];
  const old = (title, detail) => bars.push(el('div', { className: 'bar old' }, el('div', {}, el('b', {}, title + '.'), ' ' + detail)));
  if (bars.length) bars[0].lastChild.append(soundButton());
  if (lostUtc) old(sinceStart ? 'No radio since the server started at ' + clockAndDay(lostUtc) : 'No radio since ' + clockAndDay(lostUtc), 'Places are old, and no messages come in.');
  else if (part.length) old(part.map(p => p.name + ' has been off since ' + clockAndDay(p.sinceUtc)).join(', '), 'The places it gave are old.');
  put('bars', ...bars);
  const names = [...new Set(alarms.map(a => a.name))], say = [names.length ? names.join(' and ') + (names.length > 1 ? ' need assistance' : ' needs assistance') : '', lost ? lostTitle() : '', ...missed.map(missedTitle), ...late.map(lateTitle)].filter(Boolean).join('. ');
  if (byId('say').textContent !== say) byId('say').textContent = say; // read out once, not with every refresh
  document.title = say ? '\u26a0 ' + say : PAGE_TITLE;
}

// What sounds: calls for assistance, teams that missed a call, and who is late.
const sounding = () => [...openAlarms().map(alarmKey), ...(lostSearch() ? ['lost ' + lostSearch()] : []), ...missedTeams().map(missedKey), ...lateTrips().map(tripKey)];
function soundButton() {
  const on = sounding().some(key => !muted.has(key)), blocked = audio?.state !== 'running';
  return el('button', { type: 'button', className: 'btn', data: { key: 'sound', is: on ? (blocked ? 'blocked' : 'on') : 'off' }, on: () => {
    const now = sounding();
    if (on && !blocked) for (const key of now) muted.add(key); else { for (const key of now) muted.delete(key); ring(); }
    renderBars();
  } }, on && !blocked ? 'Mute here' : 'Turn on sound');
}

// Two tones, again and again until someone has it. A browser lets a page sound only after a click on it.
function ring() {
  if (!sounding().some(key => !muted.has(key))) return;
  if (!audio) { audio = new AudioContext(); audio.addEventListener('statechange', () => { if (state) renderBars(); }); }
  if (audio.state !== 'running') return void audio.resume().catch(() => {});
  for (const [i, pitch] of (openAlarms().some(a => !muted.has(alarmKey(a))) ? [880, 660, 880, 660] : [660, 520]).entries()) {
    const tone = audio.createOscillator(), loud = audio.createGain(), at = audio.currentTime + i * 0.22;
    tone.type = 'square';
    tone.frequency.value = pitch;
    loud.gain.setValueAtTime(0.18, at);
    loud.gain.setValueAtTime(0, at + 0.18);
    tone.connect(loud).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.2);
  }
}

async function confirmAlarm(id, count) {
  const mine = signedIn;
  let answer = null;
  try { answer = await call('alarms/confirm', { method: 'POST', body: { id: String(id), count: String(count) } }); }
  catch (error) { if (mine === signedIn && error.status === 401) return showSignIn(); }
  if (mine !== signedIn) return;
  notice(answer ? answer.ok ? '' : 'They asked again just now. Look at the alarm once more.' : 'The server did not answer, so the alarm is still on. Try again.', true);
  if (answer) await refresh();
}

// While nobody is signed in: what the open pages show.
async function watchOpen() {
  if (byId('signin').hidden) return;
  let data = null;
  try {
    const response = await fetch('/api/live/v1/positions', { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (response.ok) data = await response.json();
  } catch { /* the bar says so */ }
  if (!byId('signin').hidden) showBars(data);
}

function showClock() {
  byId('now').textContent = state ? new Date(serverNow()).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';
}

// ---- the pages ----

function render() {
  if (!state) return;
  for (const { group } of allGroups()) if (group.name) groupNames.set(group.group, group.name);
  renderBars();
  renderFrame();
  renderLive();
  renderBoard();
  renderBoardSettings();
  renderPeople();
  renderCreate();
  renderMessages();
  renderAnnounce();
  renderGateway();
  renderInvite();
  renderSettings();
  tellMaps();
}

const isQuiet = heard => serverNow() - Date.parse(heard) > QUIET_MS;
// Not heard, and it says something about them. While every Gateway they are reached through is off nobody can
// hear them, and one that was off for a while first needs time to hear everyone again.
function isMissing(member, heard) {
  if (isFamily() || isRescue() || !heard || !isQuiet(heard)) return false; // at home a radio is often off, and a search watches its teams; it shows in grey
  const on = allGroups().filter(({ group }) => group.state === 'active' && group.members?.some(m => m.member === member)).map(({ g }) => g);
  const sent = state.positions.filter(p => p.member === member); // in no known group: whoever sent their place
  return (on.length ? on : sent.length ? sent : state.gateways).some(x => x.hears);
}

// tab: where to do something about it; at: which group there; who: whose card to open. bad: red, for people not heard and a lost Gateway.
function attention() {
  const items = [];
  const add = (title, detail, tab = 'live', { bad = false, at = null, who = null, trip = null, team = null, set = null } = {}) => items.push({ title, detail, tab, bad, at, who, trip, team, set });
  const tabs = groupTabs(), tabOf = (g, group) => tabs.find(t => t.g === g && t.group === group)?.key;
  const quiet = new Map();
  const connected = state.gateways.filter(g => g.connected);
  if (state.storage.settingsLost) add('The settings were lost', "Their file on the server is damaged. People's positions are hidden from the public view until you check the Server page and save.", 'settings', { set: 'general' });
  if (state.storage.alarmsLostUtc) add('Calls for assistance may have been lost', 'Their file was damaged when the server started at ' + clockAndDay(state.storage.alarmsLostUtc) + '. Look through the messages from before that, and ask anyone you are not sure of.', 'messages', { bad: true });
  boardAttention(add);
  homeAttention(add);
  searchAttention(add);
  if (!state.storage.saving) add('Messages and positions are not being saved', 'They will be lost if the server restarts. Check that its disk is not full.');
  if (state.storage.lastBackupUtc && serverNow() - Date.parse(state.storage.lastBackupUtc) > BACKUP_LATE_MS)
    add('The daily backup is late', 'The last one was ' + ago(state.storage.lastBackupUtc) + '. Check the disk on the server.');
  const { jumped, behindUtc } = state.clock, off = Math.abs(clockOffset) > CLOCK_OFF_MS;
  if (off) add("The server's clock and this device's clock differ by " + span(clockOffset), 'The server says ' + clockAndDay(serverNow()) + ', this device ' + clockAndDay(Date.now()) + '. One of them is wrong. Times here come from the server.', 'settings', { set: 'general' });
  // This device agrees with the server, so the server's clock is right, unless both are the same computer.
  else if (behindUtc && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))
    add("The server's clock may be behind", 'It says ' + clockAndDay(serverNow()) + ', but it saved something at ' + clockAndDay(behindUtc) + '. Check its date and time.', 'settings', { set: 'general' });
  if (jumped) add("The server's clock moved " + (jumped.seconds > 0 ? 'ahead' : 'back') + ' by ' + span(jumped.seconds * 1000), 'At ' + clockAndDay(jumped.atUtc) + '. Times from before that may be wrong. It also happens when the server was paused.', 'settings', { set: 'general' });
  gatewayAttention(add);
  for (const g of connected) {
    if (!g.runsGroups) add(g.title + " can't run groups yet", 'Its firmware only passes on positions and messages. It needs a newer Gateway build.', 'gateway');
    else if (g.groups?.length === 0) add('No group yet', 'Create the first one under Groups.', 'people');
  }
  for (const { g, group } of allGroups()) {
    if (group.state === 'ended') add((group.name ?? 'A group') + ' has ended', 'It keeps its place on the Gateway until you clear it under Groups.', 'people', { at: tabOf(g, group) });
    if (group.state === 'left') add('The Gateway was removed from a group', 'Clear it under Groups to free its place.', 'people', { at: tabOf(g, group) });
    if (group.state !== 'active' || !g.connected) continue;
    for (const m of group.members ?? []) {
      if (isGateway(group, m)) continue;
      if (m.connected === false) add(m.name + ' is not connected in ' + group.name, 'Their radio and the Gateway have not finished connecting. Messages from here do not reach them yet.', 'people', { at: tabOf(g, group) });
      else quiet.set(m.member, { name: m.name, at: quiet.get(m.member)?.at ?? tabOf(g, group), groups: new Set([...(quiet.get(m.member)?.groups ?? []), group.name ?? 'an unnamed group']) });
    }
  }
  // Once per person, and only when no group has heard them.
  for (const [member, { name, at, groups }] of quiet) {
    const heard = lastHeard(member);
    if (isMissing(member, heard)) add(name + ' was last heard ' + ago(heard), 'In ' + [...groups].join(', ') + '.', 'live', { bad: true, at, who: member });
  }
  return items.sort((a, b) => b.bad - a.bad);
}

function goTo(item) {
  if (item.trip) openTrip(item.trip);
  else if (item.team) openTeam(item.team);
  else if (item.who) { showTab('live'); select(item.who); }
  else if (item.at) openGroupTab(item.at, true);
  else { if (item.set) showSet(item.set); showTab(item.tab, true); }
}

// ---- which groups the map and the messages show, kept on this device ----

const KEPT = { map: 'meshtrail-map-without', feeds: 'meshtrail-messages-without' }, without = {};
for (const [which, key] of Object.entries(KEPT)) {
  let ids = [];
  try { ids = JSON.parse(localStorage.getItem(key) ?? '[]'); } catch { /* no storage: it starts with all groups */ }
  without[which] = new Set(Array.isArray(ids) ? ids : []);
}
function leaveOut(which, id, out) {
  if (out) without[which].add(id); else without[which].delete(id);
  try { localStorage.setItem(KEPT[which], JSON.stringify([...without[which]])); } catch { /* it lasts until the page closes */ }
  render();
}
function groupPicker(which, groups) {
  const list = groups(), now = list.filter(g => !without[which].has(g.id));
  return list.length ? menuButton({ key: 'pick-' + which, label: 'Groups to show', multi: true, items: () => groups().map(g => {
    const on = !without[which].has(g.id);
    return { text: g.name, mark: g.mark, on, run: () => leaveOut(which, g.id, on) };
  }) }, el('span', { className: 'dd-v' }, now.length === list.length ? 'All groups' : now.length === 0 ? 'No groups' : now.length === 1 ? now[0].name : now.length + ' groups'), icon('down')) : null;
}
const onMap = () => { const list = activeGroups().filter(g => !without.map.has(g.id)); return { ids: list.map(g => g.id), all: list.length === activeGroups().length }; };

// The two framed maps: the groups to show, who is in which, and the server's place. Only this page tells them.
function tellMaps() {
  const list = activeGroups().map(({ id, name, mark }) => ({ id, name, mark })), members = {}, calls = openAlarms().map(a => a.member.slice(0, 8)), { ids, all } = onMap(), open = groupTabs().find(t => t.key === groupTab);
  for (const p of everyone()) if (p.places.length) members[p.member.slice(0, 8)] = [...new Set(p.places.map(x => x.group.group))];
  const say = (frame, show, all, calls, only) => byId(frame).contentWindow?.postMessage({ type: 'groups', groups: { show, all, calls, only, list, members, base: state.settings.location, units: state.settings.units } }, location.origin);
  // Whoever needs assistance shows on the map also when their group is not chosen there.
  say('map-frame', ids, all, calls);
  say('board-map', list.map(g => g.id), true, calls, [...isOut().flatMap(t => t.members.map(m => m.member)), ...(isFamily() ? residents().map(p => p.id) : []), ...signedInNow().map(p => p.member).filter(Boolean)].map(id => id.slice(0, 8)));
  if (open) say('group-map', [open.group.group], false, calls.filter(id => members[id]?.includes(open.group.group) || state.positions.some(p => p.member.startsWith(id) && p.group === open.group.group))); else say('group-map', list.map(g => g.id), true, calls);
}

let saving = false;
async function setReadOnly(group, on) {
  const mine = signedIn;
  saving = true;
  settingsSaves++;
  render();
  try {
    await call('settings', { method: 'PUT', body: { readOnlyMap: { group: group.group, on } } });
    if (mine !== signedIn) { saving = false; return; }
    for (const x of allGroups()) if (x.group.group === group.group) x.group.readOnlyMap = on; // the state may be a newer one
    notice('');
  } catch (error) {
    if (mine !== signedIn) { saving = false; return; }
    if (error.status === 401) { saving = false; return showSignIn(); }
    notice(error.code ? 'The server could not save this. Nothing was changed.' : 'The server did not answer, so this may not be saved. Check it before you try again.', true);
  }
  saving = false;
  settingsSaves++;
  render();
  if (menu?.multi) refillMenu(); else byKey(document, 'public-' + group.group)?.focus();
  await refresh();
}

function renderLive() {
  const items = attention(), { ids, all } = onMap();
  put('map-pick', groupPicker('map', activeGroups));
  put('map-tools', mapTools());
  put('selected', ...personCard('live'));
  put('attention', items.length === 0 ? el('p', { className: 'mut' }, 'Nothing right now.')
    : el('ul', { className: 'att' }, ...items.map((i, n) => el('li', { className: i.bad ? 'bad' : '' }, icon('warn'), el('div', {}, el('b', {}, i.title), el('small', {}, i.detail)),
      i.who || i.tab !== 'live' ? el('button', { type: 'button', className: 'btn sm', data: { key: 'alert-' + n, at: i.trip ?? i.who ?? i.at ?? i.tab }, on: () => goTo(i) }, i.who || i.trip ? 'Show' : 'Open') : null))));
  const answered = state.alarms.filter(a => a.confirmedAtUtc).map(a => ({ at: a.confirmedAtUtc, what: a.name + ' needed assistance at ' + clockAndDay(a.atUtc) + ', answered' }));
  const lines = state.events.slice(0, 8).map(e => {
    const where = groupNames.get(e.group) ?? 'a group';
    const what = e.kind === 'member.joined' ? (e.name ?? 'Someone') + ' joined ' + where
      : e.kind === 'member.left' ? (e.name ?? 'Someone') + ' left ' + where : where[0].toUpperCase() + where.slice(1) + ' ended';
    return { at: e.atUtc, what };
  }).concat(answered).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 8).map(e => el('li', {}, el('span', {}, e.what), el('time', { dateTime: e.at }, clockOrDay(e.at))));
  put('lately', lines.length ? el('ul', { className: 'rc' }, ...lines) : el('p', { className: 'mut' }, 'Joins, leaves, ended groups and answered alarms show here.'));
  const list = everyone().filter(p => isCalling(p.member) || (p.places.length ? p.places.some(x => ids.includes(x.group.group)) : all));
  put('live-sort', list.length > 1 ? sortButton('sort-live') : null);
  put('live-table', list.length ? peopleTable('live-', list) : el('p', { className: 'empty' }, !all && !ids.length ? 'No groups are shown. Choose one from the list above the map.'
    : activeGroups().length ? 'Nobody is in these groups yet.' : 'People show here once the Gateway has a group.'));
}

function toggleTable() {
  byId('table-toggle').textContent = byId('live').classList.toggle('notable') ? 'Show table' : 'Hide table';
}

// ---- the Groups page: the list, one group's people, its details ----

const EVERYONE = 'all';
let groupTab = EVERYONE;  // what is open: a key from groupTabs() or EVERYONE
let tabsBefore = [];      // [key, state] as last drawn, to find the next one when a group ends or goes
let opening = null;       // { key, until }: a group just created, not in the Gateway's list yet

// The group's id; when two Gateways are in the same group, the later one adds its name. In the order
// the Gateways first connected, so the list stays as it is.
function groupTabs() {
  const all = allGroups().sort((a, b) => Date.parse(a.g.connectedSinceUtc) - Date.parse(b.g.connectedSinceUtc));
  return all.map(({ g, group }, i) => {
    const same = all.filter(x => x.group.group === group.group), first = all.findIndex(x => x.group.group === group.group) === i;
    return { key: group.group + (first ? '' : '~' + encodeURIComponent(g.name)), g, group, on: same.length > 1 ? ' on ' + g.title : '' };
  });
}

// Which group to show. An open group that ended or went away gives way to the one after it.
function chooseGroupTab(tabs) {
  const keys = tabs.map(t => t.key);
  if (opening && keys.includes(opening.key)) { groupTab = opening.key; opening = null; }
  if (opening && Date.now() > opening.until) opening = null;
  // The first of two Gateways in a group left it: the other's tab now has the plain key.
  if (groupTab !== EVERYONE && !keys.includes(groupTab)) groupTab = tabs.find(t => t.key === groupTab.split('~')[0])?.key ?? groupTab;
  const open = tabs.find(t => t.key === groupTab), before = tabsBefore.findIndex(([key]) => key === groupTab);
  // While a command runs, its own message comes first; the change is noticed right after it.
  const endedNow = !running && open && open.group.state !== 'active' && tabsBefore[before]?.[1] === 'active';
  // Until a Gateway has said which groups it has, a linked or reopened group may still come.
  const known = state.gateways.some(g => g.connected || g.groups) && !state.gateways.some(g => g.connected && g.runsGroups && !g.groups);
  if (known && groupTab !== EVERYONE && (!open || endedNow)) {
    const usable = tabs.filter(t => t.key !== groupTab && (!endedNow || t.group.state === 'active'));
    const place = key => tabsBefore.findIndex(([k]) => k === key);
    const next = before < 0 ? usable[0] : usable.find(t => place(t.key) > before) ?? usable.at(-1);
    if (endedNow) {
      const name = open.group.name ?? groupNames.get(open.group.group) ?? 'a group';
      notice((open.group.state === 'left' ? 'The Gateway was removed from ' + name : name[0].toUpperCase() + name.slice(1) + ' has ended')
        + '. Open it in the list and clear it to free its place on the Gateway.');
    }
    groupTab = next?.key ?? EVERYONE;
  }
  if (!running) tabsBefore = tabs.map(t => [t.key, t.group.state]);
  return keys.includes(groupTab) ? groupTab : EVERYONE;
}

function openGroupTab(key, focus = false) {
  groupTab = key;
  opening = null;
  showTab('people');
  render();
  if (focus) byId('group-tabs').querySelector('[aria-current]')?.focus();
}

const tabName = group => group.state === 'left' ? 'Removed group' : groupName(group);
// What a group's list line, message column and card say about people not heard.
const quietIn = group => (group.members ?? []).filter(m => !isGateway(group, m) && m.connected !== false).filter(m => isMissing(m.member, lastHeard(m.member)));
const countIn = group => (group.members ?? []).filter(m => !isGateway(group, m)).length;

function renderPeople() {
  const tabs = groupTabs(), shown = chooseGroupTab(tabs), chosen = tabs.find(t => t.key === shown), everybody = everyone();
  const entry = (key, title, cls, name, ...small) => {
    const node = el('a', { href: '#people/' + key, className: cls, title, data: { key: 'tab-' + key },
      on: event => { if (event.ctrlKey || event.metaKey || event.shiftKey) return; event.preventDefault(); openGroupTab(key); } }, name, el('small', {}, ...small));
    if (key === shown) node.setAttribute('aria-current', 'true');
    return node;
  };
  put('group-tabs', entry(EVERYONE, 'Everyone', '', el('b', {}, 'Everyone'), plural(everybody.length, 'member', 'members') + ' in ' + plural(activeGroups().length, 'group', 'groups')),
    ...tabs.map(({ key, group, on }) => {
      const quiet = group.state === 'active' ? quietIn(group).length : 0, mark = markOf(group.group);
      return entry(key, tabName(group) + on + (group.state === 'ended' ? ' (ended)' : ''), 'g' + mark, el('b', {}, dot(mark), tabName(group) + on), group.state === 'active' ? plural(countIn(group), 'member', 'members') : group.state === 'ended' ? 'Ended' : 'Run by someone else',
        quiet ? ', ' : null, quiet ? el('em', {}, quiet + ' not heard') : null);
    }));
  byId('group-title').textContent = chosen ? tabName(chosen.group) + chosen.on : 'Everyone';
  const invitable = () => activeGroups().filter(({ g, group }) => group.admin && !g.unsupported.includes('group.invite'));
  const inviting = invitable().filter(x => !chosen || x.id === chosen.group.group), canInvite = x => !running && x.g.connected && (x.group.memberCount ?? 0) < state.limits.members;
  const inviteButton = inviting.length === 1 || chosen && inviting.length ? el('button', { type: 'button', className: 'btn pri', disabled: !canInvite(inviting[0]), data: { key: 'invite', at: inviting[0].id + inviting[0].g.name }, on: () => void inviteTo(inviting[0].id) }, icon('qr'), 'Invite')
    : inviting.length ? menuButton({ key: 'invite', cls: 'pri', items: () => invitable().map(x => ({ text: x.name, mark: x.mark, off: !canInvite(x),
      small: (x.group.memberCount ?? 0) >= state.limits.members ? 'Full' : '', run: () => void inviteTo(x.id) })) }, icon('qr'), 'Invite') : null;
  const people = chosen ? everybody.filter(p => p.places.some(x => x.group === chosen.group)) : everybody;
  put('group-tools', people.length > 1 ? sortButton('sort-group', Boolean(chosen)) : null, chosen?.group.state === 'active' || !chosen ? inviteButton : null,
    chosen?.group.state === 'active' && chosen.group.admin && !chosen.g.unsupported.includes('group.end') ? menuButton({ key: 'group-more', label: 'More for ' + tabName(chosen.group), cls: 'mini',
      items: () => groupTabs().filter(t => t.key === shown).map(({ g, group }) => ({ text: 'End group', bad: true, off: running || !g.connected, run: () => void endGroup(g, group) })) }, icon('more')) : null);
  put('group-notes', ...(chosen ? groupNotes(chosen) : []));
  put('groups', chosen ? (chosen.group.state === 'left' ? null : chosen.group.members?.length ? peopleTable('group-', people, chosen) : el('p', { className: 'empty' }, 'Reading the members from the Gateway\u2026'))
    : everybody.length ? peopleTable('group-', people) : el('div', { className: 'empty' }, el('p', {}, activeGroups().length ? 'Nobody has joined yet. Press Invite to add someone.' : 'No groups yet.'),
      activeGroups().length ? null : el('button', { type: 'button', className: 'btn pri', data: { key: 'create-first' }, on: openCreate }, 'Create group')));
  put('group-person', ...(chosen?.group.state === 'left' ? [] : personCard('group', chosen?.group.group)));
  put('group-details', chosen ? groupDetails(chosen) : null);
  if (!byId('people').hidden) keepHash();
}

// The Gateway's own row: the contract leaves "connected" out only there.
const isGateway = (group, m) => m.connected === null || (group.admin && m.role === 'admin');

function groupNotes({ key: id, g, group }) {
  const note = (text, button = null) => el('div', { className: 'note' }, el('p', {}, text), button), notes = [];
  if (!g.connected) notes.push(note('The Gateway is not connected. This is what it last said.'));
  if (group.state === 'left') notes.push(note('Someone else runs this group, and the Gateway was removed from it. Clear it to free its place.', forgetButton(id, g, group, 'this group')));
  if (group.state === 'ended') notes.push(endedNote(id, g, group, note));
  if (group.state === 'active' && !group.admin) notes.push(note('Someone else runs this group, so it can only be changed on their phone.'));
  if (group.state === 'active' && group.admin && (group.memberCount ?? 0) >= state.limits.members) notes.push(note('This group is full.'));
  return notes;
}

// The pane on the right. "Show on public map" is per group.
function groupDetails({ g, group }) {
  if (group.state === 'left') return null;
  const line = (name, value) => el('div', {}, el('dt', {}, name), el('dd', {}, value)), last = linesOf(group.group).at(-1), lost = state.storage.settingsLost;
  const runner = group.admin ? 'This server' : group.members?.find(m => m.role === 'admin')?.name ?? 'Someone else', offered = group.state === 'active' && group.rule !== 'off';
  const why = lost ? 'Save the location under Server first: the settings were lost.' : state.settings.positionsAdminsOnly ? 'Everyone is hidden there now (Server, Access).'
    : !g.positionGroups ? "This Gateway's firmware doesn't say which group a position is for, so nobody it hears shows on the public map. That needs newer firmware."
      : group.readOnlyMap ? 'Anyone on the Wi-Fi sees who shares a position in this group.' : 'Only admins see where the people in this group are.';
  return el('div', { className: 'gd' }, el('h2', {}, 'Group details'),
    offered ? el('div', { className: 'field' }, el('div', { className: 'fl' }, 'Show on public map', el('small', {}, why)),
      el('div', { className: 'fc' }, g.positionGroups ? toggle('public-' + group.group, 'Show on public map', group.readOnlyMap, saving || lost, on => void setReadOnly(group, on)) : null)) : null,
    el('dl', { className: 'kv' }, line('Members', (group.memberCount ?? 0) + ' of ' + state.limits.members + ', with the Gateway'), line('Location sharing', RULES[group.rule] ?? 'Not known'),
      line('Admin', runner), state.gateways.length > 1 ? line('Gateway', g.title) : null, line('Last message', last ? clockOrDay(last.at) : 'None yet')),
    el('button', { type: 'button', className: 'btn', data: { key: 'open-messages', at: group.group }, on: () => openFeed(group.group) }, 'Open messages'));
}

// Forgetting an ended group also drops the keys used to tell its members, so say who is left.
function endedNote(id, g, group, note) {
  const t = told.get(group.group);
  const others = Math.max(0, (group.memberCount ?? 1) - 1);
  const done = others === 0 || (t && t !== 'unknown' && t.delivered >= t.total);
  const text = done ? 'This group has ended and everyone was told. You can clear it.'
    : t && t !== 'unknown' ? 'This group has ended. ' + t.delivered + ' of ' + t.total + ' members have been told so far. Wait for the rest before you clear it.'
      : 'This group has ended. The Gateway is telling the members.';
  return note(text, forgetButton(id, g, group, group.name ?? 'this group', !done));
}

function forgetButton(id, g, group, name, early = false) {
  if (g.unsupported.includes('group.forget')) return null;
  return el('button', { type: 'button', className: early ? 'btn' : 'btn pri', disabled: running || !g.connected, data: { key: 'forget-' + id }, on: async () => {
    if (early && !await confirmed('Clear ' + name + ' now?', 'Some members have not been told that the group ended. If you clear it now, the Gateway can no longer tell them, and their phones keep showing the group.', 'Clear it anyway')) return;
    await act('Clearing the group…', g.name, 'group.forget', { group: group.group });
  } }, early ? 'Clear without waiting' : 'Clear from the Gateway');
}

function openCreate() {
  byId('create-note').textContent = '';
  byId('create-dialog').showModal();
  renderCreate();
  if (!byId('create-fields').hidden) byId('create-name').focus();
}

function renderCreate() {
  const ready = runsGroups().filter(g => can(g, 'group.create') && g.groups);
  const open = ready.filter(g => g.groups.length < state.limits.groups);
  put('create-room', ...createRoom(ready, open));
  byId('create-fields').hidden = open.length === 0;
  options('create-gateway', open.map(g => [g.name, g.title]));
  byId('create-gateway-label').hidden = open.length < 2;
  byId('create-go').hidden = open.length === 0;
  byId('create-go').disabled = running;
}

function createRoom(ready, open) {
  const say = text => el('p', { className: 'mut' }, text), places = state.limits.groups;
  if (ready.length === 0) {
    const connected = state.gateways.filter(g => g.connected);
    return [say(connected.some(g => g.runsGroups && !g.groups) ? 'Reading the groups from the Gateway\u2026'
      : connected.length ? "The connected Gateway's firmware can't create groups yet." : 'Connect a Gateway that can run groups first.')];
  }
  if (open.length) return [say(ready.map(g => (ready.length > 1 ? g.title + ': ' : '') + (g.groups.length === 0 ? 'No groups yet. The Gateway has ' + places + ' places.'
    : g.groups.length + ' of ' + places + ' places used.')).join(' '))];
  const spent = groupTabs().filter(({ g, group }) => ready.includes(g) && group.state !== 'active');
  return [el('p', { className: 'warn' }, 'All ' + places + ' places are used.'), say('A Gateway holds up to ' + places + ' groups. To free a place:'),
    ...(spent.length ? spent.map(({ key, group }) => el('p', {}, tabName(group) + (group.state === 'ended' ? ' has ended. ' : ': the Gateway was removed from it. '),
      el('button', { type: 'button', className: 'btn sm', data: { key: 'free-' + key }, on: () => { byId('create-dialog').close(); openGroupTab(key, true); } }, 'Open it to clear it')))
      : [el('ol', { className: 'steps' }, el('li', {}, "Open a group you don't need, press the three dots and End group."), el('li', {}, "Open it again once the members have been told, and press Clear from the Gateway.")),
        ready.some(g => g.groups.some(x => !x.admin)) ? say('A group someone else runs frees its place only after they end it or remove this Gateway.') : null])].filter(Boolean);
}

function options(id, pairs) {
  const select = byId(id), before = select.value;
  const next = pairs.map(([value, text]) => el('option', { value }, text));
  if ([...select.options].map(o => o.value + '\n' + o.textContent).join('\n') === next.map(o => o.value + '\n' + o.textContent).join('\n')) return;
  select.replaceChildren(...next);
  if (pairs.some(([value]) => value === before)) select.value = before;
}

function deliveryText(s) {
  if (s.uncertain) return 'May have been sent: the Gateway did not confirm it. Ask the group before you send it again.';
  if (s.sentTo === 0 && !s.noPair) return 'No one else was in the group.';
  const parts = [s.delivered !== null ? 'Reached ' + s.delivered + ' of ' + s.total : 'Sent to ' + plural(s.sentTo ?? 0, 'member', 'members')];
  if (s.failed) parts.push('did not reach ' + s.failed);
  if (s.noPair) parts.push(plural(s.noPair, 'member is', 'members are') + ' not connected to the Gateway yet');
  return parts.join('; ') + '.';
}

// ---- messages: a column for each group, and private chats with one person ----

let direct = { people: [], chats: [] };  // who can be written to, and the private chats
let talk = null;                          // the open private chat: { member, name }
let privateChat = null;                   // the same as last read: { member, why, texts }
const columns = new Map();                // group or member -> its column; one that is not shown keeps what was typed
const unsent = new Map();                 // member -> { text, id, after }: a text the server did not answer about
let asked = 0, applied = 0;               // the reads of the private chats, so a late answer never replaces a newer one
const personName = member => allGroups().flatMap(({ group }) => group.members ?? []).find(m => m.member === member)?.name
  ?? direct.chats.find(c => c.member === member)?.name ?? (talk?.member === member ? talk.name : null) ?? 'This person';
const offersPrivate = member => direct.people.some(p => p.member === member);
const linesOf = id => [
  ...state.texts.filter(t => t.group === id).map(t => ({ at: t.atUtc, from: t.from, text: t.text })),
  ...state.sent.filter(s => s.group === id).map(s => ({ at: s.atUtc, text: s.text, ours: true, note: deliveryText(s), bad: s.uncertain })),
].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

// A column stays the same element, so what is typed, the focus and the scrolling survive a refresh.
function column(key, member = null) {
  if (columns.has(key)) return columns.get(key);
  const send = el('button', { type: 'submit', className: 'btn pri' }, icon('send'));
  const c = { key, member, head: el('header'), list: el('ol'), foot: el('p', { className: 'why' }), quick: el('div', { className: 'chips quick' }), input: el('input', { autocomplete: 'off' }), send };
  c.form = el('form', { className: 'cmp' }, c.input, send);
  c.node = el('section', { data: { chat: key } }, c.head, c.list, c.foot, c.quick, c.form);
  c.input.addEventListener('input', () => renderCompose(c));
  c.form.addEventListener('submit', event => { event.preventDefault(); void sendText(c); });
  columns.set(key, c);
  return c;
}

const toEnd = c => { c.list.scrollTop = c.list.scrollHeight; };
const atEnd = c => c.list.scrollTop + c.list.clientHeight >= c.list.scrollHeight - 30;
// On the screen: most of it, because the columns also scroll sideways.
function inView(c) {
  if (document.hidden || !c.list.offsetParent) return false;
  const box = c.node.getBoundingClientRect(), all = byId('feeds').getBoundingClientRect();
  const middle = (box.left + box.right) / 2;
  return middle > all.left && middle < all.right;
}

function openChat(to) {
  if (talk?.member !== to.member) privateChat = null;
  talk = to;
  if (byId('messages').hidden) showTab('messages');
  renderMessages();
  byId('feeds').scrollLeft = 0;
  toUnread();
  void readDirect();
  columns.get(to.member).input.focus();
}

function closeChat() {
  const key = 'chat-' + talk?.member;
  talk = privateChat = null;
  renderMessages();
  byKey(byId('chat-people'), key)?.focus();
}

function openFeed(group) {
  if (without.feeds.has(group)) leaveOut('feeds', group, false);
  if (byId('messages').hidden) showTab('messages');
  renderMessages();
  const c = columns.get(group);
  c?.node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  c?.input.focus();
}

// A chat opens at the first text not read yet, so that one that is above the screen is not taken for read.
function toUnread() {
  const c = columns.get(talk?.member), count = direct.chats.find(x => x.member === talk?.member)?.unread;
  if (!c) return;
  const first = count && privateChat ? privateChat.texts.filter(t => t.theirs).slice(-count)[0] : null;
  const line = first && [...c.list.children].find(n => n.getAttribute('data-seq') === String(first.seq));
  if (line) c.list.scrollTop += line.getBoundingClientRect().top - c.list.getBoundingClientRect().top - 8; else toEnd(c);
}

const messagePerson = member => openChat({ member, name: personName(member) });

// The list with every refresh, and the open chat. Texts count as read once the end of the chat was on the screen.
async function readDirect() {
  const mine = signedIn, member = talk?.member, turn = ++asked;
  try {
    const [list, chat] = await Promise.all([call('direct'), member ? call('direct/chat', { method: 'POST', body: { member } }) : null]);
    if (mine !== signedIn || turn <= applied) return;
    applied = turn;
    const before = direct.chats.find(c => c.member === member)?.unread ?? 0;
    direct = list;
    const opened = chat && talk?.member === member && privateChat?.member !== member;
    if (chat && talk?.member === member) privateChat = chat;
    // The answer to a send was lost, but here it is: done, and the same words later are a new text.
    const kept = unsent.get(member);
    if (kept && chat?.texts.some(t => !t.theirs && t.text === kept.text && t.seq > kept.after)) { unsent.delete(member); sentFrom(member, kept.text); if (!running) notice(''); }
    const c = talk && columns.get(member), more = (list.chats.find(x => x.member === member)?.unread ?? 0) > before, wasAtEnd = c && atEnd(c);
    renderMessages();
    if (opened) toUnread();
    else if (more && wasAtEnd && c.list.offsetParent) toUnread(); // more than fits may have come while nobody looked
    renderLive();
    renderPeople();
    const row = direct.chats.find(c => c.member === member), last = privateChat?.texts.at(-1)?.seq;
    if (chat && row?.unread && talk?.member === member && inView(columns.get(member)) && atEnd(columns.get(member))) {
      await call('direct/read', { method: 'POST', body: { member, upTo: String(last) } });
      if (mine !== signedIn) return;
      applied = asked; // what was asked before this still counts them as new
      if (row.seq <= last) row.unread = 0;
      renderMessages();
      if (talk?.member !== member) void readDirect(); // another chat was opened, and its answer was dropped
    }
  } catch (error) {
    if (mine === signedIn && error.status === 401) showSignIn();
    // Otherwise the refresh of everything else has said that the server does not answer.
  }
}

const NOT_DELIVERED = {
  expired: 'Not delivered in 24 hours. It may still have arrived.',
  off: 'Not delivered: they turned off private messages.',
  removed: 'Not delivered: they are no longer in the group.',
  ended: 'Not delivered: the group ended.',
  restarted: 'Not delivered: their radio and the Gateway had to start over.',
};
// The app's words for the same thing.
const privateState = t => t.theirs ? null : t.state === 'sending' ? (t.retrying ? 'Failed sending. Will retry.' : 'Sending\u2026')
  : t.state === 'delivered' ? 'Delivered' : t.state === 'unknown' ? 'Not known if this arrived. Ask before you send it again.' : NOT_DELIVERED[t.reason] ?? 'Not delivered.';

function whyNotPrivate(why, name) {
  return { offline: 'The Gateway is not connected, so nothing can be sent now.',
    off: name + ' turned off private messages from this server.',
    app: 'The app on their phone needs an update before private messages can reach them.',
    unknown: 'Not possible yet. Their radio may need an update, or has not been heard since they joined.',
    unsupported: "This Gateway's firmware can't send private messages yet.",
    ended: 'The group has ended, so nothing can be sent. You can still read this chat.',
    gone: name + ' is no longer in a group this server runs, so nothing can be sent. You can still read this chat.' }[why] ?? 'Nothing can be sent now.';
}
const dayOf = utc => new Date(utc).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const clockOrDay = utc => dayOf(utc) === dayOf(serverNow()) ? clock(utc) : new Date(utc).toLocaleDateString([], { month: 'short', day: 'numeric' });

const chatGroups = () => onePerGroup(({ group }) => group.state !== 'left');
function renderMessages() {
  if (!state) return;
  const groups = chatGroups();
  const chats = direct.chats.map(c => ({ ...c, name: personName(c.member) }));
  if (talk && !chats.some(c => c.member === talk.member)) chats.unshift({ member: talk.member, name: personName(talk.member), last: null, unread: 0 });
  chats.sort((a, b) => callAt(a.member) - callAt(b.member));
  byId('private-chats').hidden = !chats.length && !direct.people.length;
  put('chat-people', ...(chats.length ? chats.map(c => {
    const line = isCalling(c.member) ? 'Needs assistance' : c.last ? (c.theirs ? '' : 'You: ') + c.last : 'No messages yet';
    const row = el('button', { type: 'button', className: isCalling(c.member) ? 'call' : '', data: { key: 'chat-' + c.member }, on: () => openChat({ member: c.member, name: personName(c.member) }) }, el('b', {}, c.name),
      c.atUtc ? el('time', { dateTime: c.atUtc }, clockOrDay(c.atUtc)) : el('span'), el('small', {}, line), c.unread ? el('span', { className: 'cnt new' }, String(c.unread)) : null);
    if (c.unread) row.setAttribute('aria-label', c.name + ', ' + plural(c.unread, 'new message', 'new messages') + '. ' + line);
    if (talk?.member === c.member) row.setAttribute('aria-current', 'true');
    return row;
  }) : [el('p', { className: 'mut' }, 'To write to one person, open them on the Map or under Groups and press Message.')]));
  const unread = direct.chats.reduce((sum, c) => sum + c.unread, 0);
  byId('unread').hidden = !unread;
  byId('unread').textContent = unread ? String(unread) : '';
  if (unread) byId('tab-messages').setAttribute('aria-label', 'Messages, ' + unread + ' new'); else byId('tab-messages').removeAttribute('aria-label');

  put('feed-pick', groupPicker('feeds', () => chatGroups().map(({ group }) => ({ id: group.group, name: groupName(group), mark: markOf(group.group) }))));
  const shown = groups.filter(({ group }) => !without.feeds.has(group.group));
  const wanted = [...(talk ? [column(talk.member, talk.member)] : []), ...shown.map(({ group }) => column(group.group))];
  for (const key of columns.keys()) if (!columns.get(key).member && !groups.some(({ group }) => group.group === key)) columns.delete(key); // what was typed for it must not go to another
  const box = byId('feeds'), nodes = wanted.map(c => c.node);
  if (nodes.length !== box.childElementCount || nodes.some((n, i) => box.children[i] !== n)) {
    const focus = document.activeElement, places = wanted.map(c => c.node.isConnected && !atEnd(c) ? c.list.scrollTop : null);
    box.replaceChildren(...nodes);
    wanted.forEach((c, i) => { if (places[i] === null) toEnd(c); else c.list.scrollTop = places[i]; });
    if (nodes.some(n => n.contains(focus))) focus.focus();
  }
  byId('no-feeds').hidden = wanted.length > 0;
  byId('feeds').hidden = !wanted.length;
  byId('no-feeds').textContent = groups.length ? 'No groups are shown. Choose one from the list at the top.' : 'Messages show here once the Gateway has a group.';
  for (const { group } of shown) renderFeed(column(group.group), group);
  if (talk) renderPrivate(column(talk.member));
}

function renderFeed(c, group) {
  const quiet = group.state === 'active' ? quietIn(group) : [], id = group.group;
  c.node.className = 'g' + markOf(id);
  c.input.setAttribute('aria-label', 'Message ' + groupName(group));
  c.input.placeholder = 'Message ' + groupName(group);
  fill(c.head, el('h2', {}, el('button', { type: 'button', className: 'name', data: { key: 'feed-' + id }, on: () => openGroupTab(id) }, groupName(group))),
    quiet.length ? el('button', { type: 'button', className: 'gone', data: { key: 'gone-' + id, at: quiet[0].member }, on: () => { showTab('live'); select(quiet[0].member); } }, quiet.length === 1 ? quiet[0].name + ' not heard' : quiet.length + ' not heard')
      : el('small', {}, group.state === 'active' ? plural(countIn(group), 'member', 'members') : 'Ended'));
  renderLines(c, linesOf(id), [markOf(id)]);
  renderCompose(c);
}

function renderPrivate(c) {
  const name = personName(c.member), close = el('button', { type: 'button', className: 'ib', data: { key: 'chat-close' }, on: closeChat }, icon('x')), marks = everyone().find(p => p.member === c.member)?.marks ?? [];
  close.setAttribute('aria-label', 'Close the chat with ' + name);
  c.input.setAttribute('aria-label', 'Private message to ' + name);
  c.input.placeholder = 'Message only ' + name;
  fill(c.head, el('h2', {}, name), el('small', {}, 'Private'), close);
  const lines = [], before = new Map();
  for (const t of privateChat?.texts ?? []) {
    // The boards began a new chat: usually because the person joined again.
    if (t.chat && before.has(t.group) && before.get(t.group) !== t.chat) lines.push({ line: 'New connection with ' + name + '. Messages above were sent over the earlier one.' });
    if (t.chat) before.set(t.group, t.chat);
    if (t.missing) lines.push({ line: plural(t.missing, 'message', 'messages') + ' before this one did not arrive.' });
    const again = !t.theirs && ['failed', 'unknown'].includes(t.state) && !privateChat.why;
    lines.push({ at: t.atUtc, from: name, text: t.text, ours: !t.theirs, note: privateState(t), bad: !t.theirs && t.state !== 'delivered' && (t.state !== 'sending' || t.retrying),
      again: again ? () => { c.input.value = t.text; c.input.focus(); renderCompose(c); } : null, seq: t.seq });
  }
  renderLines(c, lines, marks, privateChat ? 'No messages yet.' : 'Opening the chat\u2026');
  renderCompose(c);
}

function renderLines(c, lines, marks, none = 'No messages yet.') {
  const stay = atEnd(c) || !c.list.childElementCount;
  let day = null;
  fill(c.list, ...(lines.length ? lines.flatMap(l => {
    if (l.line) return [el('li', { className: 'line' }, l.line)];
    const first = dayOf(l.at) !== day && (day !== null || dayOf(l.at) !== dayOf(serverNow())) ? el('li', { className: 'line' }, dayOf(l.at)) : null;
    day = dayOf(l.at);
    return [first, el('li', { className: l.ours ? 'me' : '', data: l.seq ? { seq: String(l.seq) } : {} }, l.ours ? null : avatar(l.from, marks),
      el('div', {}, el('header', {}, el('b', {}, l.ours ? 'Server' : l.from), el('time', { dateTime: l.at }, clock(l.at))), el('p', {}, l.text),
        l.note ? el('small', { className: l.bad ? 'warn' : '', title: "It means their radio has the message, not that anyone read it." }, l.note, l.again ? ' ' : null, l.again ? el('button', { type: 'button', className: 'link', data: { key: 'again-' + l.seq }, on: l.again }, 'Write it again') : null) : null))];
  }).filter(Boolean) : [el('li', { className: 'line' }, none)]));
  if (stay) toEnd(c);
}

// The box, what is wrong with what is in it, or why nothing can be sent.
function renderCompose(c) {
  if (!state) return;
  const used = bytes(c.input.value), limit = state.limits.textBytes, found = c.member ? null : chatGroups().find(({ group }) => group.group === c.key);
  const stop = c.member ? (privateChat?.why ? whyNotPrivate(privateChat.why, personName(c.member)) : null) : whyNotGroup(found);
  c.foot.textContent = stop ?? (used > limit ? used + ' of ' + limit + ' used. Too long for one radio message.' : used > limit * .75 ? used + ' of ' + limit + ' used. Accented letters and emoji take more than one.' : '');
  c.foot.className = 'why' + (stop ? ' stop' : used > limit ? ' warn' : '');
  c.form.hidden = Boolean(stop);
  // Ready-made texts for a family or a search: a click fills the box, and it is sent from there.
  const quick = stop || c.input.value ? [] : isFamily() ? HOME_QUICK : isRescue() ? RESCUE_QUICK : [];
  if ([...c.quick.children].map(b => b.textContent).join('|') !== quick.join('|')) c.quick.replaceChildren(...quick.map(text => el('button', { type: 'button', className: 'chip', on: () => { c.input.value = text; renderCompose(c); c.input.focus(); } }, text)));
  c.send.setAttribute('aria-label', c.member ? 'Send to ' + personName(c.member) : 'Send to ' + (found?.group.name ?? 'the group'));
  c.send.disabled = running || Boolean(stop) || (c.member && !privateChat) || used > limit || !c.input.value.trim();
}
const whyNotGroup = found => !found ? 'This group is gone.' : found.group.state !== 'active' ? 'This group has ended.' : !found.group.admin ? 'Someone else runs this group, so nothing can be sent from here.'
  : !found.g.connected ? 'The Gateway is not connected.' : !can(found.g, 'group.send') ? "This Gateway's firmware can't send messages yet." : null;

// ---- one message to several groups ----

let announceTo = null, missedIt = []; // to: null for all, 'missed' for the groups that did not get the last one
const announced = () => reachable().filter(g => !announceTo || (announceTo === 'missed' ? missedIt.includes(g.id) : g.id === announceTo));
const reachable = () => activeGroups().filter(x => !whyNotGroup(x));
function renderAnnounce() {
  const list = reachable(), dialog = byId('announce');
  byId('announce-open').disabled = !list.length;
  if (!dialog.open) return;
  if (announceTo && announceTo !== 'missed' && !list.some(g => g.id === announceTo)) announceTo = null;
  put('announce-to', list.length ? choice('announce-to', 'Send to', () => [...(missedIt.length ? [{ value: 'missed', text: 'Those that missed it' }] : []), { value: null, text: 'All groups' }, ...reachable().map(g => ({ value: g.id, text: g.name, mark: g.mark }))], () => announceTo, v => { announceTo = v; renderAnnounce(); }) : null);
  const used = bytes(byId('announce-text').value), limit = state.limits.textBytes;
  byId('announce-note').textContent = !list.length ? 'No group can be reached right now.' : used + ' of ' + limit + ' used. Each group gets it as a message from the server.';
  byId('announce-note').className = used > limit ? 'warn' : 'hint';
  byId('announce-go').disabled = running || !announced().length || used > limit || !byId('announce-text').value.trim();
}

async function announce(event) {
  event.preventDefault();
  const text = byId('announce-text').value.trim(), to = announced(), missed = [], again = [];
  if (!text || !to.length || running || bytes(text) > state.limits.textBytes) return;
  running = true;
  render();
  const mine = signedIn;
  for (const { g, id, name } of to) {
    const answer = await ask(g.name, 'group.send', { group: id, text });
    if (mine !== signedIn) return void (running = false);
    const unsure = answer.code === 'uncertain' || answer.code === 'no_server';
    if (!answer.ok) missed.push(name + (unsure ? ' may not have got it' : ' did not get it'));
    if (!answer.ok && !unsure) again.push(id);
  }
  running = false;
  // The text stays for the groups that surely did not get it; sending again goes only to them.
  missedIt = again;
  announceTo = again.length ? 'missed' : null;
  if (!again.length) { byId('announce-text').value = ''; byId('announce').close(); }
  notice(missed.length ? 'The announcement: ' + missed.join('; ') + '.' + (missed.length > again.length ? ' Check their messages before you send it again.' : '') : '', true);
  await refresh();
}

const factLine = (name, value) => el('div', {}, el('dt', {}, name), el('dd', {}, value));

// ---- changes ----

function confirmed(title, body, yes) {
  const dialog = byId('confirm');
  byId('confirm-title').textContent = title;
  byId('confirm-body').textContent = body;
  byId('confirm-yes').textContent = yes;
  return new Promise(resolve => {
    let answer = false;
    byId('confirm-yes').onclick = () => { answer = true; dialog.close(); };
    byId('confirm-no').onclick = () => dialog.close();
    // The browser tells it a moment later: by then the next question can be open, and this is not its answer.
    dialog.onclose = () => { if (!dialog.open) resolve(answer); };
    dialog.showModal();
    byId('confirm-no').focus();
  });
}

async function removeMember(g, group, member) {
  if (!await confirmed('Remove ' + member.name + ' from ' + group.name + '?',
    'The Gateway stops sending to ' + member.name + ' right away and tells the other members. Anyone out of range may keep sending to '
    + member.name + ' until their radio gets the update. If a device was lost, treat messages sent before then as readable on it.', 'Remove ' + member.name)) return;
  await act('Removing ' + member.name + '…', g.name, 'group.remove', { group: group.group, member: member.member });
}

async function endGroup(g, group) {
  if (!await confirmed('End ' + group.name + '?', 'This ends the group for everyone in it. It cannot be started again.', 'End group')) return;
  await act('Ending the group…', g.name, 'group.end', { group: group.group });
}

async function createGroup(event) {
  event.preventDefault();
  const name = byId('create-name').value.trim();
  if (!name) return;
  if (bytes(name) > state.limits.nameBytes) { byId('create-note').textContent = 'That name is too long for the radio. Shorten it.'; return; }
  byId('create-note').textContent = '';
  const rule = byId('create').querySelector('input[name=rule]:checked').value;
  const answer = await act('Creating ' + name + '…', byId('create-gateway').value, 'group.create', { name, rule }, answer => {
    if (!answer.ok) { byId('create-note').textContent = why(answer.code); return; }
    byId('create-name').value = '';
    byId('create-dialog').close();
  });
  if (!answer.ok) return;
  opening = { key: answer.group, until: Date.now() + 30000 };
  showTab('people');
  render();
}

async function sendText(c) {
  const text = c.input.value.trim();
  if (!text || running || bytes(text) > state.limits.textBytes) return;
  if (c.member) return sendPrivate(c.member, text);
  const found = chatGroups().find(({ group }) => group.group === c.key);
  if (whyNotGroup(found)) return;
  // A text the server marked unsure is in the list with a warning; leaving it in the box would invite a second send.
  const answer = await act('', found.g.name, 'group.send', { group: c.key, text }, answer => { if (answer.ok || answer.code === 'uncertain') sentFrom(c.key, text); });
  if (answer.ok || answer.code === 'uncertain') toEnd(c);
  renderMessages();
}

// Empties the box it was typed in, unless something else was typed there meanwhile.
function sentFrom(key, text) {
  const c = columns.get(key);
  if (c && c.input.value.trim() === text) c.input.value = '';
}

async function sendPrivate(member, text) {
  if (running) return;
  // The same id when it is pressed again after no answer, so the server keeps it once.
  let kept = unsent.get(member);
  if (kept?.text !== text) unsent.set(member, kept = { text, after: privateChat?.member === member ? privateChat.texts.at(-1)?.seq ?? 0 : Infinity, id: [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('') });
  running = true;
  const mine = signedIn;
  notice('');
  render();
  let answer;
  try { answer = await call('direct/send', { method: 'POST', body: { member, text, id: kept.id } }); }
  catch (error) { answer = { ok: false, code: error.status === 401 ? 'signed_out' : 'no_server' }; }
  running = false;
  if (mine !== signedIn) return;
  if (answer.code === 'signed_out') return showSignIn();
  // No answer, but the list has shown meanwhile that the server has it.
  if (answer.code === 'no_server' && unsent.get(member) !== kept) answer = { ok: true };
  if (answer.ok) { unsent.delete(member); applied = asked; sentFrom(member, text); if (columns.has(member)) toEnd(columns.get(member)); }
  else notice(answer.code === 'no_server' ? 'The server did not answer. Press Send again; it will not be sent twice.'
    : answer.code === 'full' ? 'Too many messages are already waiting for ' + personName(member) + '. Wait until some have arrived.'
      : answer.code === 'not_saved' ? 'The server could not store the message, so it was not sent. Check that its disk is not full.'
        : whyNotPrivate(answer.code, personName(member)), true);
  render();
  await readDirect();
}

// Asks how far recent texts and ended groups got: one question at a time, each at most every 10 s.
let checking = false;
async function checkDelivery() {
  if (checking || running || document.hidden) return;
  const due = key => Date.now() - (askedAt.get(key) ?? 0) >= 10000;
  const texts = state.sent.filter(s => s.canAsk && !noDelivery.has(s.id) && due(s.id) && serverNow() - Date.parse(s.atUtc) < DELIVERY_FOR_MS
    && (s.delivered === null || s.delivered + (s.failed ?? 0) + (s.noPair ?? 0) < s.total)
    && state.gateways.some(g => g.name === s.gateway && can(g, 'group.delivery')));
  const ended = allGroups().find(({ g, group }) => group.state === 'ended' && can(g, 'group.delivery') && due(group.group) && told.get(group.group) !== 'unknown'
    && !(told.get(group.group)?.delivered >= told.get(group.group)?.total));
  if (!texts.length && !ended) return;
  // The one asked longest ago goes first, so texts cannot keep an ended group waiting.
  const asked = key => askedAt.get(key) ?? 0;
  let text = texts.sort((a, b) => asked(a.id) - asked(b.id))[0];
  if (ended && (!text || asked(ended.group.group) <= asked(text.id))) text = null;
  checking = true;
  try {
    const key = text ? text.id : ended.group.group;
    askedAt.set(key, Date.now());
    const answer = await ask(text ? text.gateway : ended.g.name, 'group.delivery', { group: text ? text.group : key, number: text ? text.number : '0' });
    if (text) { if (answer.code === 'not_found') noDelivery.add(key); }
    else if (answer.ok) told.set(key, { delivered: answer.delivered, total: answer.total });
    else if (answer.code === 'not_found') told.set(key, 'unknown');
  } finally { checking = false; }
}

// ---- inviting ----

function drawQr(text, canvas = byId('qr')) {
  const qr = qrcode(0, 'L');
  qr.addData(text, 'Byte');
  qr.make();
  const size = qr.getModuleCount(), quiet = 4, scale = 6;
  canvas.width = canvas.height = (size + quiet * 2) * scale;
  const ink = canvas.getContext('2d');
  ink.fillStyle = '#fff';
  ink.fillRect(0, 0, canvas.width, canvas.height);
  ink.fillStyle = '#000';
  for (let row = 0; row < size; row++)
    for (let col = 0; col < size; col++)
      if (qr.isDark(row, col)) ink.fillRect((col + quiet) * scale, (row + quiet) * scale, scale, scale);
}

function clearInvite() {
  byId('invite-text').value = '';
  const canvas = byId('qr');
  canvas.width = canvas.height = 0;
}

function inviteTo(id) {
  const found = activeGroups().find(x => x.id === id);
  if (found) return openInvite(found.g, found.group);
}

async function openInvite(g, group) {
  const asked = Date.now();
  const answer = await act('Making an invite…', g.name, 'group.invite', { group: group.group });
  if (!answer.ok) { if (byId('invite').open) byId('invite').close(); return; }
  // Counted from when we asked, so the screen never says there is time left when there is none.
  invite = { gateway: g.name, group: group.group, name: group.name, until: asked + answer.expiresIn * 1000,
    before: new Set((group.members ?? []).map(m => m.member)), joined: [] };
  byId('invite-title').textContent = 'Invite to ' + group.name;
  byId('invite-text').value = answer.code;
  byId('invite-copy').textContent = 'Copy invite text';
  drawQr(answer.code);
  if (!byId('invite').open) byId('invite').showModal();
  renderInvite();
}

function renderInvite() {
  if (!invite) return;
  const found = allGroups().find(({ g, group }) => g.name === invite.gateway && group.group === invite.group);
  for (const m of found?.group.members ?? [])
    if (!invite.before.has(m.member)) { invite.before.add(m.member); invite.joined.push(m.name); invite.done = true; }
  const left = Math.ceil((invite.until - Date.now()) / 1000), live = left > 0 && !invite.done;
  byId('invite-live').hidden = !live;
  if (live) byId('invite-left').textContent = 'Works for ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
  else clearInvite();
  const room = found?.group.state === 'active' && (found.group.memberCount ?? 0) < state.limits.members;
  const note = invite.done ? invite.joined.join(' and ') + ' joined ' + invite.name + '.' + (room ? '' : ' The group is full now.')
    : live ? '' : 'This invite has ended. A phone that scanned it in time may still finish joining.';
  if (byId('invite-note').textContent !== note) byId('invite-note').textContent = note;
  byId('invite-copy').hidden = !live;
  byId('invite-again').hidden = live || !room;
  byId('invite-again').disabled = running;
}

// The older way first: browsers only allow the clipboard API on https pages, and this one is not.
async function copyInvite() {
  const box = byId('invite-text');
  let done = false;
  box.focus();
  box.select();
  try { done = document.execCommand('copy'); } catch { /* try the other way */ }
  if (!done && window.isSecureContext) try { await navigator.clipboard.writeText(box.value); done = true; } catch { /* say so below */ }
  byId('invite-copy').textContent = done ? 'Copied' : 'Press Ctrl+C to copy';
  setTimeout(() => { byId('invite-copy').textContent = 'Copy invite text'; }, 3000);
}

// ---- the Server page ----

// The number, with its label (1.0.0-dev), comes from wwwroot/version.json, through the server.
// An older server, put back while this page is open, does not send it.
function versionText(version, long) {
  const { number, build } = version ?? {};
  if (!number) return long ? 'Version not known.' : 'Not known';
  return long ? 'Version ' + number + (build ? ' (' + build + ')' : ', build not known') : number;
}

function showSet(id, focus = false) {
  for (const tab of SET_TABS) {
    const button = byId('set-' + tab);
    button.setAttribute('aria-selected', String(tab === id));
    button.tabIndex = tab === id ? 0 : -1;
    byId('panel-' + tab).hidden = tab !== id;
    if (tab === id && focus) button.focus();
  }
  if (id === 'map' && state) void readMaps();
  if (id === 'access' && state) void readSecure();
  if (id === 'firmware' && state) renderFirmware();
  if (state && !byId('settings').hidden) keepHash();
}

// ---- the encrypted pages ----

const encrypted = location.protocol === 'https:';
const webAddress = () => secure?.addresses.includes(location.hostname) ? location.hostname : secure?.addresses[0];
const securePage = () => 'https://' + webAddress() + (secure.port === 443 ? '' : ':' + secure.port) + '/admin.html';
// Opened by a name or through localhost, this page's own address may mean nothing to another device.
const setupPage = () => encrypted || !secure?.addresses.includes(location.hostname) ? 'http://' + webAddress() + '/setup.html' : location.origin + '/setup.html';

async function readSecure() {
  try {
    const response = await fetch('/api/web/v1/secure', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(8000) });
    if (response.ok) secure = await response.json();
  } catch { /* the page then says nothing about it */ }
  renderPlain();
  if (state) renderWeb();
}

// Above the box for the code, on a page that is not encrypted. On the server itself nothing goes over the Wi-Fi.
function renderPlain() {
  const here = globalThis.isSecureContext, closed = !encrypted && !here && secure?.plainSignIn === false;
  for (const id of ['code-box', 'code-show', 'signin-go', 'code-note']) byId(id).hidden = closed;
  byId('code').disabled = closed;
  byId('plain').hidden = encrypted || here || !secure;
  if (byId('plain').hidden) return;
  put('plain', el('b', {}, closed ? 'Sign in on the secure page' : "This page isn't encrypted"),
    el('p', {}, closed ? 'This server takes the admin code only there. A new phone or computer has to be set up once.' : 'Somebody on this Wi-Fi could read the code you type.' + (secure.ready ? '' : " The server's encrypted pages aren't ready yet.")),
    secure.ready ? el('div', { className: 'row' }, closed ? el('a', { className: 'btn pri', href: securePage() }, 'Open the secure page') : null, el('a', { className: 'btn', href: '/setup.html' }, 'Set up this device')) : null);
}

function renderWeb() {
  const ready = secure?.ready === true, plain = state.settings.plainSignIn, problem = state.web?.problem;
  byId('web-this').textContent = location.origin + (encrypted ? ', encrypted.' : ', not encrypted.')
    + (ready || !problem || problem === 'off' ? '' : problem === 'no_address' ? " The server doesn't know its own address yet, so there is no secure page." : " The server's certificate can't be used, so there is no secure page. The installation guide says what to do.");
  put('web-device', encrypted ? el('span', { className: 'done' }, 'Encrypted') : ready ? el('a', { className: 'btn', href: '/setup.html' }, 'Set up this device') : null);
  byId('web-other').textContent = ready ? 'On that device, open ' + setupPage() + ' and follow the steps.' : 'Not possible until the secure page works.';
  put('web-add', ready ? el('button', { type: 'button', className: 'btn', data: { key: 'web-add' }, on: openAddDevice }, 'Show the QR code') : null);
  byId('web-plain-why').textContent = !plain ? 'Off. The admin code is taken only on the secure page.'
    : 'Switch it off when every device you manage the server from is set up. If the secure page ever stops answering, the installation guide says how to get back in.' + (encrypted ? '' : " You can only do that on the secure page, so you can't lock yourself out.");
  put('web-plain', el('button', { type: 'button', className: 'btn', disabled: saving || (plain && !encrypted), data: { key: 'web-plain' }, on: () => void switchPlain(!plain) }, plain ? 'Switch off' : 'Switch on'));
}

// A page behind a clicked-away warning is encrypted too, but this device may not open it again. Only the person knows.
async function switchPlain(on) {
  if (!on && !await confirmed('Switch off sign-in without encryption?', 'Did this page open without a warning from the browser? If you clicked past one, set up this device first. After this, only devices that are set up can sign in.', 'Switch off')) return;
  await saveSettings({ plainSignIn: on });
}

// The code only from an encrypted page (the server sends it nowhere else); without it, the server's own screen has it.
function codeLines(check) {
  return el('dl', { className: 'codes' }, el('dt', {}, 'Phone or Mac'), el('dd', {}, check.others), el('dt', {}, 'Windows'), el('dd', {}, check.windows));
}
function openAddDevice() {
  byId('setup-address').textContent = setupPage();
  drawQr(setupPage(), byId('setup-qr'));
  put('setup-codes', state.web?.check ? el('p', {}, 'It asks you to compare a check code. This is the right one:') : el('p', {}, "It asks you to compare a check code. The screen connected to the server shows it."), state.web?.check ? codeLines(state.web.check) : null);
  byId('add-device').showModal();
}

const settingsPlace = () => byId('lat').value + '|' + byId('lon').value;
const UNITS = [{ value: 'miles', text: 'Miles and feet' }, { value: 'km', text: 'Kilometres and metres' }];

function renderSettings() {
  renderUse();
  const { lastBackupUtc: last, saving: kept, settingsLost: lost } = state.storage, { location: place, positionsAdminsOnly } = state.settings, connected = state.gateways.filter(g => g.connected).length;
  // After lost settings the place has to be looked at and saved again.
  if (lost && byId('settings-form').hidden) editPlace(false, false);
  put('place', menuButton({ key: 'place', label: 'Location', items: () => [{ text: 'Pick on the map', icon: 'map', run: () => editPlace(true) }, { text: 'Type the coordinates', run: () => editPlace() },
    ...(state.settings.location ? [null, { text: 'Remove the location', bad: true, off: saving, run: () => { closePlace(); void saveSettings({ location: null }); } }] : [])] },
    el('span', { className: 'dd-v' }, place ? 'Set on the map' : 'Not set'), icon('down')));
  put('units', choice('units', 'Distance units', () => UNITS, () => state.settings.units, v => void saveSettings({ units: v })));
  renderWeb();
  put('seen', toggle('seen', 'Show positions only to admins', positionsAdminsOnly, saving, on => void saveSettings({ positionsAdminsOnly: on })));
  const choosable = activeGroups().filter(x => x.g.positionGroups && x.group.rule !== 'off'), open = choosable.filter(x => x.group.readOnlyMap);
  byId('public-groups-why').textContent = choosable.length ? '' : activeGroups().length ? "Needs newer Gateway firmware. Until then nobody shows on the public map." : 'No groups yet.';
  put('public-groups', choosable.length ? menuButton({ key: 'public-groups', label: 'Groups on the public map', multi: true, items: () => activeGroups().filter(x => x.g.positionGroups && x.group.rule !== 'off')
    .map(x => ({ text: x.name, mark: x.mark, on: x.group.readOnlyMap, off: saving || lost, run: () => void setReadOnly(x.group, !x.group.readOnlyMap) })) },
    el('span', { className: 'dd-v' }, open.length === choosable.length ? 'All groups' : open.length === 0 ? 'No groups' : open.length === 1 ? open[0].name : open.length + ' groups'), icon('down')) : null);
  put('backup', el('b', {}, last ? 'Last made ' + ago(last) : 'None yet'));
  renderMaps();
  renderFirmware();
  byId('version').textContent = versionText(state.version, true);
  put('health', factLine('Version', versionText(state.version)), Number.isFinite(state.upSeconds) ? factLine('Running for', upText(state.upSeconds)) : null, factLine('Gateways', connected + ' connected'), factLine('Last backup', last ? clockOrDay(last) : 'None yet'),
    factLine('Messages', kept ? 'Being saved' : 'Not being saved'), factLine('Clock', clock(serverNow()) + (Math.abs(clockOffset) > CLOCK_OFF_MS ? ', differs from this device' : ', same as this device')), factLine('Address', location.host));
  const advice = (title, detail) => el('li', {}, icon('warn'), el('div', {}, el('b', {}, title), el('small', {}, detail)));
  put('advice', encrypted ? null : advice("Web access isn't encrypted", 'Set up this device under Access'), advice('Backups stay on this disk', 'Copy them to another computer to keep them safe'));
  // The boxes follow the server (someone may save from another device) until they are edited.
  if (placeShown !== null && settingsPlace() !== placeShown) return;
  byId('lat').value = place ? String(place.lat) : '';
  byId('lon').value = place ? String(place.lon) : '';
  placeShown = settingsPlace();
}

// The marks phones and web pages use for degrees, minutes and seconds, as one kind.
const plainMarks = text => text.trim().toUpperCase().replace(/[\u00ba\u02da]/g, '\u00b0').replace(/[\u2032\u2018\u2019\u00b4`]/g, "'")
  .replace(/[\u2033\u201c\u201d]|''/g, '"').replace(/\u2212/g, '-');

// One coordinate in decimal degrees, or null: "36.5", "-45.7", "45.7 W", 12\u00b034'56.7"N, "N 12 34.5".
// Minutes need a degree sign or a compass letter, so that "10 20" is never taken for one coordinate.
function degrees(text, limit) {
  const parts = plainMarks(text).match(/^([NSEW]?)\s*([+-]?)(\d{1,3}(?:\.\d+)?)(\s*\u00b0\s*|\s+|(?=[NSEW]|$))(?:(\d{1,2}(?:\.\d+)?)(\s*'\s*|\s+|(?=[NSEW]|$))(?:(\d{1,2}(?:\.\d+)?)\s*"?\s*)?)?([NSEW]?)$/);
  if (!parts) return null;
  const [, front, sign, whole, mark, minutes, , seconds, back] = parts, letter = front || back;
  if ((front && back) || (letter && (sign || (limit === 90 ? 'EW' : 'NS').includes(letter)))) return null;
  if (minutes && ((!letter && !mark.includes('\u00b0')) || whole.includes('.') || Number(minutes) >= 60)) return null;
  if (seconds && (minutes.includes('.') || Number(seconds) >= 60)) return null;
  const size = Number(whole) + Number(minutes ?? 0) / 60 + Number(seconds ?? 0) / 3600;
  const value = size && (sign === '-' || letter === 'S' || letter === 'W') ? -size : size;
  return size <= limit ? Number(value.toFixed(6)) : null;
}

function typedPlace([latBox, lonBox] = ['lat', 'lon']) {
  const lat = degrees(byId(latBox).value, 90), lon = degrees(byId(lonBox).value, 180);
  return lat === null || lon === null ? null : { lat, lon };
}

function settingsNote(text, bad = false) {
  byId('settings-note').textContent = text;
  byId('settings-note').className = bad ? 'warn' : '';
}

// Both coordinates in one box fill both: "10.1, 20.2", or 12\u00b034'56.7"N 65\u00b043'21.0"W as Google
// Maps copies them, in either order. "36,5" and "36,5N"
// are left alone: that may be a decimal comma.
function splitPair(id, [latBox, lonBox]) {
  const text = plainMarks(byId(id).value);
  const comma = text.match(/^([^,;]+)([,;]\s*)([^,;]+)$/);
  const letters = comma && /[NSEW]/.test(comma[1]) && /[NSEW]/.test(comma[3]);
  let both = comma && (/\s/.test(comma[2]) || letters || (comma[1].includes('.') && comma[3].includes('.'))) ? [comma[1], comma[3]] : null;
  both ??= text.match(/^([^NSEW]+[NSEW])\s*([^NSEW]+[NSEW])$/)?.slice(1) ?? text.match(/^([NSEW][^NSEW]+)([NSEW][^NSEW]+)$/)?.slice(1) ?? null;
  if (!both) return;
  if (/[EW]/.test(both[0]) && /[NS]/.test(both[1])) both.reverse();
  byId(latBox).value = both[0].trim();
  byId(lonBox).value = both[1].trim();
}

// Once typed or pasted, the boxes show decimal degrees. What cannot be read stays as it is.
function tidyPlace(id, boxes = ['lat', 'lon']) {
  splitPair(id, boxes);
  for (const [box, limit] of [[boxes[0], 90], [boxes[1], 180]]) {
    const value = degrees(byId(box).value, limit);
    if (value !== null && /[^\d.+\s-]/.test(byId(box).value)) byId(box).value = String(value);
  }
}

// The place is typed or picked in a form under its row; closed, it follows the server again.
function editPlace(pick = false, focus = true) {
  byId('settings-form').hidden = false;
  if (pick === byId('pick-box').hidden) togglePick();
  if (focus && !pick) byId('lat').focus();
}

function closePlace() {
  byId('settings-form').hidden = true;
  if (!byId('pick-box').hidden) togglePick();
  placeShown = null;
  if (state) renderSettings();
}

async function savePlace(event) {
  event.preventDefault();
  for (const box of ['lat', 'lon']) tidyPlace(box);
  const empty = !byId('lat').value.trim() && !byId('lon').value.trim(), place = typedPlace(), sent = settingsPlace();
  if (!empty && !place) return settingsNote('Check the coordinates. They look like 12.34567 and -45.67891, or 12\u00b034\'56.7"N and 45\u00b040\'44.1"W.', true);
  await saveSettings({ location: empty ? null : place }, () => { if (settingsPlace() === sent) closePlace(); else placeShown = sent; }); // an edit made since then stays open
}

// Only what was changed; the rest stays as the server has it. After lost settings, all of it, so that they count as checked.
async function saveSettings(change, saved = () => {}) {
  const now = state.settings, body = state.storage.settingsLost ? { location: typedPlace(), units: now.units, positionsAdminsOnly: now.positionsAdminsOnly, plainSignIn: now.plainSignIn, ...change } : change;
  const mine = signedIn;
  saving = true;
  settingsSaves++;
  settingsNote('');
  try {
    await call('settings', { method: 'PUT', body });
    saving = false;
    settingsSaves++;
    if (mine !== signedIn) return false;
    if (state) Object.assign(state.settings, body);
    settingsNote('Saved.');
    saved();
    await refresh();
    return true;
  } catch (error) {
    saving = false;
    settingsSaves++;
    if (mine !== signedIn) return false;
    if (error.status === 401) { showSignIn(); return false; }
    settingsNote(error.code === 'not_saved' ? 'The server could not store the settings. Nothing was changed.' : 'The server did not answer. Try again.', true);
    for (const box of ['units', 'seen']) put(box); // back to what the server has
    render();
    return false;
  }
}

function togglePick() {
  const show = byId('pick-box').hidden;
  byId('pick-box').hidden = !show;
  byId('pick').textContent = show ? 'Close the map' : 'Pick on the map';
  if (show) byId('pick-frame').setAttribute('src', '/map.html#pick');
  else byId('pick-frame').removeAttribute('src');
}

// The framed maps: who was picked, and which spot was clicked.
function fromMap(event) {
  if (event.origin !== location.origin || !state) return;
  const message = event.data ?? {}, frame = FRAMES.find(id => event.source === byId(id).contentWindow);
  if (frame && message.type === 'ready') {
    tellMaps();
    const shown = frame === 'board-map' ? cardOpen() && placeOfTrip(cardOpen()) : selected;
    if (shown) event.source.postMessage({ type: 'show', id: shown.slice(0, 8) }, location.origin);
    return;
  }
  if (frame && message.type === 'person') {
    const member = state.positions.find(p => p.member.startsWith(String(message.id)))?.member;
    if (member && frame === 'board-map' && tripOf(member)) openTrip(tripOf(member).id);
    else if (member && frame === 'board-map' && teamOfRadio(member)) openTeam(teamOfRadio(member).id);
    else if (member) select(member, true);
  }
  if (event.source === byId('area-frame').contentWindow) return areaFromMap(message);
  if (event.source !== byId('pick-frame').contentWindow || byId('pick-box').hidden) return;
  if (message.type === 'ready' && typedPlace()) byId('pick-frame').contentWindow.postMessage({ type: 'mark', ...typedPlace() }, location.origin);
  if (message.type === 'pick' && Number.isFinite(message.lat) && Number.isFinite(message.lon)) {
    byId('lat').value = String(message.lat);
    byId('lon').value = String(message.lon);
    settingsNote('Spot picked. Save to use it.');
  }
}

// ---- signing in, tabs, start ----

function showSignIn(message = '', byHand = false) {
  // A screen on the wall must not look as if all is well after its sign-in ended.
  if (!message && !byHand && state) message = 'Your sign-in ended. Until you sign in again, this page shows and sounds no alarms.';
  showUptime(null);
  closeMenu();
  byId('menu').replaceChildren();
  state = null;
  signedIn++;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  // Nothing about where people or the server are stays in the page.
  selected = opening = talk = privateChat = network = announceTo = null;
  missedIt = [];
  groupTab = EVERYONE;
  unsent.clear();
  columns.clear();
  groupNames.clear();
  direct = { people: [], chats: [] };
  byId('feeds').replaceChildren();
  byId('announce').querySelector('form').reset();
  byId('unread').hidden = true;
  for (const box of ['unread', 'group-title', 'confirm-title', 'confirm-body', 'confirm-yes', 'invite-title', 'invite-note', 'create-note', 'announce-note', 'public-groups-why']) byId(box).textContent = '';
  byId('tab-messages').removeAttribute('aria-label');
  tabsBefore = [];
  placeShown = null;
  for (const frame of FRAMES) byId(frame).removeAttribute('src');
  if (!byId('pick-box').hidden) togglePick();
  byId('settings-form').reset();
  byId('settings-form').hidden = true;
  settingsNote('');
  for (const box of ['map-pick', 'map-tools', 'selected', 'attention', 'lately', 'live-sort', 'live-table', 'group-tabs', 'group-tools', 'group-notes', 'groups', 'group-person', 'group-details', 'create-room', 'create-gateway', 'announce-to',
    'feed-pick', 'chat-people', 'gateways', 'devices', 'device-pick', 'place', 'units', 'seen', 'public-groups', 'health', 'heard', 'side-gateways', 'bell-box', 'account-box']) put(box);
  clearGateways();
  notice('');
  put('bars');
  byId('bars').removeAttribute('data-now');
  byId('say').textContent = '';
  document.title = PAGE_TITLE;
  byId('app').classList.add('out');
  showClock();
  byId('tabs').hidden = true;
  for (const tab of TABS) byId(tab).hidden = true;
  byId('signin-error').textContent = message;
  if (byId('signin').hidden) { byId('signin').hidden = false; byId('code').focus(); }
  put('setup-codes');
  void readSecure();
  clearBoard();
  clearHome();
  clearSearch();
  clearMaps();
  clearFirmware();
  void watchOpen();
}

async function signOut() {
  try { await call('session', { method: 'DELETE' }); } catch { /* the session also ends by itself */ }
  showSignIn('', true);
}

function showApp() {
  byId('signin').hidden = true;
  byId('app').classList.remove('out');
  byId('tabs').hidden = false;
  openLink();
}

// #messages, #people/<group>: every page has its own link, and a refresh keeps it. #people/create is an older one.
let linkRead = '';
function openLink() {
  linkRead = location.hash;
  const [wanted, group] = location.hash.slice(1).split('/');
  if (wanted === 'people' && group !== 'create') { groupTab = group || EVERYONE; opening = null; }
  if (wanted === 'settings' && SET_TABS.includes(group)) showSet(group);
  showTab(TABS.includes(wanted) ? wanted : isFamily() || isRescue() ? 'board' : 'live');
}

function keepHash() {
  if (location.hash !== linkRead) return; // a new link was just opened: the browser tells in a moment, and it must not be lost
  const id = TABS.find(tab => !byId(tab).hidden), set = id === 'settings' ? SET_TABS.find(tab => !byId('panel-' + tab).hidden) : 'use';
  const hash = '#' + id + (id === 'people' ? '/' + groupTab : set === 'use' ? '' : '/' + set);
  if (location.hash !== hash) history.replaceState(null, '', hash);
  linkRead = location.hash;
}

function showTab(id, focus = false) {
  for (const tab of TABS) {
    const button = byId('tab-' + tab);
    button.setAttribute('aria-selected', String(tab === id));
    button.tabIndex = tab === id ? 0 : -1;
    byId(tab).hidden = tab !== id;
    if (tab === id && focus) button.focus();
  }
  // A map loads when it is first looked at; one drawn in a hidden box has no size.
  const frame = { live: 'map-frame', board: 'board-map', people: 'group-map' }[id];
  if (frame && !byId(frame).getAttribute('src')) byId(frame).setAttribute('src', '/map.html#admin');
  if (id === 'messages' && state) { renderMessages(); for (const c of columns.values()) if (!c.member) toEnd(c); toUnread(); void readDirect(); }
  if (id === 'gateway' && state) void readNetwork();
  keepHash();
}

const waitText = s => s > 90 ? Math.ceil(s / 60) + ' minutes' : (s || 30) + ' seconds';
// Four groups of five characters from another screen are easier to type when you see them.
function showCode(on) {
  byId('code').type = on ? 'text' : 'password';
  byId('code-show').textContent = on ? 'Hide what I type' : 'Show what I type';
  byId('code-show').setAttribute('aria-pressed', String(on));
}
async function signIn(event) {
  event.preventDefault();
  const code = byId('code').value.trim();
  try {
    await call('session', { method: 'POST', body: { code } });
    byId('code').value = '';
    showCode(false);
    byId('signin-error').textContent = '';
    await refresh();
  } catch (error) {
    byId('signin-error').textContent = error.status === 401 ? 'That code is not right. Check every character.'
      : error.status === 429 ? 'Too many wrong codes from this device. Try again in ' + waitText(error.wait) + '.'
      : error.code === 'secure_page_needed' ? 'Sign in on the secure page instead.'
      : error.status === 503 ? 'Admin sign-in is switched off on this server.' : 'The server did not answer. Try again.';
  }
}

function start() {
  byId('signin').addEventListener('submit', signIn);
  byId('code-show').addEventListener('click', () => { showCode(byId('code').type === 'password'); byId('code').focus(); });
  byId('menu').addEventListener('beforetoggle', menuClosed);
  byId('menu').addEventListener('keydown', menuKeys);
  byId('table-toggle').addEventListener('click', toggleTable);
  startBoard();
  startHome();
  startRescuePage();
  startMaps();
  startGateways();
  startFirmware();
  byId('new-group').addEventListener('click', openCreate);
  byId('create').addEventListener('submit', createGroup);
  byId('announce-open').addEventListener('click', () => { byId('announce').showModal(); missedIt = []; announceTo = null; renderAnnounce(); byId('announce-text').focus(); });
  byId('announce-form').addEventListener('submit', announce);
  byId('announce-text').addEventListener('input', renderAnnounce);
  for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('dialog').close());
  byId('settings-form').addEventListener('submit', savePlace);
  byId('pick').addEventListener('click', togglePick);
  byId('place-cancel').addEventListener('click', () => { closePlace(); settingsNote(''); byKey(document, 'place')?.focus(); });
  for (const box of ['lat', 'lon']) byId(box).addEventListener('change', () => tidyPlace(box)); // when done typing, not at each key
  window.addEventListener('message', fromMap);
  byId('invite-copy').addEventListener('click', copyInvite);
  byId('invite').addEventListener('close', () => { invite = null; clearInvite(); });
  byId('invite-again').addEventListener('click', () => {
    const found = allGroups().find(({ g, group }) => g.name === invite?.gateway && group.group === invite.group);
    if (found) void openInvite(found.g, found.group);
  });
  const arrows = (tabs, prefix, show) => tabs.forEach((tab, i) => {
    byId(prefix + tab).addEventListener('click', () => show(tab));
    byId(prefix + tab).addEventListener('keydown', event => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (step) { event.preventDefault(); show(tabs[(i + step + tabs.length) % tabs.length], true); }
    });
  });
  arrows(TABS, 'tab-', showTab);
  arrows(SET_TABS, 'set-', showSet);
  showSet('use');
  window.addEventListener('hashchange', () => { if (state) { openLink(); render(); } else linkRead = location.hash; });
  // Also in a tab nobody looks at: an alarm sounds and shows in its title.
  setInterval(() => { if (state) void refresh(); }, POLL_MS);
  setInterval(ring, RING_MS);
  setInterval(() => void watchOpen(), 10000);
  setInterval(() => { if (state && invite) renderInvite(); }, 500);
  setInterval(showClock, 1000);
  void refresh();
}

// Never inside another page, the framed map included.
if (window.top !== window) {
  const link = el('a', { href: '/admin.html', target: '_top' }, 'Open the admin screen');
  document.body.replaceChildren(el('p', { className: 'signin' }, 'The admin screen does not open inside another page. ', link));
} else if (!globalThis.ADMIN_TEST_NO_AUTOSTART) start();
