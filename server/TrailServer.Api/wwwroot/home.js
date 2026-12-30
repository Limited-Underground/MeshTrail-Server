'use strict';
// What the server is used for, and "Home", a family's first page: who is home and who is out, the evening time and
// one line for the house. It is the board of who is out (board.js) with the household in front of it. The server
// follows the home area and the times; this only shows what it says.
// Loaded before admin.js and uses its helpers; nothing here runs before that has started.

let familyWho = new Map();     // id -> name, chosen in the dialog for a family
let areaAt = null;             // the spot in the dialog for the home area
let areaMetres = 200;

const HOME_WHY = {
  not_found: 'That person is not on the list any more. Look at it again.', full: 'There is room for 24 people. Remove somebody first.',
  invalid_time: 'That day has passed. Choose another.', unknown_zone: "The server does not know this device's time zone. Set the evening time from another device.",
  closed_not_saved: 'The open page is closed now, but the server could not save that. After a restart it may show who is home again. Check that its disk is not full.',
  search_open: 'A search is running. End it first, on the Search page.',
  not_saved: 'The server could not save this, so nothing was changed. Check that its disk is not full.', invalid_request: 'The server could not use that. Check what you filled in.',
};
const HOME_QUICK = ['On my way home', "Dinner's ready", 'Call home'];
const AREAS = [100, 200, 400, 800];
const EVENINGS = Array.from({ length: 13 }, (_, i) => String(18 + Math.floor(i / 2)).padStart(2, '0') + (i % 2 ? ':30' : ':00')).filter(t => t < '24');
const evenings = () => [...new Set([...EVENINGS, ...(state.home.evening ? [state.home.evening.at] : [])])].sort();
const isFamily = () => state?.setup === 'family';
const residents = () => state?.home.people ?? [];
const nameList = names => names.length < 3 ? names.join(' and ') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);
const hourText = at => clock(new Date(2000, 0, 1, ...at.split(':').map(Number)));
const lateEvening = () => isFamily() && state.home.eveningUtc ? residents().filter(p => !p.home) : [];
const areaText = metres => state.settings.units === 'km' ? (metres < 1000 ? metres + ' m' : metres / 1000 + ' km') : metres < 400 ? Math.round(metres * 3.28084 / 50) * 50 + ' ft' : (metres / 1609.344).toFixed(2).replace(/0$/, '') + ' mi';

// Gives null when the server did it, or why not.
const serverCall = async (path, body) => { const code = await inTurn(mine => send(path, body, mine)); return code === undefined ? 'signed_out' : code; };
const homeCall = (path, body) => serverCall('home/' + path, body);
async function send(path, body, mine) {
  let code;
  try { code = (await call(path, { method: 'POST', body })).code ?? null; }
  catch (error) { code = error.status === 401 ? 'signed_out' : error.code ?? 'no_server'; }
  if (mine !== signedIn) return 'signed_out';
  if (code === 'signed_out') { showSignIn(); return code; }
  await refresh();
  return code;
}
const homeWhy = code => HOME_WHY[code] ?? 'The server did not answer, so this may not be saved. Look before you try again.';
async function homeAct(path, body, done = '') {
  const code = await homeCall(path, body);
  if (code === 'signed_out') return false;
  tell(code ? homeWhy(code) : '', done);
  return !code;
}

// ---- the page: in place of the plain board ----

function homeTitle() {
  const all = residents(), out = all.filter(p => !p.home).length;
  return !all.length ? 'Home' : !out ? 'Everyone is home' : out === all.length ? 'Everyone is out' : all.length - out + ' home, ' + out + ' out';
}

function homeTop() {
  const late = lateEvening(), at = state.home.evening && hourText(state.home.evening.at);
  const line = (cls, sign, text, more, button) => el('div', { className: 'homel ' + cls }, icon(sign), el('p', {}, el('b', {}, text), more ? ' ' + more : ''), button);
  const set = (key, text, run) => el('button', { type: 'button', className: 'btn sm', data: { key }, on: run }, text);
  return [
    late.length ? line('ask', 'clock', 'Not in at ' + at + ': ' + nameList(late.map(p => p.name)) + '.') : state.home.eveningUtc && residents().length ? line('fine', 'check', 'Everyone is in.', 'The evening time is ' + at + '.') : null,
    !state.home.area && residents().some(p => p.radio) ? line('', 'map', 'Set the home area.', 'Then people with a radio come home here by themselves.', set('home-area', 'Set it', openArea)) : null,
  ];
}

function homeRow(p) {
  const t = tripOf(p.id), known = everyone().find(x => x.member === p.id), calling = isCalling(p.id), heard = p.radio && lastHeard(p.id);
  const visitor = p.untilUtc ? 'Visiting until ' + dayOf(p.untilUtc) : null;
  const face = avatar(p.name, known?.marks ?? [], isLate(heard)), words = el('span', { className: 'name' }, p.name, calling ? el('small', { className: 'needs' }, 'Needs assistance') : null, t?.where ? el('small', {}, t.where) : null,
    t?.hint ? el('small', { className: isOutAgain(t) ? 'chk' : 'ok' }, isOutAgain(t) ? 'Out again?' : 'Looks back') : null, visitor ? el('small', {}, visitor) : null);
  const over = t?.backByUtc && Date.parse(t.backByUtc) <= serverNow();
  const [big, small] = p.home ? ['Home', 'since ' + clockAndDay(p.sinceUtc)] : !t ? ['Out', (p.how === 'area' ? 'radio left at ' : 'since ') + clockAndDay(p.sinceUtc)]
    : t.backByUtc ? ['Back by ' + clockAndDay(t.backByUtc), over ? (t.stage === 'late' ? span(serverNow() - Date.parse(t.backByUtc)) + ' late' : 'due ' + ago(t.backByUtc)) : until(t.backByUtc)] : ['Out', 'since ' + clockAndDay(t.outUtc) + ', no set time'];
  const button = (key, text, run) => el('button', { type: 'button', className: 'btn sm', data: { key: key + p.id }, on: run }, text);
  return el('tr', { className: (calling ? 'call ' : t && t.stage !== 'out' ? 'is-' + t.stage + ' ' : p.home ? 'in ' : '') + (t && t.id === tripShown()?.id ? 'sel' : ''), data: { home: p.name } },
    el('td', {}, t ? el('button', { type: 'button', className: 'pn', data: { key: 'home-' + p.id }, on: () => openTrip(t.id) }, face, words) : el('div', { className: 'pn' }, face, words)),
    el('td', { className: 'when' }, el('b', {}, big), el('small', {}, small)),
    el('td', { className: 'c-h' }, el('span', { className: 'mut' }, !p.radio ? 'No radio' : heard ? 'Heard ' + ago(heard) : 'Not heard yet')),
    el('td', { className: 'ac' }, p.home ? button('go-', 'Sign out', () => openOut(p.id, p.name)) : button('in-', 'Mark home', () => void homeAct('in', { id: p.id }, p.name + ' is home.'))));
}

function homeList() {
  const rank = p => p.home ? 9 : tripOf(p.id) ? tripRank(tripOf(p.id)) : 4, list = residents().toSorted((a, b) => Number(isCalling(b.id)) - Number(isCalling(a.id)) || rank(a) - rank(b) || a.name.localeCompare(b.name));
  if (!list.length) return el('div', { className: 'empty' }, el('p', {}, 'Nobody is on the household list yet.'), el('button', { type: 'button', className: 'btn pri', data: { key: 'home-first' }, on: openPerson }, 'Add people'));
  return el('table', { className: 'bt hm' }, el('tbody', {}, ...list.map(homeRow)));
}
// On the board, but of nobody in the household: a neighbor, a party, or who is still out when the others are home.
const alsoOut = () => isOut().filter(t => !t.members.some(m => residents().some(p => p.id === m.member)));

// The fridge line. What somebody is typing stays.
function renderFridge() {
  const box = byId('fridge'), saved = state.home.fridge?.text ?? '', before = box.getAttribute('data-saved');
  if (before === null || (box.value === before && saved !== before)) { box.value = saved; box.setAttribute('data-saved', saved); }
  byId('fridge-save').disabled = box.value.trim() === box.getAttribute('data-saved');
}
async function saveFridge(event) {
  event.preventDefault();
  const text = byId('fridge').value.trim();
  if (await homeAct('fridge', { text }, text ? 'It is on the fridge.' : 'The fridge is clear.') && state) {
    // What was typed while it was being saved stays, and is not saved yet.
    if (byId('fridge').value.trim() === text) byId('fridge').value = text;
    byId('fridge').setAttribute('data-saved', text);
    renderFridge();
  }
}

function homeFacts() {
  const all = residents(), out = all.filter(p => !p.home).length, late = isOut().filter(t => t.stage === 'late').length, go = () => { tripOpen = null; showTab('board'); render(); };
  const fact = (key, n, text, cls = '') => el('button', { type: 'button', className: cls, data: { key }, on: go }, el('b', {}, String(n)), ' ' + text);
  return all.length ? [fact('home', all.length - out, 'home', late ? 'extra' : ''), fact('out', out, 'out'), late ? fact('late', late, 'late', 'bad') : null].filter(Boolean) : [];
}

function homeAttention(add) {
  if (state.storage.homeLostUtc && !isFamily()) add('The household list was lost', 'Its file was damaged when the server started at ' + clockAndDay(state.storage.homeLostUtc) + ". The open page does not show who is home. Set up the family again under Server, What it's for.", 'settings', { bad: true, set: 'use' });
  if (!isFamily()) return;
  const late = lateEvening();
  if (late.length) add('Not in at ' + hourText(state.home.evening.at), nameList(late.map(p => p.name)) + (late.length > 1 ? ' are' : ' is') + ' still out.', 'board');
  for (const p of residents()) if (p.untilUtc && Date.parse(p.untilUtc) <= serverNow())
    add(p.name + ' was staying until ' + dayOf(p.untilUtc), 'Remove them from the household list' + (p.radio ? ', and from your group under Groups.' : '.'), 'settings', { set: 'use' });
}

// ---- Server, What it's for ----

const USES = [
  { id: 'general', name: 'Who is out', icon: 'board', text: 'For a club, a camp or a workplace. A board of who went where and when they are due back, with the map as the first page.' },
  { id: 'family', name: 'Family', icon: 'home', text: 'Who is home and who is out, big enough to read across the kitchen. People with a radio come home on it by themselves.' },
  { id: 'rescue', name: 'Search and rescue', trial: true, icon: 'rescue', text: 'Teams with the time since anybody heard from them, an alarm for a missed call, who is signed in, and a log to print.' },
];
// Planned, and not to be chosen yet.
const LATER_USES = [
  { name: 'Hunting club', icon: 'tree', text: 'Which stands are taken, and who is not back after shooting time.' },
  { name: 'Off-road park', icon: 'signpost', text: 'Which trails are open, and who is still inside at closing time.' },
  { name: 'Race or event', icon: 'flag', text: 'Who has passed each checkpoint, and who has not.' },
];
const openUse = { general: () => void leaveSetup(), family: () => openFamily(), rescue: () => openRescue() };
function renderUse() {
  put('uses', ...USES.map(use => el('div', { className: 'use' + (state.setup === use.id ? ' used' : '') }, icon(use.icon), el('div', {}, el('h3', {}, use.name, use.trial ? el('span', { className: 'trial' }, 'Trial') : null), el('p', {}, use.text)),
    state.setup === use.id ? el('b', { className: 'now' }, icon('check'), 'In use') : el('button', { type: 'button', className: 'btn', data: { key: 'use-' + use.id }, on: openUse[use.id] }, 'Use this'))),
    el('h2', { className: 'later' }, 'Planned'), ...LATER_USES.map(use => el('div', { className: 'use soon' }, icon(use.icon), el('div', {}, el('h3', {}, use.name), el('p', {}, use.text)), el('span', { className: 'when' }, 'In a future release'))));
  byId('family-set').hidden = !isFamily();
  byId('rescue-set').hidden = !isRescue();
  if (isRescue()) put('rescue-calls-set', choice('calls', 'Teams call in', callTimes, () => state.search.callMinutes, minutes => void setCalls(minutes)));
  if (!isFamily()) return;
  const { area, open } = state.home;
  put('household', el('ul', { className: 'rc hh' }, ...residents().map(p => { const past = p.untilUtc && Date.parse(p.untilUtc) <= serverNow(); return el('li', {}, el('span', {}, el('b', {}, p.name), el('small', { className: past ? 'chk' : '' }, [p.radio ? 'With a radio' : 'No radio', p.untilUtc ? (past ? 'stayed until ' : 'visiting until ') + dayOf(p.untilUtc) : ''].filter(Boolean).join(', '))),
    menuButton({ key: 'person-' + p.id, label: 'More for ' + p.name, cls: 'ib', items: () => [p.untilUtc ? { text: 'Lives here now', small: 'No last day', run: () => void homeAct('until', { id: p.id, untilUtc: null }) } : undefined,
      { text: 'Remove from the list', small: p.radio ? 'They stay in their groups' : '', bad: true, run: () => void homeAct('remove', { id: p.id }) }].filter(Boolean) }, icon('more'))); })),
  el('button', { type: 'button', className: 'btn', data: { key: 'person-add' }, on: openPerson }, icon('plus'), 'Add people'));
  put('home-area', el('button', { type: 'button', className: 'btn', data: { key: 'area-open' }, on: openArea }, area ? areaText(area.metres) + ' around home' : 'Set it on the map'));
  put('evening', choice('evening', 'Evening time', () => [{ value: '', text: 'No evening check' }, ...evenings().map(at => ({ value: at, text: hourText(at) }))], () => state.home.evening?.at ?? '',
    at => void homeAct('evening', { evening: at ? eveningOf(at) : null })));
  put('home-open', toggle('home-open', 'Show who is home on the open page', open, false, on => void openHome(on)));
}
const eveningOf = at => ({ at, zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
async function openHome(on) {
  if (!on || await confirmed('Show who is home to everyone on your Wi-Fi?', 'Anyone on your Wi-Fi then sees the names, who is out, where they went and until when, without signing in. When everyone is out, a guest can tell that the house is empty.', 'Show it')) await homeAct('open', { on });
  put('home-open');
  if (state) renderUse();
}
async function setCalls(minutes) {
  const missed = teamsOut().filter(t => t.call === 'missed').map(t => t.id), code = await searchCall('calls', { minutes });
  if (code === 'signed_out') return;
  // With more time between calls a missed one is not missed any more, and its alarm stops. That is said, not only done.
  const quiet = teamsOut().filter(t => missed.includes(t.id) && t.call !== 'missed').map(t => t.name);
  tell(code ? searchWhy(code) : '', quiet.length ? nameList(quiet) + (quiet.length > 1 ? ' have' : ' has') + ' more time now, so the missed call is off.' : '');
}
async function leaveSetup() {
  const before = isRescue() ? 'Your searches are kept, and are here again when you choose search and rescue again. Who may see where people are stays as it is now.' : 'The open page stops showing who is home. Finished times out are kept 30 days. Anyone signed out stays on the board, and your household list is kept for later.';
  if (!await confirmed('Use it for "Who is out" instead?', 'The map is the first page again. After 30 minutes without a radio signal somebody is reported as not heard. ' + before, 'Change it')) return;
  await homeAct('setup', { setup: 'general', people: null, evening: null, open: false }, 'The server now shows who is out.');
}

// ---- setting up a family ----

function openFamily() {
  byId('family-form').reset();
  byId('family-note').textContent = '';
  familyWho = new Map(residents().length ? residents().map(p => [p.id, p.name]) : everyone().filter(p => p.places.length).map(p => [p.member, p.name]));
  byId('family-evening').replaceChildren(el('option', { value: '' }, 'No evening check'), ...evenings().map(at => el('option', { value: at }, hourText(at))));
  byId('family-evening').value = state.home.evening?.at ?? '';
  renderFamilyWho();
  byId('family-dialog').showModal();
}
function renderFamilyWho() {
  const all = new Map([...everyone().map(p => [p.member, p.name]), ...residents().map(p => [p.id, p.name])]);
  put('family-people', ...[...all].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => chip('lives-' + id, name, familyWho.has(id), () => { if (!familyWho.delete(id)) familyWho.set(id, name); renderFamilyWho(); })));
  byId('family-people').hidden = !all.size;
}
const typedNames = box => byId(box).value.split(',').map(s => s.trim()).filter(Boolean);
async function startFamily(event) {
  event.preventDefault();
  const note = byId('family-note'), others = typedNames('family-others'), open = byId('family-form').elements['family-open'].value, at = byId('family-evening').value;
  note.textContent = others.some(n => n.length > 40) ? 'One name is longer than 40 characters.' : !familyWho.size && !others.length ? 'Choose who lives here, or type a name.' : !open ? 'Choose who may see who is home.' : '';
  if (note.textContent) return;
  byId('family-go').disabled = true;
  const code = await homeCall('setup', { setup: 'family', people: [...[...familyWho].map(([id, name]) => ({ id, name })), ...others.map(name => ({ id: '', name }))], evening: at ? eveningOf(at) : null, open: open === 'yes' });
  byId('family-go').disabled = false;
  if (code === 'signed_out') return;
  if (code) { note.textContent = homeWhy(code); return; }
  byId('family-dialog').close();
  notice('');
  showTab('board');
  render();
}

// ---- more people ----

function openPerson() {
  byId('person-form').reset();
  byId('person-note').textContent = '';
  familyWho = new Map();
  renderPersonWho();
  byId('person-dialog').showModal();
}
function renderPersonWho() {
  const more = everyone().filter(p => !residents().some(r => r.id === p.member));
  put('person-people', ...more.map(p => chip('add-' + p.member, p.name, familyWho.has(p.member), () => { if (!familyWho.delete(p.member)) familyWho.set(p.member, p.name); renderPersonWho(); })));
  byId('person-people').hidden = !more.length;
}
async function addPeople(event) {
  event.preventDefault();
  const note = byId('person-note'), others = typedNames('person-others'), day = byId('person-until').value;
  // Their last day counts whole, on this device's clock.
  const until = day ? new Date(...day.split('-').map((n, i) => i === 1 ? n - 1 : Number(n)), 23, 59, 59) : null;
  note.textContent = !familyWho.size && !others.length ? 'Choose somebody, or type a name.' : others.some(n => n.length > 40) ? 'One name is longer than 40 characters.' : until && until <= serverNow() ? 'That day has passed.' : '';
  if (note.textContent) return;
  byId('person-go').disabled = true;
  let code = null;
  // One after the other. Who is added is taken off here, so that trying again adds nobody twice.
  for (const [id, name] of [...familyWho, ...others.map(name => ['', name])]) {
    code = await homeCall('add', { id, name, untilUtc: until?.toISOString() ?? null });
    if (code) break;
    if (id) familyWho.delete(id); else others.splice(others.indexOf(name), 1);
  }
  byId('person-go').disabled = false;
  if (code === 'signed_out') return;
  if (!code) { byId('person-dialog').close(); return; }
  byId('person-others').value = others.join(', ');
  renderPersonWho();
  note.textContent = homeWhy(code);
}

// ---- the home area ----

function openArea() {
  const { area } = state.home;
  areaAt = area ? { lat: area.lat, lon: area.lon } : state.settings.location;
  areaMetres = area?.metres ?? 200;
  byId('area-note').textContent = '';
  byId('area-remove').hidden = !area;
  byId('area-frame').setAttribute('src', '/map.html#pick');
  renderArea();
  byId('area-dialog').showModal();
}
function renderArea() {
  put('area-size', ...[...new Set([...AREAS, areaMetres])].sort((a, b) => a - b).map(m => chip('metres-' + m, areaText(m), m === areaMetres, () => { areaMetres = m; renderArea(); showArea(); })));
  byId('area-save').disabled = !areaAt;
}
const showArea = (go = false) => { if (areaAt) byId('area-frame').contentWindow?.postMessage({ type: 'mark', ...areaAt, metres: areaMetres, go }, location.origin); };
function areaFromMap(message) {
  if (!byId('area-dialog').open) return;
  if (message.type === 'ready') showArea(true);
  if (message.type === 'pick' && Number.isFinite(message.lat) && Number.isFinite(message.lon)) { areaAt = { lat: message.lat, lon: message.lon }; renderArea(); showArea(); }
}
async function saveArea(area) {
  const code = await homeCall('area', { area });
  if (code === 'signed_out') return;
  if (code) byId('area-note').textContent = homeWhy(code); else byId('area-dialog').close();
}

// ---- start, and after signing out ----

function startHome() {
  byId('fridge-form').addEventListener('submit', saveFridge);
  byId('fridge').addEventListener('input', renderFridge);
  byId('family-form').addEventListener('submit', startFamily);
  byId('person-form').addEventListener('submit', addPeople);
  byId('area-save').addEventListener('click', () => void saveArea({ name: 'Home', ...areaAt, metres: areaMetres }));
  byId('area-remove').addEventListener('click', () => void saveArea(null));
  byId('area-dialog').addEventListener('close', () => { byId('area-frame').removeAttribute('src'); areaAt = null; });
}

// Nothing about who lives here, or where, stays in the page.
function clearHome() {
  familyWho.clear();
  areaAt = null;
  byId('family-form').reset();
  byId('person-form').reset();
  byId('fridge').value = '';
  byId('fridge').removeAttribute('data-saved');
  byId('board-title').textContent = 'Who is out';
  for (const box of ['family-note', 'person-note', 'area-note']) byId(box).textContent = '';
  for (const box of ['home-top', 'uses', 'household', 'home-area', 'evening', 'home-open', 'family-people', 'person-people', 'area-size']) put(box);
}
