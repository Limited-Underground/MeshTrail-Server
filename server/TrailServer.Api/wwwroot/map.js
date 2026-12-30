'use strict';
const byId = id => document.getElementById(id);
let token = '', map = null, protocol = null, busy = false;
function status(message, error = false) {
  const el = byId('status');
  el.textContent = message;
  el.classList.toggle('error', error);
}
function localFile(path) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._ /-]*$/.test(path) || path.split('/').some(s => !s || s === '.' || s === '..'))
    throw Error('The map contains an invalid file path.');
  return new URL('/api/maps/v1/' + path.split('/').map(encodeURIComponent).join('/'), location.href).href;
}
function authHeaders() { return token ? {Authorization:'Bearer '+token} : {}; }
// The style in map-parts is a light one. These are the colors of the Watch design (docs/design/watch).
const LAND = ['match', ['get', 'kind'], ['forest', 'trees'], '#263f3f', ['grassland', 'scrub', 'shrub'], '#2b4243', ['barren', 'bare'], '#3a4a4c', 'glacier', '#4a5b66', 'farmland', '#2c4142', 'urban_area', '#2c3b47', '#253a43'];
function darken(layers) {
  for (const layer of layers) {
    const {id, type} = layer, kind = layer['source-layer'], paint = layer.paint ??= {};
    if (type === 'background') paint['background-color'] = '#1d2c37';
    else if (type === 'fill') paint['fill-color'] = kind === 'earth' ? '#22343f' : kind === 'water' ? '#14283c' : kind === 'landcover' ? LAND
      : kind === 'buildings' ? '#41525f' : /park|green|zoo/.test(id) ? '#28433f' : '#2b3d48';
    else if (type === 'line') {
      paint['line-color'] = kind === 'water' ? '#4682a8' : kind === 'boundaries' ? '#8fa5a6' : id.endsWith('_casing') || /_casing_/.test(id) ? '#14212b'
      : /_other$/.test(id) ? '#c9b98f' : /highway|major/.test(id) ? '#8398a7' : '#667985';
      if (/_other$/.test(id)) Object.assign(paint, {'line-dasharray': [3, 2], 'line-width': ['interpolate', ['linear'], ['zoom'], 11, .8, 14, 1.8, 18, 4]}); // trails
    }
    // A shield and a one-way arrow are light pictures, made for dark text.
    else if (type === 'symbol' && id !== 'roads_shields') Object.assign(paint, {'text-color': kind === 'water' ? '#8fc3e6' : kind === 'places' ? '#e9eff4' : '#b9c8d4', 'text-halo-color': '#14212b'});
  }
}
// The satellite pictures lie under everything. The land's colors go away; roads and names stay, so that a place is still found.
const isCasing = id => id.endsWith('_casing') || /_casing_/.test(id);
function withPictures(style, url) {
  style.sources.satellite = {type:'raster', url:'pmtiles://' + url, tileSize:256, attribution:'Satellite: USGS'};
  const at = style.layers.findIndex(layer => layer.type !== 'background');
  style.layers.splice(at < 0 ? style.layers.length : at, 0, {id:'satellite', type:'raster', source:'satellite', layout:{visibility:'none'}, paint:{'raster-fade-duration':0}});
}
function setLook(look) {
  const pictures = look === 'satellite';
  for (const {id, type} of map.getStyle().layers) {
    if (id === 'satellite') map.setLayoutProperty(id, 'visibility', pictures ? 'visible' : 'none');
    else if (type === 'fill' || (type === 'line' && isCasing(id))) map.setLayoutProperty(id, 'visibility', pictures ? 'none' : 'visible');
    else if (type === 'line') map.setPaintProperty(id, 'line-opacity', pictures ? .7 : 1);
  }
  for (const button of document.querySelectorAll('.look button')) button.setAttribute('aria-pressed', String(button.value === look));
}
// What was chosen on this device, or else what the admin chose for everyone. The server's own screen always follows the admin.
function firstLook(manifest) {
  let mine = null;
  try { if (location.hash !== '#kiosk') mine = localStorage.getItem('map-look'); } catch { /* a browser that keeps nothing */ }
  return manifest.Satellite && (mine || manifest.First) === 'satellite' ? 'satellite' : 'street';
}
function lookButtons() {
  const box = document.createElement('div');
  box.className = 'maplibregl-ctrl maplibregl-ctrl-group look';
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'What the map shows');
  for (const [value, text] of [['street', 'Map'], ['satellite', 'Satellite']]) {
    const button = document.createElement('button');
    button.type = 'button'; button.value = value; button.textContent = text;
    button.onclick = () => { setLook(value); try { localStorage.setItem('map-look', value); } catch { /* only until the page is closed */ } };
    box.append(button);
  }
  return box;
}
// Another map was chosen, or a newer one arrived: start again with it. Not while a spot is being picked, or after a sign-in here.
let mapShown;
// Where the service had no picture, the map library takes a coarser one once it is told so; without that it waits forever.
const NO_PICTURE = 'no picture here';
async function askTile(request, stop) {
  const got = await protocol.tile(request, stop);
  if (request.type === 'image' && !got?.data) throw Error(NO_PICTURE);
  return got;
}
async function watchMap() {
  if (mapShown === undefined || token || frameMode === '#pick') return;
  try {
    const response = await fetch('/api/maps/v1/manifest', {cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(8000)});
    const now = response.ok ? JSON.stringify(await response.json()) : response.status === 404 ? '' : null;
    // Only when the page itself can be had too: on weak Wi-Fi the old map with its people is better than none.
    if (now !== null && now !== mapShown && (await fetch(location.pathname, {cache:'reload', signal:AbortSignal.timeout(8000)})).ok) location.reload();
  } catch { /* the next look finds it */ }
}
async function authorizedJson(url) {
  const response = await fetch(url, {cache:'no-store', credentials:'omit', redirect:'error', headers:authHeaders()});
  if (!response.ok) {
    const message = response.status === 401 ? (token ? 'Your sign-in expired. Sign in again.' : 'Sign in to view the map.')
      : response.status === 404 ? 'No map has been added to this Server yet.'
      : response.status === 503 ? 'Maps are switched off on this Server.'
      : 'The map could not be loaded ('+response.status+').';
    throw Object.assign(Error(message), {status:response.status});
  }
  return response.json();
}
function clearSession() {
  if (map) { map.remove(); map = null; }
  markers.clear();
  if (protocol) { maplibregl.removeProtocol('pmtiles'); protocol = null; }
  token = '';
  byId('password').value = '';
  byId('workspace').hidden = true;
  byId('login').hidden = false;
  byId('package-info').textContent = '';
}
async function showMap() {
  const manifest = await authorizedJson('/api/maps/v1/manifest');
  if (manifest.Version !== 2 || !manifest.Street || !manifest.Region) throw Error('This page is older than the map. Reload it.');
  mapShown = JSON.stringify(manifest);
  const style = await authorizedJson(localFile('parts/style.json'));
  if (style.version !== 8 || !Array.isArray(style.layers) || Object.keys(style.sources || {}).join(',') !== 'protomaps'
      || style.imports || style.sources.protomaps.type !== 'vector') throw Error('The map style is not compatible.');
  const archiveUrl = localFile('files/' + manifest.Street.Path), pictureUrl = manifest.Satellite && localFile('files/' + manifest.Satellite.Path);
  style.sources.protomaps.url = 'pmtiles://' + archiveUrl;
  style.sources.protomaps.attribution = '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a> · Protomaps · Landcover © <a href="https://esa-worldcover.org/en/data-access" target="_blank" rel="noopener noreferrer">ESA WorldCover</a>, CC BY 4.0';
  style.glyphs = location.origin + '/api/maps/v1/parts/fonts/{fontstack}/{range}.pbf';
  style.sprite = localFile('parts/sprites/v4/light');
  darken(style.layers);
  if (pictureUrl) withPictures(style, pictureUrl);
  protocol = new pmtiles.Protocol();
  for (const url of [archiveUrl, pictureUrl]) if (url) protocol.add(new pmtiles.PMTiles(new pmtiles.FetchSource(url, new Headers(authHeaders()))));
  maplibregl.addProtocol('pmtiles', askTile);
  const region = manifest.Region;
  // North stays up so the printed north arrow and scale bar stay true (Server V1 design).
  // Open fitted to the map's area and keep the view on it, so there is no empty grey map.
  const padX = (region.East-region.West)*0.15, padY = (region.North-region.South)*0.15;
  const area = whole = [[region.West,region.South],[region.East,region.North]];
  // Give the map box its real size before MapLibre measures it (a hidden box is 0 x 0).
  byId('workspace').hidden = false;
  map = new maplibregl.Map({container:'map', style, center:[(region.West+region.East)/2,(region.South+region.North)/2], zoom:9,
    maxBounds:[[region.West-padX,region.South-padY],[region.East+padX,region.North+padY]],
    dragRotate:false, pitchWithRotate:false, touchPitch:false,
    transformRequest:(url) => {
      if (url.startsWith('pmtiles://')) return {url};
      const target = new URL(url, location.href);
      if (target.origin !== location.origin || !/^\/api\/maps\/v1\/(files|parts)\//.test(target.pathname)) throw Error('External map asset blocked.');
      return {url:target.href,headers:authHeaders()};
    }});
  map.touchZoomRotate?.disableRotation();
  map.addControl(new maplibregl.NavigationControl({showCompass:false}), 'bottom-right');
  map.addControl({onAdd: everyoneButton, onRemove() {}}, 'bottom-right');
  map.addControl(scale = new maplibregl.ScaleControl({unit: units(), maxWidth:150}), 'bottom-left');
  if (pictureUrl) map.addControl({onAdd: lookButtons, onRemove() {}}, 'top-left');
  map.on('load', () => { if (pictureUrl) setLook(firstLook(manifest)); status('Map ready.'); });
  // On a small map the credits cover people: they fold up into their (i) after a few seconds. The page has them in full.
  window.setTimeout?.(() => { if (innerWidth <= 640) document.querySelector('.maplibregl-compact-show')?.classList.remove('maplibregl-compact-show'); }, 6000);
  map.on('movestart', event => { if (event.originalEvent) lookedAround = true; });
  map.on('resize', () => { if (!lookedAround && fitted !== null) fitPeople(true, false); });
  // Who is close together depends on the zoom.
  // Which side a name is on depends on the edges too, so also after the map moved to somebody.
  for (const moved of ['zoom', 'moveend']) map.on(moved, () => { redraw ||= requestAnimationFrame(() => { redraw = 0; drawMarks(); }); });
  map.on('error', event => event.error?.message === NO_PICTURE || status('Map load failed: '+String(event.error?.message || 'reload the page').slice(0,160), true));
  byId('package-info').textContent = 'Map data from '+manifest.Street.Date+(manifest.Satellite ? '. Satellite pictures stored '+manifest.Satellite.Date : '')+'.';
  byId('login').hidden = true;
  byId('signout').hidden = !token;
  byId('workspace').hidden = false;
  map.resize();
  map.fitBounds(area, {padding:16, animate:false});
  fitted = null;
  fitPeople();
  if (waiting) show(waiting);
}
// The view on everyone shown, and the Server where its place is known. Once when they first show, when
// other groups are chosen, and with the button; never while someone is looking around. Clear of the switch in the top corner.
let fitted = null, scale = null, lookedAround = false;
const units = () => groups?.units === 'km' ? 'metric' : 'imperial';
function fitPeople(again = false, animate = again) {
  const places = [...shown.people, ...(groups?.base ? [groups.base] : [])], key = JSON.stringify(groups?.show ?? 'all') + (shown.people.length > 0);
  if (!map?.easeTo || frameMode === '#pick' || (location.hash === '#kiosk' && !again) || !shown.people.length || (!again && fitted === key)) return;
  fitted = key;
  const lats = places.map(p => p.lat), lons = places.map(p => p.lon);
  map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {padding: {top: 74, bottom: 50, left: 50, right: 110}, maxZoom: 15, animate});
}
function everyoneButton() {
  const box = document.createElement('div'), button = document.createElement('button');
  box.className = 'maplibregl-ctrl maplibregl-ctrl-group';
  button.type = 'button'; button.className = 'everyone'; button.title = 'Show everyone';
  button.setAttribute('aria-label', 'Show everyone');
  button.onclick = () => { lookedAround = false; fitPeople(true); };
  box.append(button);
  return box;
}
byId('login').onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  status('Signing in and loading map…');
  try {
    if (location.protocol !== 'https:') throw Error('Use the secure HTTPS Server address to sign in.');
    const response = await fetch('/api/accounts/v1/login', {method:'POST',cache:'no-store',credentials:'omit',redirect:'error',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username:byId('username').value,password:byId('password').value})});
    if (!response.ok) throw Error('Sign-in failed. Check your username and password.');
    const result = await response.json();
    if (!result.token || !['admin','viewer'].includes(result.account?.role)) throw Error('This account cannot view maps.');
    token = result.token;
    byId('password').value = '';
    await showMap();
  } catch (error) { clearSession(); status(error.message, true); }
  finally { busy = false; }
};
byId('signout').onclick = async () => {
  if (busy) return;
  const session = token;
  clearSession();
  const local = 'Signed out on this device. ';
  const unconfirmed = local + 'The server did not confirm session revocation. Your session may remain active until it expires.';
  if (!session) { status(unconfirmed, true); return; }

  // Clear access before waiting for the server. Keep a new login from racing this reply.
  const submit = byId('login').querySelector('button');
  busy = submit.disabled = true;
  status(local + 'Checking with the server…');
  try {
    const response = await fetch('/api/accounts/v1/logout', {
      method:'POST', cache:'no-store', credentials:'omit', redirect:'error',
      headers:{Authorization:'Bearer '+session}, signal:AbortSignal.timeout(20000),
    });
    if (response.status === 204) status('Signed out.');
    else status(unconfirmed, true);
  } catch {
    status(local + 'The server could not be reached to confirm session revocation. Your session may remain active until it expires.', true);
  } finally {
    busy = submit.disabled = false;
  }
};
window.addEventListener('pagehide', clearSession);
// The map opens read-only without an account. A sign-in form is shown only
// when this Server requires one (decision 0013 profile), and only over HTTPS.
// The Gateway line under the map. The map works with or without a Gateway.
async function showGateway() {
  const el = byId('gateway');
  if (!el) return;
  let text = "The Server's status could not be read.", ok = false;
  try {
    const response = await fetch('/api/health', {cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(5000)});
    if (response.ok) {
      const radio = (await response.json())?.radio;
      ok = radio?.status === 'connected'; // BridgeServerRadioStatus: connected or unavailable
      text = ok ? 'Gateway connected.' : 'No Gateway is connected. The map still works without one.';
    }
  } catch { /* keep the plain message */ }
  el.textContent = text;
  el.classList?.toggle('ok', ok);
}
// The screen on the server opens this page with #kiosk. Its launcher restarts a stalled
// browser unless the window title keeps changing ("MeshTrail Server TSK-n"), so
// the kiosk rereads the Gateway line every 15 seconds and then changes the title
// once the page has drawn a frame. A map that cannot load is still a working page.
let kioskFrames = 0;
// While somebody sets up a phone or computer for the encrypted pages: the start of the certificate's fingerprint, to
// compare with what that device shows. Only here, on the screen connected to the server; the server gives it to no other.
async function showCheck() {
  const box = document.getElementById('check');
  if (!box) return;
  let check = null;
  try {
    const response = await fetch('/api/web/v1/check-code', {cache:'no-store', credentials:'omit', redirect:'error', signal: AbortSignal.timeout(5000)});
    if (response.ok) check = (await response.json()).check;
  } catch { /* no code */ }
  box.hidden = !check;
  const node = (tag, text) => Object.assign(document.createElement(tag), {textContent: text});
  box.replaceChildren(...(check ? [node('h2', 'Setting up a phone or computer?'), node('p', "The certificate it got must start with this code. If it doesn't, don't use it."),
    node('h3', 'Phone or Mac: SHA-256 fingerprint'), node('strong', check.others), node('h3', 'Windows: Thumbprint'), node('strong', check.windows)] : []));
}
async function kioskBeat() {
  await Promise.all([showGateway(), refreshPeople(), showCheck()]);
  if (document.visibilityState === 'visible') {
    window.requestAnimationFrame(() => {
      if (document.visibilityState === 'visible') document.title = 'MeshTrail Server TSK-' + ++kioskFrames;
    });
  }
  window.setTimeout(kioskBeat, 15000);
}
// People's last positions from the Gateway link (shown by default on the LAN).
const markers = new Map();
const STALE_MS = 15 * 60 * 1000, QUIET_MS = 30 * 60 * 1000; // faded, and reported as not heard
function heardText(ms, round = Math.round) {
  if (!(ms >= 0)) return '';
  const minutes = round(ms / 60000);
  return ms < 60000 ? 'just now' : minutes < 60 ? minutes + ' min ago' : round(minutes / 60) + ' h ago';
}
// When a position was last heard. The Gateway repeats it without a time for a while, so then
// the Server gives the earliest it can have been, and the text says "in the last".
const heard = p => Date.parse(p.heardUtc ?? p.receivedAtUtc);
function ageText(p, age) {
  const text = heardText(age, p.heardExact !== false ? Math.round : Math.ceil); // "in the last" must not be too short
  return p.heardExact !== false || !text.endsWith(' ago') ? text : 'in the last ' + text.replace(' ago', '');
}
// The signed-in admin screen shows this page in a frame: #admin tells it who was selected,
// #pick tells it which spot was clicked. This page never gets the Server's own location to
// show, except as the mark the admin is placing in #pick.
// While no Gateway could have heard them, they are not marked for it.
const tooQuiet = (p, age) => age > QUIET_MS && p.hears !== false;
const frameMode = window.parent && window.parent !== window ? location.hash : '';
const tell = message => window.parent.postMessage(message, location.origin);
// Links to the Server's other pages would open them inside the admin screen.
if (frameMode === '#admin' || frameMode === '#pick') {
  byId('page-links').hidden = true;
  document.body.classList.add('framed'); // the admin screen shows the uptime itself
}
// What the signed-in admin screen says: { show, calls: [ids of who needs assistance], list: [{ id, name, mark }], members: { id: [group ids] }, base, units }.
// Null, and always on the read-only map: no groups to tell apart, and nothing about where the Server is.
let groups = null, lastData = null;
if (frameMode === '#admin') {
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== window.parent) return;
    if (event.data?.type === 'show') return show(event.data.id);
    if (event.data?.type !== 'groups' || JSON.stringify(event.data.groups) === JSON.stringify(groups)) return; // it says so every few seconds
    const before = JSON.stringify([groups?.show, groups?.only]);
    groups = event.data.groups;
    scale?.setUnit?.(units());
    if (lastData) drawPeople(lastData);
    if (before !== JSON.stringify([groups.show, groups.only])) fitPeople();
  });
  tell({type:'ready'});
}
// One row per person: the newest of the positions that may show, and the groups those are for. An older
// Gateway does not say which group a position is for; then it is all the groups the person is in.
const calls = p => groups ? Boolean(groups.calls?.includes(p.id)) : p.assistance === true;
function onePerPerson(people) {
  const rows = new Map();
  for (const p of people) {
    if (groups?.only && !groups.only.includes(p.id) && !calls(p)) continue; // a map of a few people
    const inside = (p.group ? [p.group] : groups?.members[p.id] ?? []).filter(id => groups?.show.includes(id));
    if (groups && !inside.length && !calls(p) && (p.group || groups.members[p.id] || !groups.all)) continue;
    const row = rows.get(p.id), all = [...new Set([...(row?.groups ?? []), ...inside])];
    rows.set(p.id, {...(row && heard(row) >= heard(p) ? row : p), groups: all});
  }
  const list = groups?.list ?? [];
  return [...rows.values()].map(row => ({...row, call: calls(row), groups: list.filter(g => row.groups.includes(g.id))}))
    .sort((a, b) => b.call - a.call); // whoever needs assistance first
}
let selected = null, placed = null;
function select(id) {
  selected = id;
  drawMarks();
  tell({type:'person', id});
}
// Chosen in the admin screen's lists: marked here, and in view.
let waiting = null; // chosen before the map or their position was there
function show(id) {
  selected = id;
  waiting = null;
  lookedAround ||= Boolean(id);
  drawMarks();
  const p = shown.people.find(p => p.id === id);
  if (id && !(p && map)) waiting = id;
  else if (p && map.easeTo) map.easeTo({center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 13)});
}
// The home area while it is chosen: a circle on the ground.
function around(lat, lon, metres) {
  const up = metres / 111195, side = up / Math.max(.01, Math.cos(lat * Math.PI / 180));
  const ring = Array.from({length: 65}, (_, i) => [lon + side * Math.sin(i * Math.PI / 32), lat + up * Math.cos(i * Math.PI / 32)]);
  const data = {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: [ring]}};
  if (map.getSource('around')) return map.getSource('around').setData(data);
  map.addSource('around', {type: 'geojson', data});
  map.addLayer({id: 'around-fill', type: 'fill', source: 'around', paint: {'fill-color': '#7cc0f5', 'fill-opacity': .22}});
  map.addLayer({id: 'around-line', type: 'line', source: 'around', paint: {'line-color': '#7cc0f5', 'line-width': 2}});
}
function place(lat, lon) {
  if (!map) return;
  placed ??= new maplibregl.Marker({color:'#7cc0f5'});
  placed.setLngLat([lon, lat]).addTo(map);
}
function startPicking() {
  document.body.classList.add('pick');
  map.resize();
  map.on('click', event => {
    const lat = Number(event.lngLat.lat.toFixed(5)), lon = Number(event.lngLat.lng.toFixed(5));
    place(lat, lon);
    tell({type:'pick', lat, lon});
  });
  window.addEventListener('message', event => {
    if (event.origin === location.origin && event.source === window.parent && event.data?.type === 'mark') {
      const {lat, lon, metres, go} = event.data;
      place(lat, lon);
      if (metres) around(lat, lon, metres);
      if (metres && go) map.jumpTo({center: [lon, lat], zoom: 15 - Math.log2(metres / 100)});
    }
  });
  tell({type:'ready'});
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
async function refreshPeople() {
  const list = byId('people');
  if (!list) return;
  if (!frameMode) void globalThis.showHome?.();
  // Inside the signed-in admin screen everyone shows, also when the read-only map hides them.
  const signedIn = frameMode === '#admin' || frameMode === '#pick';
  let data;
  try {
    const response = await fetch(signedIn ? '/api/admin/v1/positions' : '/api/live/v1/positions', {cache:'no-store',
      credentials:signedIn ? 'same-origin' : 'omit', headers:signedIn ? {'X-MeshTrail-Admin':'1'} : {}, redirect:'error', signal:AbortSignal.timeout(5000)});
    if (response.status === 401 && signedIn) data = {}; // signed out: nobody stays on the map
    else if (!response.ok) throw Error(String(response.status));
    else data = await response.json();
  } catch { if (!frameMode) globalThis.showBars?.(null); return showUptime(null); }
  if (!frameMode) globalThis.showBars?.(data, true);
  showUptime(data);
  lastData = data;
  drawPeople(data);
}
function drawPeople(data) {
  const list = byId('people');
  const people = onePerPerson(Array.isArray(data?.people) ? data.people : []);
  const now = Date.parse(data.serverTimeUtc) || Date.now();
  // The admin screen has its own list, beside this map.
  if (!groups) list.replaceChildren(...people.map(p => {
    const item = document.createElement('li'), who = document.createElement('span'), when = document.createElement('small'), age = now - heard(p);
    who.className = 'who'; who.textContent = p.name;
    when.className = 'when'; when.textContent = ageText(p, age) + (Number.isFinite(p.battery) ? ' · ' + p.battery + '%' : '');
    item.className = (p.call ? 'call ' : '') + (age > STALE_MS ? 'stale' + (tooQuiet(p, age) ? ' quiet' : '') : '');
    const text = document.createElement('div'), needs = document.createElement('b');
    needs.textContent = 'Needs assistance';
    text.append(who, ...(p.call ? [needs] : []), when);
    item.append(avatar(p, now), text);
    return item;
  }));
  const empty = byId('people-empty');
  if (empty) {
    empty.hidden = people.length > 0;
    empty.textContent = data.positionsHidden ? "Only admins can see people's positions on this Server."
      : 'No positions yet. People show here when they share their position in a group that may show on this map.';
  }
  shown = {people, now};
  drawMarks();
  fitPeople();
  showCalls();
  if (waiting) show(waiting);
}
// Someone new who needs assistance: the map goes there once when they are not in view. After that it is left to whoever looks at it. When nobody needs it any more it goes back, unless someone moved it.
let called = [], wentThere = false, whole = null; // whole: the area of the map
function showCalls() {
  if (!map?.getBounds || frameMode === '#pick') return;
  const now = shown.people.filter(p => p.call), fresh = now.filter(p => !called.includes(p.id));
  called = now.map(p => p.id);
  if (!now.length && wentThere) {
    wentThere = false;
    if (location.hash === '#kiosk') map.fitBounds(whole, {padding: 16}); else if (!lookedAround) fitPeople(true);
    return;
  }
  const view = map.getBounds();
  if (fresh.every(p => view.contains([p.lon, p.lat]))) return;
  wentThere = true;
  const lats = now.map(p => p.lat), lons = now.map(p => p.lon); // all of them, so nobody goes out of view for the next
  map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {padding: {top: 80, bottom: 60, left: 60, right: 190}, maxZoom: Math.max(map.getZoom(), 13)});
}
const initials = name => name.trim().split(/\s+/).map(w => [...w][0]).join('').slice(0, 2).toUpperCase();
// A person's circle in the color of their group, both colors for someone in two; hollow once not heard for 15 minutes.
function avatar(p, now) {
  const node = document.createElement('i'), marks = p.groups.map(g => g.mark);
  node.className = 'av' + (now - heard(p) > STALE_MS ? ' old' : '');
  node.setAttribute('aria-hidden', 'true');
  node.style.setProperty('--c', 'var(--g' + (marks[0] ?? 0) + ')');
  if (marks.length > 1) node.style.setProperty('--c2', 'var(--g' + marks[1] + ')');
  node.textContent = initials(p.name);
  return node;
}
// ---- marks on the map ----
// People close together share one spot with their names one under the other. Where there is no room for
// the names, or for more than six of them, one mark tells how many they are; zooming in opens it, and the People
// list always names everyone. A spot stands on the place of one of its people, the others are at most APART_PX away.
const BOX_PX = 30, ROW_PX = 32, NEAR_PX = 43, APART_PX = 66, ROWS = 6, CALL_PX = 48;
let shown = {people: [], now: 0}, redraw = 0, pen = null;
const widths = new Map();
function textWidth(text) {
  if (!widths.has(text)) {
    pen ??= document.createElement('canvas').getContext('2d');
    pen.font = '600 15px ' + getComputedStyle(document.body).fontFamily;
    if (widths.size > 1000) widths.clear();
    widths.set(text, Math.ceil(pen.measureText(text).width));
  }
  return widths.get(text);
}
const lateText = (p, now) => now - heard(p) > STALE_MS ? ageText(p, now - heard(p)) : '';
const callText = (p, now) => 'Needs assistance' + (lateText(p, now) && ', ' + lateText(p, now));
const nameWidth = p => p.call ? Math.max(textWidth(p.name) * 1.2, textWidth(callText(p, shown.now))) + 48 : Math.max(textWidth(p.name), textWidth(lateText(p, shown.now))) + 24;
// How many of a spot show their name; of a larger crowd not all, but always whoever needs assistance.
const named = spot => spot.people.length <= ROWS ? spot.people.length : Math.max(ROWS - 1, spot.people.filter(p => p.call).length);
const moreText = spot => 'and ' + (spot.people.length - named(spot)) + ' more';
const heightOf = spot => (named(spot) + (named(spot) < spot.people.length)) * ROW_PX + spot.people.filter(p => p.call).length * (CALL_PX - ROW_PX);
const calling = spot => spot.people.some(p => p.call);
// With names on that side; without a side, only the mark.
function boxOf(spot, side) {
  const mark = BOX_PX / 2, half = side ? heightOf(spot) / 2 : mark, wide = side ? Math.max(...spot.people.map(nameWidth), named(spot) < spot.people.length ? textWidth(moreText(spot)) + 40 : 0) : mark;
  if (side === 'over' || side === 'under') return {left: spot.x - (wide - 26) / 2, right: spot.x + (wide - 26) / 2, top: spot.y - (side === 'over' ? 74 : half), bottom: spot.y + (side === 'over' ? half : 74)};
  return {left: spot.x - (side === 'left' ? wide : mark), right: spot.x + (side === 'right' ? wide : mark), top: spot.y - half, bottom: spot.y + half};
}
const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
// people: with x and y in pixels. Returns spots {people, x, y, at, side}; side is null where the names have no room.
function layOut(people) {
  // Always in the same order, so nothing jumps with each refresh; who needs assistance first, then the chosen person, so theirs is shown.
  const order = [...people].sort((a, b) => b.call - a.call || (b.id === selected) - (a.id === selected) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let spots = [];
  const room = map?.getContainer?.(), wide = room?.clientWidth || Infinity, high = room?.clientHeight || Infinity;
  // Whoever needs assistance: the name always shows, inside the map, also over or under the mark.
  // At an edge where no side is all inside: the one of which the least is cut off.
  const cutOff = box => Math.round((box.right - box.left) * (box.bottom - box.top) - overlap(box, {left: 0, top: 0, right: wide, bottom: high}));
  const sidesOf = spot => {
    if (!calling(spot)) return ['right', 'left'];
    const sides = (spot.people.length === 1 ? ['right', 'left', 'over', 'under'] : ['right', 'left']).map(side => [side, cutOff(boxOf(spot, side))]).sort((a, b) => a[1] - b[1]);
    return sides.filter(([, cut]) => cut < 1 || cut === sides[0][1]).map(([side]) => side);
  };
  for (const p of order) {
    const near = spots.find(s => far(s, p) < NEAR_PX);
    if (near) near.people.push(p); else spots.push({people: [p], x: p.x, y: p.y, at: p});
  }
  for (;;) {
    // The chosen person's spot, then from left to right, each on the side that is free.
    const done = [], columns = new Map(spots.map(s => [s, {left: s.x - BOX_PX / 2, right: s.x + BOX_PX / 2, top: s.y - heightOf(s) / 2, bottom: s.y + heightOf(s) / 2}]));
    let joined = false;
    for (const spot of [...spots].sort((a, b) => calling(b) - calling(a) || (b.at.id === selected) - (a.at.id === selected) || a.x - b.x || a.y - b.y)) {
      columns.delete(spot);
      const taken = [...columns.values(), ...done], sides = sidesOf(spot);
      spot.side = sides.find(side => { const box = boxOf(spot, side); return !taken.some(other => meet(box, other)); }) ?? null;
      if (!spot.side && calling(spot)) {
        // Two of them side by side: one spot for both.
        const next = spots.find(s => s !== spot && calling(s) && [...spot.people, ...s.people].every(p => far(s, p) <= APART_PX));
        if (next) { next.people.push(...spot.people); spots = spots.filter(s => s !== spot); joined = true; break; }
        spot.side = sides[0];
      }
      if (!spot.side && people.length <= 30) {
        // A few people: rather share the next spot than lose the name.
        const next = spots.filter(s => s !== spot && s.people.length + spot.people.length <= ROWS && spot.people.every(p => far(s, p) <= APART_PX)).sort((a, b) => far(a, spot) - far(b, spot))[0];
        if (next) { next.people.push(...spot.people); spots = spots.filter(s => s !== spot); joined = true; break; }
      }
      done.push(boxOf(spot, spot.side));
    }
    if (!joined) break;
  }
  // Now that all have a side: they cover as little as they can of each other.
  const callers = spots.filter(calling);
  for (let round = 0; round < 3 && callers.length > 1; round++) for (const spot of callers) {
    const covers = side => callers.reduce((sum, s) => sum + (s === spot ? 0 : overlap(boxOf(spot, side), boxOf(s, s.side))), 0);
    if (covers(spot.side) > 0) spot.side = sidesOf(spot).sort((a, b) => covers(a) - covers(b))[0];
  }
  for (const spot of spots) spot.people.sort((a, b) => b.call - a.call || (spot.people.length > ROWS && (b.id === selected) - (a.id === selected)) || a.name.localeCompare(b.name));
  return spots;
}
function personRow(p, now) {
  const row = document.createElement('div'), name = document.createElement('span'), late = lateText(p, now);
  row.className = 'person' + (p.call ? ' call' : '') + (late ? ' stale' : '') + (tooQuiet(p, now - heard(p)) ? ' quiet' : '') + (p.id === selected ? ' selected' : '');
  row.setAttribute('data-id', p.id);
  name.textContent = p.name;
  if (late || p.call) { const small = document.createElement('small'); small.textContent = p.call ? callText(p, now) : late; name.append(small); }
  row.append(avatar(p, now), name);
  if (frameMode === '#admin') { row.classList.add('choose'); row.onclick = () => select(p.id); }
  return row;
}
// One mark for people whose names have no room. The names are in its tip, and a click goes closer.
function countMark(people, text) {
  const mark = document.createElement('button');
  mark.type = 'button'; mark.className = text ? 'more' : 'many';
  mark.textContent = text ?? String(people.length);
  mark.title = people.map(p => p.name).join(', ');
  mark.setAttribute('aria-label', people.length + ' people here: ' + mark.title);
  if (people.some(p => p.id === selected)) mark.className += ' selected';
  mark.ids = people.map(p => p.id);
  if (!text && mark.textContent.length > 2) mark.style.fontSize = '10px';
  mark.onclick = () => map.easeTo({center: mark.closest('.spot').at, zoom: map.getZoom() + 2});
  return mark;
}
function drawMarks() {
  if (!map || !maplibregl.Marker) return;
  const {people, now} = shown;
  const spots = map.project ? layOut(people.map(p => ({...p, ...(({x, y}) => ({x, y}))(map.project([p.lon, p.lat]))})))
    : people.map(p => ({people: [p], at: p, side: 'right'}));
  const seen = new Set();
  for (const spot of spots) {
    const at = [spot.at.lon, spot.at.lat], many = spot.people.length;
    let rows;
    if (!spot.side && many > 1) rows = [countMark(spot.people)];
    else if (named(spot) < many) rows = [...spot.people.slice(0, named(spot)).map(p => personRow(p, now)), countMark(spot.people.slice(named(spot)), moreText(spot))];
    else rows = spot.people.map(p => personRow(p, now));
    if (!spot.side && many === 1) { rows[0].classList.add('bare'); rows[0].title = spot.people[0].name; }
    // The same people looking the same keep their element, so a click is not lost while it is drawn again.
    const key = spot.side + ' ' + spot.people.map(p => p.id).join(' ') + rows.map(r => r.outerHTML.replace(' selected', '')).join('');
    seen.add(key);
    if (markers.has(key)) { markers.get(key).setLngLat(at); markers.get(key).getElement().at = at; }
    else {
      const element = document.createElement('div'), stack = document.createElement('div');
      element.className = 'spot ' + (spot.side ?? 'full') + (calling(spot) ? ' first' : '');
      element.at = at;
      stack.append(...rows);
      element.append(stack);
      markers.set(key, new maplibregl.Marker({element, anchor:'center'}).setLngLat(at).addTo(map));
    }
  }
  if (groups?.base) {
    const at = [groups.base.lon, groups.base.lat];
    seen.add('server');
    if (markers.has('server')) markers.get('server').setLngLat(at);
    else {
      const element = document.createElement('div'), name = document.createElement('span');
      element.className = 'base-mark'; name.textContent = 'Server';
      element.append(document.createElement('i'), name);
      markers.set('server', new maplibregl.Marker({element, anchor:'center'}).setLngLat(at).addTo(map));
    }
    // Its word gives way to people standing there.
    const p = map.project?.(at), word = p && {left: p.x - 13, right: p.x + textWidth('Server') + 26, top: p.y - 13, bottom: p.y + 13};
    markers.get('server').getElement().classList.toggle('bare', Boolean(p) && spots.some(spot => meet(boxOf(spot, spot.side), word)));
  }
  for (const [key, marker] of markers) if (!seen.has(key)) { marker.remove(); markers.delete(key); }
  for (const marker of markers.values())
    for (const row of marker.getElement().querySelectorAll('.person,.many,.more')) row.classList.toggle('selected', row.ids?.includes(selected) ?? row.getAttribute('data-id') === selected);
}
async function openView() {
  window.setInterval?.(watchMap, 60000);
  if (location.hash === '#kiosk') kioskBeat();
  else {
    showGateway(); refreshPeople();
    window.setInterval?.(() => { showGateway(); refreshPeople(); }, 15000);
  }
  busy = true;
  status('Loading the map…');
  try { await showMap(); if (frameMode === '#pick') startPicking(); else refreshPeople(); }
  catch (error) {
    clearSession();
    // Looked at again every minute: a map may be added, or the server answer again.
    if (error.status === 404) mapShown = ''; else if (error.status !== 401 && !/webgl/i.test(String(error.message))) mapShown = null;
    if (error.status === 401 && location.protocol === 'https:') status('Sign in to view the map.');
    else if (error.status === 401) { byId('login').hidden = true; status('This Server requires a sign-in over its secure HTTPS address.', true); }
    else if (/webgl/i.test(String(error.message))) { byId('login').hidden = true; status('This browser cannot draw the map (WebGL is off or unavailable). Try another browser or device.', true); }
    else { byId('login').hidden = true; status(error.message, true); }
  } finally { busy = false; }
}
if (!globalThis.MAP_TEST_NO_AUTOSTART) openView();
