'use strict';
// Server > Map: the offline maps on the server. Download one, make it newer, add satellite pictures, choose which one shows.
// The server does the downloading, so a phone may leave this page meanwhile.
// Loaded before admin.js and uses its helpers; nothing here runs before that has started.

let atlas = null;    // what the server says about its maps
let atlasAt = -1e9;  // when that was read
let getting = null;   // the download dialog: { area, around, far, streets, pictures, zoom, size, note, busy }
let renaming = null; // the area in the dialog for a name
let sending = false; // a file is on its way from this device

const MAP_WHY = {
  off: 'Maps are switched off on this server.', not_found: 'That map is not on the server any more.', busy: 'A download is running. Wait for it, or cancel it first.',
  too_many: 'There are 20 maps on the server. Remove one first.', too_large: 'That area is too large for this much detail. Choose a smaller distance or less detail.',
  no_internet: 'The server could not reach the map service. Check that the server has internet, then try again.', source_changed: 'The map service answered in a way this server does not know. It may need an update.',
  nothing_there: 'The map service has nothing for that place. Check the coordinates.', no_pictures: 'There are no satellite pictures for that place. They cover the United States only.',
  no_space: 'There is not enough free space on the server for this map.', disk: 'The server could not store the map. Check that its disk is not full.',
  not_a_map: 'That file is not a map this server can read, or it is damaged. It needs a PMTiles file.', other_map: 'That is a map, but not in the Protomaps layout this server draws.',
  other_place: 'Those pictures are of another place than the map in use.', cut_off: 'The file did not arrive whole. Try again.', not_saved: 'The server could not save this, so nothing was changed. Check that its disk is not full.',
  some_missing: 'In some places there is no picture that sharp; the map shows a coarser one there.',
  invalid_request: 'The server could not use that. Check what you filled in.', failed: 'Something went wrong on the server. Try again.',
};
const mapWhy = code => MAP_WHY[code] ?? 'The server did not answer. Look at the list before you try again.';
const DETAIL = [[16, 'Sharpest', 2, 7], [15, 'Medium', 4, 13], [14, 'Coarse', 8, 26]];
const details = () => DETAIL.map(([value, name, metres, feet]) => ({ value, text: name + ', about ' + (farUnit() === 'km' ? metres + ' m' : feet + ' ft') + ' a dot' }));
const FAR = { miles: [5, 10, 20, 35, 50], km: [10, 20, 30, 50, 80] };
const farUnit = () => state.settings.units === 'km' ? 'km' : 'miles';
const inKm = far => farUnit() === 'km' ? far : far * 1.609344;
const sizeText = bytes => bytes < 1e6 ? 'under 1 MB' : bytes < 1e9 ? Math.round(bytes / 1e6) + ' MB' : (bytes / 1e9).toFixed(1) + ' GB';
const mapDay = date => { const at = new Date(date + 'T12:00:00'); return Number.isNaN(at.getTime()) ? date : at.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }); };
const mapsBusy = () => sending || Boolean(atlas?.work && !atlas.work.endedUtc);
const areaNow = id => atlas?.areas?.find(a => a.id === id);

function acrossText({ west, east, south, north }) {
  const tall = distanceTo({ lat: south, lon: west }, { lat: north, lon: west }), wide = distanceTo({ lat: (south + north) / 2, lon: west }, { lat: (south + north) / 2, lon: east });
  const show = metres => Math.max(1, Math.round(metres / (farUnit() === 'km' ? 1000 : 1609.344)));
  return show(wide) + ' by ' + show(tall) + ' ' + farUnit();
}

async function readMaps() {
  const mine = signedIn;
  atlasAt = performance.now();
  try {
    const answer = await call('maps');
    if (mine !== signedIn) return;
    atlas = answer;
    renderMaps();
  } catch (error) { if (mine === signedIn && error.status === 401) showSignIn(); }
}
const mapsShown = () => state && !byId('settings').hidden && !byId('panel-map').hidden;
function watchMaps() { if (mapsShown() && performance.now() - atlasAt > (mapsBusy() ? 1500 : 20000)) void readMaps(); }

async function mapAct(path, body, done = '') {
  const code = await serverCall('maps/' + path, body);
  if (code === 'signed_out') return false;
  tell(code ? mapWhy(code) : '', done);
  await readMaps();
  return !code;
}

// ---- the tab ----

function workLine() {
  const w = atlas?.work;
  if (!w) return sending ? el('div', { className: 'mapw' }, el('p', {}, el('b', {}, 'Sending the file\u2026'))) : null;
  const button = (key, text, path) => el('button', { type: 'button', className: 'btn sm', data: { key }, on: () => void mapAct(path, {}) }, text);
  if (!w.endedUtc) {
    const part = w.total > 0 ? Math.min(1, w.done / w.total) : 0, bar = el('i');
    bar.style.width = (part * 100).toFixed(1) + '%';
    const what = w.waiting ? 'The map service does not answer. Trying again' : w.stage === 'streets' ? 'Downloading streets and trails' : w.stage === 'pictures' ? 'Downloading satellite pictures' : w.stage === 'file' ? 'Receiving the file' : 'Asking the map service';
    const meter = el('div', { className: 'meter' }, bar);
    for (const [name, value] of [['role', 'progressbar'], ['aria-label', what], ['aria-valuemin', '0'], ['aria-valuemax', '100'], ['aria-valuenow', String(Math.floor(part * 100))]]) meter.setAttribute(name, value);
    return el('div', { className: 'mapw' }, el('div', { className: 'mapwt' }, el('p', {}, el('b', {}, w.name), ' ' + what + (w.bytes ? ', ' + sizeText(w.bytes) + ' so far' : '\u2026')), button('map-cancel', 'Cancel', 'cancel')), meter,
      w.stage === 'file' ? el('small', {}, 'Keep this page open until the file has arrived.') : el('small', {}, 'You can leave this page. The server goes on by itself.'));
  }
  const [cls, text] = w.stage === 'done' ? ['fine', 'is ready.' + (w.code ? ' ' + mapWhy(w.code) : '')] : w.stage === 'cancelled' ? ['', 'was cancelled.'] : ['bad', 'did not finish. ' + mapWhy(w.code)];
  const half = w.stage !== 'done' && areaNow(w.area) ? ' What was there before still works.' : '';
  return el('div', { className: 'mapw ' + cls }, el('div', { className: 'mapwt' }, el('p', {}, el('b', {}, w.name), ' ' + text + half), button('map-dismiss', 'OK', 'dismiss')));
}

function areaRow(a) {
  const layer = (name, l) => l ? name + ' from ' + mapDay(l.date) + ', ' + sizeText(l.bytes) : null, off = mapsBusy();
  const act = (key, text, streets, pictures) => el('button', { type: 'button', className: 'btn sm', disabled: off, data: { key: key + a.id }, on: () => { const now = areaNow(a.id); if (now) openGet(now, streets, pictures); } }, text);
  return el('div', { className: 'use' + (a.used ? ' used' : ''), data: { area: a.name } }, icon('map'),
    el('div', {}, el('h3', {}, a.name), el('p', {}, acrossText(a.box)), el('p', {}, layer('Map', a.street)), el('p', {}, layer('Satellite', a.satellite) ?? 'No satellite pictures'),
      el('div', { className: 'acts' }, a.satellite ? null : act('map-pictures-', 'Add satellite pictures', false, true), act('map-new-', 'Get the newest version', true, Boolean(a.satellite)))),
    a.used ? el('span', { className: 'now' }, icon('check'), 'In use') : el('button', { type: 'button', className: 'btn', data: { key: 'map-use-' + a.id }, on: () => void mapAct('use', { id: a.id }, 'The map pages now show ' + a.name + '.') }, 'Use this'),
    menuButton({ key: 'map-more-' + a.id, label: 'More for ' + a.name, cls: 'ib', items: () => {
      const now = areaNow(a.id);
      if (!now) return [];
      return [{ text: 'Rename', run: () => openMapName(now) }, now.satellite ? { text: 'Remove the satellite pictures', bad: true, off, run: () => void removeMap(now, true) } : null,
        { text: 'Remove this map', bad: true, off, run: () => void removeMap(now, false) }].filter(Boolean);
    } }, icon('more')));
}

// The same from the live map. What it starts shows on Server > Map, so it goes there.
function mapTools() {
  if (!atlas && performance.now() - atlasAt > 20000) void readMaps();
  const go = (then = () => {}) => () => { showTab('settings'); showSet('map', true); then(); };
  return menuButton({ key: 'map-tools', items: () => {
    const used = atlas?.areas.find(a => a.used), off = !atlas?.enabled || mapsBusy();
    return [used && !used.satellite ? { text: 'Add satellite pictures', off, run: go(() => openGet(used, false, true)) } : null,
      used ? { text: 'Get the newest version', off, run: go(() => openGet(used, true, Boolean(used.satellite))) } : null,
      { text: used ? 'Download another map' : 'Download a map', off, run: go(() => openGet()) }, { text: 'All map settings', run: go() }].filter(Boolean);
  } }, 'Map options', icon('down'));
}

function renderMaps() {
  if (!state) return;
  if (!atlas) return void put('map-list', el('p', { className: 'empty' }, 'Reading the maps\u2026'));
  byId('map-get').disabled = byId('map-file').disabled = !atlas.enabled || mapsBusy();
  if (!atlas.enabled) { for (const box of ['map-work', 'map-first', 'map-space']) put(box); byId('map-fields').hidden = true; return void put('map-list', el('p', { className: 'empty' }, MAP_WHY.off)); }
  put('map-work', atlas.listLost ? el('p', { className: 'warn' }, atlas.areas.length ? 'The list of maps was damaged. The maps were found again on the disk; check their names.' : 'The list of maps was damaged, and no map was found on the disk. Download one again.') : null, workLine());
  put('map-list', ...(atlas.areas.length ? atlas.areas.toSorted((a, b) => Number(b.used) - Number(a.used) || a.name.localeCompare(b.name)).map(areaRow)
    : [el('p', { className: 'empty' }, 'There is no map on the server yet, so the map pages are empty. Download one while the server has internet; after that it works without.')]));
  byId('map-fields').hidden = !atlas.areas.length;
  const used = atlas.areas.find(a => a.used);
  byId('map-first-why').textContent = used?.satellite ? 'What a device shows until someone chooses there. The server\'s own screen always shows this one.' : 'The map in use has no satellite pictures yet.';
  put('map-first', used?.satellite ? choice('map-first', 'Show first', () => [{ value: 'street', text: 'Map' }, { value: 'satellite', text: 'Satellite' }], () => atlas.first, v => void mapAct('first', { first: v }, 'Saved.')) : null);
  put('map-space', el('b', {}, sizeText(atlas.usedBytes) + ' used, ' + sizeText(atlas.freeBytes) + ' free'));
}

async function removeMap(a, onlyPictures) {
  const other = a.used && !onlyPictures ? atlas.areas.find(x => x.id !== a.id) : null;
  const ends = onlyPictures ? 'The map of streets and trails stays.' : !a.used ? 'The map in use stays.' : other ? 'The map pages then show ' + other.name + '.' : 'It is the only map, so the map pages will be empty.';
  if (await confirmed(onlyPictures ? 'Remove the satellite pictures?' : 'Remove ' + a.name + '?', ends + ' To have it back you download it again.', 'Remove')) await mapAct('remove', { id: a.id, onlyPictures }, 'Removed.');
}

function openMapName(a) {
  renaming = a.id;
  byId('map-name').value = a.name;
  byId('map-name-note').textContent = '';
  byId('map-name-dialog').showModal();
  byId('map-name').select();
}
async function saveMapName(event) {
  event.preventDefault();
  const name = byId('map-name').value.trim();
  if (!name) { byId('map-name-note').textContent = 'Give it a name.'; return; }
  const code = await serverCall('maps/name', { id: renaming, name });
  if (code === 'signed_out') return;
  if (code) { byId('map-name-note').textContent = mapWhy(code); return; }
  byId('map-name-dialog').close();
  await readMaps();
}

// ---- downloading: first how large it is, then the download ----

function openGet(area = null, streets = true, pictures = false) {
  const far = FAR[farUnit()][2];
  getting = { area: area?.id ?? null, around: state.settings.location ? 'server' : 'other', far, streets, pictures, zoom: Math.max(14, Math.min(16, area?.satellite?.maxZoom ?? (area?.sharpest || 16))), size: null, note: '', busy: false };
  byId('get-form').reset();
  byId('get-title').textContent = area ? (streets ? 'Newest version of ' : 'Satellite pictures for ') + area.name : 'Download a map';
  byId('get-new').hidden = Boolean(area);
  renderGet();
  byId('get-dialog').showModal();
}
function changeGet(change) { Object.assign(getting, change, { size: null, note: '' }); renderGet(); }

function renderGet() {
  const w = getting;
  if (!w || !state) return;
  put('get-around', choice('get-around', 'Where', () => [...(state.settings.location ? [{ value: 'server', text: 'Around the server' }] : []), { value: 'other', text: 'Another place' }], () => getting.around, v => changeGet({ around: v })));
  byId('get-place').hidden = w.around !== 'other';
  put('get-far', choice('get-far', 'How far around', () => FAR[farUnit()].map(n => ({ value: n, text: n + ' ' + farUnit() + ' each way' })), () => getting.far, v => changeGet({ far: v })));
  byId('get-streets-row').hidden = !w.area;
  put('get-streets', toggle('get-streets', 'Streets and trails', w.streets, w.busy, on => changeGet({ streets: on })));
  put('get-pictures', toggle('get-pictures', 'Satellite pictures', w.pictures, w.busy, on => changeGet({ pictures: on })));
  byId('get-detail-row').hidden = !w.pictures;
  put('get-detail', choice('get-detail', 'Detail of the pictures', details, () => getting.zoom, v => changeGet({ zoom: v })));
  const s = w.size, line = (name, part, more) => part ? factLine(name, sizeText(part.bytes) + more) : null;
  put('get-size', s ? el('dl', { className: 'kv' }, line('Map', s.street, s.street ? ', from ' + mapDay(s.street.date) : ''), line('Satellite', s.satellite, s.satellite ? ', ' + s.satellite.pictures.toLocaleString() + ' pictures' : ''), factLine('Free on the server', sizeText(atlas?.freeBytes ?? 0))) : null);
  const none = s?.noPictures ? mapWhy(s.noPictures) + ' You can download the map without them.' : '';
  byId('get-note').textContent = w.note || (s && !s.enough ? MAP_WHY.no_space : none);
  const go = byId('get-go');
  go.disabled = w.busy || Boolean(s && !s.enough) || (!w.streets && !w.pictures);
  go.textContent = w.busy ? 'Checking\u2026' : s ? 'Download' : 'Check the size';
}

// What to ask the server for, or null when something is missing; then the note says what.
function wishNow() {
  const w = getting, wish = { id: w.area, name: null, lat: 0, lon: 0, km: 0, streets: w.streets, zoom: w.pictures && !w.size?.noPictures ? w.zoom : 0 };
  if (w.area) return wish;
  tidyPlace('get-lat', GET_PLACE);
  const place = w.around === 'server' ? state.settings.location : typedPlace(GET_PLACE), name = byId('get-name').value.trim();
  if (!place) { w.note = 'Check the coordinates. They look like 12.34567 and -45.67891.'; return null; }
  if (!name) { w.note = 'Give the map a name, so that you can tell it from others.'; return null; }
  return { ...wish, name, lat: place.lat, lon: place.lon, km: inKm(w.far) };
}
const GET_PLACE = ['get-lat', 'get-lon'];

async function goGet(event) {
  event.preventDefault();
  const w = getting, mine = signedIn;
  if (!w || w.busy) return;
  w.note = '';
  const wish = wishNow();
  if (!wish) return renderGet();
  w.busy = true;
  renderGet();
  let code;
  try {
    const answer = await call('maps/' + (w.size ? 'get' : 'size'), { method: 'POST', body: wish, wait: 90000 });
    code = answer.code ?? null;
    if (mine !== signedIn || w !== getting) return;
    if (!code && w.size) { byId('get-dialog').close(); void readMaps(); return; }
    // What was typed since the question went out makes the answer an old one.
    if (!code && JSON.stringify(wishNow()) === JSON.stringify(wish)) w.size = answer.size;
  } catch (error) {
    if (mine !== signedIn || w !== getting) return;
    if (error.status === 401) { showSignIn(); return; }
    code = error.code ?? 'no_server';
  }
  w.busy = false;
  if (code) w.note = mapWhy(code);
  renderGet();
}

// ---- a file from this device, for a server that never has internet ----

async function sendMap() {
  const file = byId('map-file-box').files[0], mine = signedIn;
  byId('map-file-box').value = '';
  if (!file) return;
  sending = true;
  renderMaps();
  let code;
  const name = file.name.replace(/\.pmtiles$/i, '').trim().slice(0, 40).trim() || 'Map';
  try {
    const response = await fetch('/api/admin/v1/maps/file', { method: 'POST', body: file, cache: 'no-store', credentials: 'same-origin', redirect: 'error', headers: { 'X-MeshTrail-Admin': '1', 'Content-Type': 'application/octet-stream', 'X-Map-Name': encodeURIComponent(name) } });
    code = response.status === 401 ? 'signed_out' : (await response.json()).code ?? null;
  } catch { code = 'cut_off'; }
  sending = false;
  if (mine !== signedIn) return;
  if (code === 'signed_out') { showSignIn(); return; }
  tell(code ? mapWhy(code) : '', name + ' is on the server.');
  await readMaps();
}

function clearMaps() {
  atlas = getting = renaming = null;
  atlasAt = -1e9;
  byId('get-form').reset();
  byId('map-name').value = '';
  for (const box of ['map-work', 'map-list', 'map-first', 'map-space', 'get-around', 'get-far', 'get-size']) put(box);
  for (const box of ['get-title', 'get-note', 'map-name-note']) byId(box).textContent = '';
}

function startMaps() {
  byId('map-get').addEventListener('click', () => openGet());
  byId('map-file').addEventListener('click', () => byId('map-file-box').click());
  byId('map-file-box').addEventListener('change', () => void sendMap());
  byId('get-form').addEventListener('submit', goGet);
  for (const id of GET_PLACE) { byId(id).addEventListener('change', () => tidyPlace(id, GET_PLACE)); byId(id).addEventListener('input', () => changeGet({})); }
  byId('get-name').addEventListener('input', () => { if (getting.note) { getting.note = ''; renderGet(); } });
  byId('get-dialog').addEventListener('close', () => { getting = null; });
  byId('map-name-form').addEventListener('submit', saveMapName);
  setInterval(watchMaps, 500);
}
