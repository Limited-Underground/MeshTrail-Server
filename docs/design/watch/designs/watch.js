// Watch: a dispatch desk for a big screen in a dim room.
// Every page is a set of full-height panes: choose on the left, work in the middle, details on the right.
const DESK = { sort: 'need', feeds: new Set([1, 2, 3, 4]), heard: 'all' };
const head = (t, x = '', sub = '') => `<header class="wh"><h1>${t}${sub ? `<small>${sub}</small>` : ''}</h1><div class="row">${x}</div></header>`;
const pane = (c, body) => `<section class="pane ${c}">${body}</section>`;
const isLate = p => p.ago > 15, lowBat = p => p.bat < 20;

/* people table, worst first unless told otherwise */
const SORTS = {
  need: (a, b) => urgency(a) - urgency(b) || b.ago - a.ago,
  group: (a, b) => a.g - b.g,
  far: (a, b) => metres(b) - metres(a),
  name: (a, b) => a.name.localeCompare(b.name),
};
const urgency = p => isLate(p) ? 0 : lowBat(p) ? 1 : lvl(p.rssi) < 2 ? 2 : 3;
const sortBy = () => dd({ label: 'Sort people', opts: [{ v: 'need', t: 'Problems first' }, { v: 'group', t: 'By group' }, { v: 'far', t: 'Farthest first' }, { v: 'name', t: 'By name' }], sel: DESK.sort, act: 'sort' });
function table(g) {
  const list = members(g).filter(p => g || S.route !== 'map' || !S.off.has(p.g)).sort(SORTS[DESK.sort]);
  if (!list.length) return '<p class="empty">No groups are shown. Choose one from the groups list above the map.</p>';
  return `<table class="pt"><thead><tr><th>Name</th>${g ? '' : '<th class="c-g">Group</th>'}<th>Signal</th><th>From server</th><th>Last heard</th><th class="c-b">Battery</th><th><span class="vh">Actions</span></th></tr></thead><tbody>${list.map(p => `<tr data-row="${p.id}" class="${isLate(p) ? 'late' : ''}${S.sel === p.id ? ' on' : ''}"><td><button type="button" class="pn" data-person="${p.id}">${av(p)}<span>${p.name}${p.tracker ? `<small>${p.tracker} tracker</small>${st('V1')}` : ''}</span></button></td>${g ? '' : `<td class="c-g">${dot(p.g)}${GROUPS[p.g - 1].name}</td>`}<td>${signal(p.rssi)}</td><td>${where(p)}</td><td class="c-l">${ago(p)}</td><td class="c-b">${batt(p.bat)}</td><td class="ac">${personMenu(p)}</td></tr>`).join('')}</tbody></table>`;
}
const redraw = () => { const t = $('[data-table]'); if (t) t.innerHTML = table(+t.dataset.table); };

/* devices heard, with the action each one needs */
function heardRows() {
  return HEARD.filter(h => DESK.heard === 'all' || (DESK.heard === 'ask') === (h[5] === 'Asking to join')).map(h => {
    const ask = h[5] === 'Asking to join', r = REQUESTS.find(r => r.name === h[0]);
    return `<tr><td><b>${h[0]}</b><small>${h[1]}</small></td><td>${signal(h[3])}</td><td class="c-b">${h[2]}</td><td>${h[4]}</td><td>${ask ? `<span class="ask">${dd({ label: `Group for ${h[0]}`, opts: gOpts(), sel: String(r.g), cls: 'sm' })}${btn('Deny', '', 'sm')}${btn('Approve', '', 'sm pri')}</span>` : `<span class="ask"><span class="mut">Not in a group</span>${btn('Check in', 'data-go="checkin"', 'sm')}</span>`}</td></tr>`;
  }).join('');
}
const byWest = () => [...PEOPLE].sort((a, b) => a.x - b.x);

Object.assign(ACT, {
  late: () => { S.sel = late()[0].id; go('map'); },
  sort: v => { DESK.sort = v; redraw(); },
  table: () => { const off = $('.desk').classList.toggle('notable'), b = $('[data-run=table]'); b.textContent = off ? 'Show table' : 'Hide table'; },
  feeds: (v, on) => { on ? DESK.feeds.add(+v) : DESK.feeds.delete(+v); drawFeeds(); },
  heard: v => { DESK.heard = v; $('.hr').innerHTML = heardRows(); },
});
function drawFeeds() {
  $$('.feeds>section').forEach(s => s.hidden = !DESK.feeds.has(+s.dataset.g)); $('.nofeed').hidden = DESK.feeds.size > 0;
  $$('.feeds .th ol').forEach(o => o.scrollTop = o.scrollHeight);
}
// keep the chosen row marked, and the group details out of the way of the person card
document.addEventListener('click', e => { if (e.target.closest('[data-person],[data-unpick]')) $$('[data-row]').forEach(r => r.classList.toggle('on', r.dataset.row === S.sel)); });
document.addEventListener('change', e => { if (e.target.name === 'device') $('.chosen').textContent = e.target.value; });

signin = () => `<div class="wsi"><form data-signin>${logo}<h1>Sign in to Cedar Ridge</h1><label>Admin password<input type="password" placeholder="Any text works here" autocomplete="off"></label><button class="btn pri">Sign in</button><button type="button" class="btn" data-run="pub">Just view the map</button><p>This server runs on your own network and doesn’t need the internet.</p></form><div class="tmap" aria-hidden="true"><svg viewBox="250 60 1150 900" preserveAspectRatio="xMidYMid slice"><g>${terrain()}</g></svg></div></div>`;

const n = PEOPLE.length - late().length;
start({
  home: 'map', map: { l: 40, t: 40, r: 70, b: 40 }, onGroups: redraw,
  shell: () => `<aside class="side">${brand}<nav aria-label="Main">${navLinks()}</nav>
      <div class="gwmini adm"><h4>Gateways</h4>${GATEWAYS.map(g => `<a href="#/gateways"><span class="ok">${g.name}</span><small>${g.heard}</small></a>`).join('')}</div></aside>
    <header class="strip"><div class="adm facts"><a href="#/groups"><b>${n}</b> of ${PEOPLE.length} heard</a><button type="button" class="bad" data-run="late"><b>${late().length}</b> not heard</button><a href="#/gateways"><b>${REQUESTS.length}</b> asking to join${st('V1')}</a></div><span class="pubo pubt">Public view</span>
      <div class="tools"><button type="button" class="btn wallbtn adm" data-run="wall">${icon('fit')}Wall view</button><time>Sat 10:54 AM</time>${bell()}${account()}</div></header>
    <main id="page"></main>`,
  after() { wallStart(); if (S.route === 'messages') drawFeeds(); },
  pages: {
    wall: () => wallPage(),

    map: () => `<div class="panes desk">
      <section class="pane dm">${head('Live map', `${mapFilters()}<span class="adm">${btn('Hide table', 'data-run="table"')}</span>`)}<div data-map></div></section>
      <aside class="pane insp"><div data-slot="person"></div>${S.pub ? GROUPS.filter(g => g.pub).map(g => `<h2>${dot(g.id)}${g.name}</h2>${peopleList(g.id)}`).join('') : `<h2>Needs attention</h2>${attention()}<h2>Asking to join${st('V1')}</h2>${requests()}`}</aside>
      <section class="pane dt adm"><div class="bh"><h2>People</h2>${sortBy()}</div><div class="tw" data-table="0">${table(0)}</div></section></div>`,

    groups: a => { const G = a && GROUPS[a - 1]; return `<div class="panes three">
      ${pane('pick', `${head('Groups', `<button type="button" class="ib" data-dlg="group" aria-label="Create group">${icon('plus')}</button>`)}<nav aria-label="Groups"><a href="#/groups"${a ? '' : ' aria-current="true"'}><b>Everyone</b><small>${PEOPLE.length} members in ${GROUPS.length} groups</small></a>${GROUPS.map(g => { const l = members(g.id).filter(isLate).length, b = members(g.id).filter(lowBat).length; return `<a href="#/groups/${g.id}" style="--c:var(--g${g.id})"${a === g.id ? ' aria-current="true"' : ''}><b>${dot(g.id)}${g.name}</b><small>${members(g.id).length} members${l ? `, <em>${l} not heard</em>` : b ? `, <em class="w">${b} low battery</em>` : ''}</small></a>`; }).join('')}</nav>`)}
      ${pane('mid', `${head(G ? G.name : 'Everyone', `${sortBy()}${btn('Invite', 'data-dlg="invite"', 'pri', 'qr')}${G ? groupMenu(a) : ''}`)}<div class="tw" data-table="${a || 0}">${table(a || 0)}</div>`)}
      ${pane('insp flush', `<div data-map='{"only":${a || 0},"l":30,"t":30,"r":100,"b":30}'></div><div data-slot="person"></div>${G ? `<div class="gd"><h2>Group details</h2>${field('Show on public map', toggle(G.pub, 'Show on public map'), '', 'Needs firmware')}${field('Admin', dd({ label: 'Admin', opts: ['This server', ...members(a).filter(p => !p.tracker).map(p => p.name)] }), '', 'Needs firmware')}<dl class="kv"><div><dt>Created</dt><dd>${G.made}</dd></div><div><dt>Last message</dt><dd>${MESSAGES[a][MESSAGES[a].length - 1].at}</dd></div></dl>${btn('Open messages', `data-go="messages/${a}"`)}</div>` : ''}`)}</div>`; },

    messages: () => `${head('Messages', `${dd({ label: 'Groups to show', opts: gOpts(), sel: [...DESK.feeds].map(String), multi: true, all: 'All groups', act: 'feeds' })}${btn('Announce', 'data-dlg="announce"', 'pri')}`)}<div class="feeds">${GROUPS.map(g => { const l = members(g.id).filter(isLate); return `<section data-g="${g.id}" style="--c:var(--g${g.id})"><header><h2><a href="#/groups/${g.id}">${g.name}</a></h2>${l.length ? `<button type="button" class="late" data-person="${l[0].id}">${l[0].name.split(' ')[0]} not heard</button>` : `<small>${members(g.id).length} members</small>`}</header>${thread(g.id)}</section>`; }).join('')}<p class="empty nofeed" hidden>No groups are shown. Choose one from the list at the top.</p></div>`,

    checkin: () => { const c = [...HEARD].sort((a, b) => b[3] - a[3]); return `<div class="panes three">
      ${pane('pick', `${head('Devices nearby')}<div class="devs" role="radiogroup" aria-label="Device">${c.map((h, i) => `<label><input type="radio" name="device" value="${h[0]}"${i ? '' : ' checked'}><span><b>${h[0]}</b><small>${h[1]}, ${h[4]}</small></span>${signal(h[3], false)}</label>`).join('')}</div><div class="pp">${btn('Scan a code instead', '', '', 'qr')}<p class="mut">Don’t see it? Turn the device on near the server.</p></div>`)}
      ${pane('mid', `${head('Check in a device')}<div class="cf"><p class="who"><small>Checking in</small><strong class="chosen">${c[0][0]}</strong></p>${field('Name', '<input aria-label="Name" placeholder="Who or what is carrying it?">')}${field('Carried by', dd({ label: 'Carried by', opts: [{ v: 'p', t: 'Person' }, { v: 'k', t: 'Kid', s: 'Tracker only' }, { v: 'd', t: 'Pet', s: 'Tracker only' }, { v: 'b', t: 'Backpack', s: 'Tracker only' }] }), '', 'V1')}${field('Group', dd({ label: 'Group', opts: gOpts(), sel: '3' }))}${btn('Check in', '', 'pri big')}</div>`)}
      ${pane('insp', `<h2>Checked in today</h2>${recent()}<h2>Join with a phone</h2><div class="join">${qr()}<p>Someone with the MeshTrail app can scan this to ask to join.</p></div>`)}</div>`; },

    gateways: () => { const w = byWest(); return `<div class="panes gwp">${GATEWAYS.map((g, i) => { const hears = i ? w.slice(9) : w.slice(0, 9); return pane('gwx', `<header>${icon('antenna')}<div><h1>${g.name}</h1><p>${g.model}</p></div><span class="ok">Connected</span>${menu(`Manage${icon('down')}`, [{ t: 'Rename' }, { t: 'Set-up page', s: 'Opens in the browser' }, { t: 'Restart gateway' }, '-', { t: 'Disconnect', bad: 1 }])}</header>
        <dl><div><dt>Last packet</dt><dd>${g.heard}</dd></div><div><dt>Running for</dt><dd>${g.up}</dd></div><div><dt>Connected by</dt><dd>${g.link}</dd></div><div><dt>Groups carried</dt><dd>${g.groups}</dd></div></dl>
        <h2>Hears ${hears.length} members best</h2><div class="hears">${hears.map(p => `<button type="button" data-person="${p.id}" title="${p.name}, ${sigWord(p.rssi).toLowerCase()} signal" aria-label="${p.name}">${av(p)}</button>`).join('')}</div>
        <div class="fw"><span>Firmware ${g.fw}</span>${g.note ? `<b>${icon('warn')}Too old for the group picker</b>${btn('Update firmware', '', 'sm')}` : '<b class="fine">Up to date</b>'}</div>`); }).join('')}
      <section class="pane wide">${`<div class="bh"><h2>Devices heard${st('Partly done')}</h2>${dd({ label: 'Devices to show', opts: [{ v: 'all', t: 'All devices' }, { v: 'ask', t: 'Asking to join' }, { v: 'none', t: 'Not in a group' }], sel: DESK.heard, act: 'heard' })}</div>`}<div class="tw"><table><thead><tr><th>Device</th><th>Signal</th><th class="c-b">Heard by</th><th>Last heard</th><th>Next step</th></tr></thead><tbody class="hr">${heardRows()}</tbody></table></div></section></div>`; },

    server: () => `<div class="panes srv">${pane('mid', `${head('Server')}${settings()}`)}
      ${pane('insp', `<h2>Health</h2><dl class="kv"><div><dt>Running for</dt><dd>3 days 4 h</dd></div><div><dt>Gateways</dt><dd>2 connected</dd></div><div><dt>Last backup</dt><dd>Today, 3:00 AM</dd></div><div><dt>Address</dt><dd>meshtrail.local</dd></div></dl><div class="disk"><p><span>Disk space</span><b>41 GB free of 64 GB</b></p><i><u style="width:36%"></u></i></div><h2>Recommended</h2><ul class="todo"><li>${icon('warn')}<div><b>Web access isn’t encrypted</b><small>Turn on HTTPS under Access</small></div></li><li>${icon('warn')}<div><b>Backups stay on this disk</b><small>Download a copy to keep it safe</small></div></li></ul>`)}</div>`,
  },
});
