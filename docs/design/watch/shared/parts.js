// Content blocks that all four designs arrange in their own way.
const st = s => `<span class="st" title="Not finished yet">${s}</span>`;
const field = (l, c, hint = '', tag = '') => `<div class="field"><div class="fl">${l}${tag ? st(tag) : ''}${hint ? `<small>${hint}</small>` : ''}</div><div class="fc">${c}</div></div>`;
const toggle = (on, l = '') => `<label class="sw"><input type="checkbox"${on ? ' checked' : ''}${l ? ` aria-label="${l}"` : ''}><i></i></label>`;
const btn = (t, a = '', c = '', i = '') => `<button type="button" class="btn ${c}" ${a || `data-do="${t}"`}>${i ? icon(i) : ''}${t}</button>`;
const dot = g => `<i class="dot" style="--c:var(--g${g})"></i>`;

const metres = p => Math.hypot(p.x - BASE.x, p.y - BASE.y) * M_PER_UNIT;
function dist(p) { const m = metres(p); if (S.unit === 'mi') { const f = m * 3.28084; return f < 1000 ? `${Math.round(f / 10) * 10} ft` : `${(m / 1609.34).toFixed(1)} mi`; } return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`; }
const bearing = p => (Math.atan2(p.x - BASE.x, BASE.y - p.y) * 180 / Math.PI + 360) % 360;
const compass = p => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(bearing(p) / 45) % 8];
const where = p => p.hidden ? 'Not sharing' : `${dist(p)} ${compass(p)}`;
const ago = p => p.ago === 0 ? 'Just now' : `${p.ago} min ago`;
const lvl = r => r > -75 ? 4 : r > -90 ? 3 : r > -100 ? 2 : r > -112 ? 1 : 0;
const sigWord = r => ['No signal', 'Weak', 'Fair', 'Good', 'Strong'][lvl(r)];
const signal = (r, word = true) => `<span class="sig l${lvl(r)}" title="${r} dBm"><i></i><i></i><i></i><i></i>${word ? `<em>${sigWord(r)}</em>` : ''}</span>`;
const batt = b => `<span class="bat${b < 20 ? ' low' : ''}"><i style="--w:${b}%"></i>${b}%</span>`;
const av = p => `<span class="av${p.tracker ? ' trk' : ''}${p.ago > 15 ? ' late' : ''}" style="--c:var(--g${p.g})">${initials(p)}</span>`;
const members = g => PEOPLE.filter(p => !g || p.g === g);
const late = () => PEOPLE.filter(p => p.ago > 15);

const personMenu = p => menu(icon('more'), [{ t: 'Show on map', go: 'map', i: 'map' }, { t: 'Message group', go: 'messages/' + p.g, i: 'chat' }, { t: 'Make group admin', s: 'Hand over if this server is lost' }, '-', { t: `Remove ${p.name.split(' ')[0]} from group`, bad: 1 }], { cls: 'mini', label: `More for ${p.name}` });

function personCard(p) {
  return `<div class="pc" style="--c:var(--g${p.g})"><header>${av(p)}<div><h3>${p.name}</h3><p>${dot(p.g)}${GROUPS[p.g - 1].name}${p.tracker ? `, ${p.tracker.toLowerCase()} tracker` : ''}</p></div><button type="button" class="ib" data-unpick aria-label="Close">${icon('x')}</button></header>
  ${p.ago > 15 ? `<p class="alert">${icon('warn')}Not heard for ${p.ago} minutes</p>` : ''}
  <div class="pcg"><svg class="compass" viewBox="0 0 60 60" aria-hidden="true"><circle cx="30" cy="30" r="27"/><path class="ticks" d="M30 3v6M30 51v6M3 30h6M51 30h6"/><path class="needle" transform="rotate(${bearing(p)} 30 30)" d="M30 10l7 24-7-4-7 4z"/></svg>
  <dl><div><dt>From server</dt><dd>${where(p)}</dd></div><div><dt>Signal</dt><dd>${signal(p.rssi)}</dd></div><div><dt>Last heard</dt><dd>${ago(p)}</dd></div><div><dt>Battery</dt><dd>${batt(p.bat)}</dd></div></dl></div>
  <footer class="adm">${btn('Message group', `data-go="messages/${p.g}"`, 'pri')}${personMenu(p)}</footer></div>`;
}

function peopleTable(g, { group = !g, check = false } = {}) {
  return `<div class="tw"><table class="pt"><thead><tr><th>Name</th>${group ? '<th>Group</th>' : ''}<th>Signal</th><th>From server</th><th>Last heard</th><th>Battery</th><th><span class="vh">Actions</span></th></tr></thead><tbody>${members(g).map(p => `<tr data-name="${p.name}"${p.ago > 15 ? ' class="late"' : ''}><td><button type="button" class="pn" data-person="${p.id}">${av(p)}<span>${p.name}${p.tracker ? `<small>${p.tracker} tracker</small>${st('V1')}` : ''}</span></button></td>${group ? `<td>${dot(p.g)}${GROUPS[p.g - 1].name}</td>` : ''}<td>${signal(p.rssi)}</td><td>${where(p)}</td><td>${ago(p)}</td><td>${batt(p.bat)}</td><td class="ac">${personMenu(p)}</td></tr>`).join('')}</tbody></table></div>`;
}
const peopleList = g => `<ul class="pl">${members(g).map(p => `<li data-name="${p.name}"><button type="button" data-person="${p.id}">${av(p)}<span><b>${p.name}</b><small>${p.ago > 15 ? `Not heard for ${p.ago} min` : where(p)}</small></span>${signal(p.rssi, false)}</button></li>`).join('')}</ul>`;

function thread(g, compose = true) {
  return `<div class="th" style="--c:var(--g${g})"><ol>${MESSAGES[g].map(m => { const p = PEOPLE.find(p => p.id === m.who); return `<li class="${m.ann ? 'ann' : m.me ? 'me' : ''}">${p ? av(p) : ''}<div><header><b>${m.ann ? 'Announcement' : m.me ? 'Server' : p.name}</b><time>${m.at}</time></header><p>${m.text}</p></div></li>`; }).join('')}</ol>${compose ? `<form class="cmp adm" data-send><input aria-label="Message ${GROUPS[g - 1].name}" placeholder="Message ${GROUPS[g - 1].name}"><button type="button" class="btn pri" data-do="Send">${icon('send')}Send</button></form>` : ''}</div>`;
}

const ATT = () => [
  ...late().map(p => ({ k: 'bad', t: `${p.name} has not been heard for ${p.ago} minutes`, s: `Last seen ${where(p)} of the server`, b: 'Show', a: `data-person="${p.id}"` })),
  { k: 'warn', t: 'Biscuit’s tracker battery is at 12%', s: 'Harlan family', b: 'Show', a: 'data-person="biscuit"' },
  { k: 'info', t: 'Base mast needs newer firmware', s: 'Members can’t choose public groups until it is updated', b: 'Open', a: 'data-go="gateways"' },
];
const attention = () => `<ul class="att">${ATT().map(a => `<li class="${a.k}">${icon(a.k === 'info' ? 'antenna' : 'warn')}<div><b>${a.t}</b><small>${a.s}</small></div>${btn(a.b, a.a, 'sm')}</li>`).join('')}</ul>`;
const requests = () => `<ul class="req">${REQUESTS.map(r => `<li><div><b>${r.name}</b><small>${r.dev}, ${r.at}</small></div>${dd({ label: `Group for ${r.name}`, opts: gOpts(), sel: String(r.g), cls: 'sm' })}<span class="bs">${btn('Deny', '', 'sm')}${btn('Approve', '', 'sm pri')}</span></li>`).join('')}</ul>`;

const mapFilters = () => `<div class="mf">${dd({ label: 'Groups on the map', opts: S.pub ? gOpts().filter(o => GROUPS[o.v - 1].pub) : gOpts(), sel: gOpts().map(o => o.v).filter(v => !S.off.has(+v)), multi: true, all: 'All groups', act: 'groups' })}<span class="adm">${dd({ label: 'Time shown', opts: [{ v: 'live', t: 'Live' }, { v: 'hour', t: 'Last hour' }, { v: 'day', t: 'Since this morning' }], sel: S.track, act: 'track' })}${st('Later')}</span><span class="adm">${btn('Add note', 'data-dlg="note"', '', 'pin')}${st('V1')}</span></div>`;

const checkin = () => `<div class="ci"><ol class="steps">
  <li><h3>Find the device</h3><p>Turn it on near the server, or scan the code on its screen.</p><div class="row">${dd({ label: 'Device', opts: [{ v: 'a', t: 'Trail-03BC', s: 'Heltec V4, strongest signal' }, { v: 'b', t: 'Trail-91D0', s: 'ThinkNode M1' }] })}${btn('Scan code', '', '', 'qr')}</div></li>
  <li><h3>Who is carrying it?</h3><div class="row"><input aria-label="Name" placeholder="Name">${dd({ label: 'Carried by', opts: [{ v: 'p', t: 'Person' }, { v: 'k', t: 'Kid', s: 'Tracker only' }, { v: 'd', t: 'Pet', s: 'Tracker only' }, { v: 'b', t: 'Backpack', s: 'Tracker only' }] })}</div></li>
  <li><h3>Pick a group</h3><div class="row">${dd({ label: 'Group', opts: gOpts(), sel: '3' })}${btn('Check in', '', 'pri')}</div></li></ol></div>`;
const recent = () => `<ul class="rc">${[['erin', '8:12 AM'], ['milo', '8:10 AM'], ['biscuit', '8:09 AM'], ['lucy', '7:58 AM'], ['bea', '7:51 AM']].map(([i, t]) => { const p = PEOPLE.find(p => p.id === i); return `<li>${av(p)}<div><b>${p.name}</b><small>${GROUPS[p.g - 1].name}</small></div><time>${t}</time></li>`; }).join('')}</ul>`;

const gateways = () => `<div class="gws">${GATEWAYS.map(g => `<section class="gw"><header>${icon('antenna')}<div><h3>${g.name}</h3><p>${g.model}</p></div><span class="ok">Connected</span></header><dl><div><dt>Last packet</dt><dd>${g.heard}</dd></div><div><dt>Hears best</dt><dd>${g.serves} devices</dd></div><div><dt>Groups carried</dt><dd>${g.groups}</dd></div><div><dt>Connected by</dt><dd>${g.link}</dd></div><div><dt>Running for</dt><dd>${g.up}</dd></div><div><dt>Firmware</dt><dd>${g.fw}</dd></div></dl>${g.note ? `<p class="alert soft">${icon('warn')}${g.note}</p>` : ''}<footer>${menu(`Manage${icon('down')}`, [{ t: 'Rename' }, { t: 'Set-up page', s: 'Opens in the browser' }, { t: 'Restart gateway' }, '-', { t: 'Disconnect', bad: 1 }])}</footer></section>`).join('')}</div>`;
const heard = () => `<div class="tw"><table><thead><tr><th>Device</th><th>Model</th><th>Heard by</th><th>Signal</th><th>Last heard</th><th>Status</th></tr></thead><tbody>${HEARD.map(h => `<tr><td><b>${h[0]}</b></td><td>${h[1]}</td><td>${h[2]}</td><td>${signal(h[3])}</td><td>${h[4]}</td><td>${h[5]}</td></tr>`).join('')}</tbody></table></div>`;

const SET = {
  general: () => field('Server name', '<input value="Cedar Ridge">', 'Shown at the top of every screen')
    + field('Location', dd({ label: 'Location', opts: ['Set on the map', 'Use a gateway’s position', 'Enter coordinates'] }), 'Distances and directions are measured from here')
    + field('Distance units', dd({ label: 'Distance units', opts: [{ v: 'mi', t: 'Miles and feet' }, { v: 'km', t: 'Kilometres and metres' }], sel: S.unit, act: 'unit' }))
    + field('Server type', dd({ label: 'Server type', opts: ['General', 'Farm', 'Race', 'Pets'] }), 'Changes the words and defaults to suit the job', 'Later')
    + field('Site', dd({ label: 'Site', opts: ['Cedar Ridge'] }), 'One server can look after several places', 'Later'),
  access: () => field('Public view', toggle(true, 'Public view'), 'Anyone on this Wi-Fi can open the map without signing in')
    + field('Show positions only to admins', toggle(false, 'Show positions only to admins'), 'The public view keeps the map but hides people')
    + field('Groups on the public map', dd({ label: 'Groups on the public map', opts: gOpts(), sel: ['1', '2', '3'], multi: true, all: 'All groups' }), '', 'Needs firmware')
    + field('Encrypted web access', toggle(false, 'Encrypted web access'), 'Uses HTTPS between this server and your browser', 'Before release')
    + field('Admin password', btn('Change password')),
  backups: () => field('Daily backup', dd({ label: 'Backup time', opts: ['At 3:00 AM', 'At noon', 'At midnight', 'Off'] }), 'Backups are saved on this server’s own disk')
    + `<div class="tw"><table><thead><tr><th>Backup</th><th>Size</th><th>Result</th><th></th></tr></thead><tbody>${BACKUPS.map(b => `<tr><td>${b[0]}</td><td>${b[1]}</td><td>${b[2]}</td><td class="ac">${menu(icon('more'), [{ t: 'Download' }, { t: 'Restore' }, { t: 'Delete', bad: 1 }], { cls: 'mini', label: 'Backup actions' })}</td></tr>`).join('')}</tbody></table></div>${btn('Back up now')}`,
  about: () => `<dl class="kv"><div><dt>Version</dt><dd>Server 1.0 concept</dd></div><div><dt>Running for</dt><dd>3 days 4 h</dd></div><div><dt>Disk space</dt><dd>41 GB free of 64 GB</dd></div><div><dt>Address</dt><dd>meshtrail.local</dd></div><div><dt>License</dt><dd>Free and open source</dd></div></dl><div class="row">${btn('Restart server')}${btn('Save log file')}</div>`,
};
const settings = () => tabs('Server settings', [['General', SET.general()], ['Access', SET.access()], ['Backups', SET.backups()], ['About', SET.about()]], 'set');

const groupMenu = g => menu(icon('more'), [{ t: 'Rename group' }, { t: 'Add a tracker', dlg: 'tracker' }, { t: 'Create a sub-group', s: 'Mutes chat, keeps tracking' }, '-', { t: 'End group', bad: 1 }], { cls: 'mini', label: `More for ${GROUPS[g - 1].name}` });
const account = () => `<span class="adm">${menu(`${icon('user')}<span class="txt">Admin</span>${icon('down')}`, [{ t: 'Server settings', go: 'server', i: 'server' }, { t: 'See the public view', act: 'pub', i: 'map' }, '-', { t: 'Sign out', go: 'signin' }], { cls: 'acct', label: 'Account' })}</span><span class="pubo"><a class="btn pri" href="#/signin">Sign in</a></span>`;
const bell = () => `<span class="adm">${menu(`${icon('bell')}<b class="cnt">${ATT().length + REQUESTS.length}</b>`, [...late().map(p => ({ t: `${p.name} not heard`, s: `${p.ago} minutes`, go: 'map' })), { t: 'Biscuit’s battery is low', s: '12% left', go: 'groups/4' }, { t: 'Base mast needs newer firmware', go: 'gateways' }, { t: '2 devices asking to join', go: 'gateways' }], { cls: 'bell', label: 'Needs attention', head: '<h4>Needs attention</h4>' })}</span>`;
const NAV = [['map', 'Map', 'map'], ['groups', 'Groups', 'people', 1], ['messages', 'Messages', 'chat', 1], ['checkin', 'Check-in', 'checkin', 1], ['gateways', 'Gateways', 'antenna', 1], ['server', 'Server', 'server', 1]];
const navLinks = (list = NAV) => list.map(([r, t, i, a]) => `<a href="#/${r}" data-nav="${r}"${a ? ' class="adm"' : ''}>${icon(i)}<span>${t}</span></a>`).join('');
const logo = `<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><path d="M4 25 12 9l5 9 3-5 8 12z"/><path class="lw" d="M16 5.500a8 8 0 0 1 8 5M16 1.500a12 12 0 0 1 11.500 8"/></svg>`;
const brand = `<a class="brand" href="#/">${logo}<span>MeshTrail<small>Cedar Ridge</small></span></a>`;

function signin() {
  return `<div class="si"><form data-signin>${logo}<h1>Sign in to Cedar Ridge</h1><label>Admin password<input type="password" placeholder="Any text works here" autocomplete="off"></label><button class="btn pri">Sign in</button><button type="button" class="btn" data-run="pub">Just view the map</button><p>This server runs on your own network and doesn’t need the internet.</p></form></div>`;
}
