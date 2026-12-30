// Shared behaviour: page links, dropdowns, tabs, dialogs. Nothing is saved or sent.
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const S = { unit: 'mi', track: 'live', off: new Set(), sel: null, pub: false, route: 'map', arg: null };
const ICONS = {
  map: 'M9 4 3 6.5v13L9 17l6 3 6-2.5v-13L15 7 9 4zM9 4v13M15 7v13', people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-3.6 2.9-6 6.5-6s6.500 2.400 6.500 6M16 4.300a3.500 3.500 0 0 1 0 6.400M18 14.500c2.200.8 3.500 2.800 3.500 5.500',
  chat: 'M4 5h16v11H10l-5 4v-4H4z', checkin: 'M10 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM3.500 20c0-3.600 2.900-6 6.500-6 1.200 0 2.300.3 3.300.8M18 14v6M15 17h6',
  antenna: 'M12 10v11M8.500 21h7M12 10a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3zM7.800 12.700a6 6 0 0 1 0-8.400M16.200 4.300a6 6 0 0 1 0 8.400M5 15.500a10 10 0 0 1 0-14M19 1.500a10 10 0 0 1 0 14',
  server: 'M4 4h16v7H4zM4 13h16v7H4zM7.500 7.500h.01M7.500 16.500h.01M12 7.500h5M12 16.500h5', home: 'M3.500 11 12 4l8.500 7M6 9.500V20h12V9.500M10 20v-5h4v5',
  down: 'm6 9 6 6 6-6', right: 'm9 6 6 6-6 6', bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.500 2h-15zM10 20.500h4', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', x: 'm6 6 12 12M18 6 6 18',
  fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', warn: 'M12 4 2.500 20h19zM12 10v4.500M12 17.300v.01', check: 'm5 12.500 4.500 4.500L19 7.500', more: 'M5 12h.01M12 12h.01M19 12h.01',
  user: 'M12 11.500a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.500 20.500c0-4 3.400-6.500 7.500-6.500s7.500 2.500 7.500 6.500', search: 'M10.500 17a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13zM15.500 15.500 20 20', pin: 'M12 21s7-6.200 7-11.500a7 7 0 0 0-14 0C5 14.800 12 21 12 21zM12 12a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z',
  send: 'M4 12 20 4l-5 16-3.500-6.500zM11.500 13.500 20 4', qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 18v2',
};
const icon = n => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[n]}"/></svg>`;
const initials = p => p.name.split(' ').map(w => w[0]).join('').slice(0, 2);

/* ---------- dropdowns ---------- */
let uid = 0;
const optHTML = (o, on, multi) => `<button type="button" role="option" class="opt" aria-selected="${on}" data-v="${o.v}">${o.g ? `<i class="dot" style="--c:var(--g${o.g})"></i>` : ''}<span>${o.t}${o.s ? `<small>${o.s}</small>` : ''}</span><span class="tick">${icon('check')}</span></button>`;
function dd({ label = '', opts, sel, multi = false, act = '', cls = '', lead = '', all = 'All', wide = false }) {
  const id = 'dd' + ++uid; opts = opts.map(o => typeof o === 'string' ? { v: o, t: o } : o);
  const cur = multi ? sel : [sel === undefined ? opts[0].v : sel];
  const on = opts.filter(o => cur.includes(o.v));
  const val = multi ? multiText(on.map(o => o.t), opts.length, all) : `${on[0].g ? `<i class="dot" style="--c:var(--g${on[0].g})"></i>` : ''}${on[0].t}`;
  return `<div class="dd ${cls}"><button type="button" class="dd-b" popovertarget="${id}" aria-haspopup="listbox" aria-expanded="false"${label ? ` aria-label="${label}"` : ''}>${lead}<span class="dd-v">${val}</span>${icon('down')}</button>
    <div class="pop${wide ? ' wide' : ''}" id="${id}" popover role="listbox"${multi ? ' aria-multiselectable="true"' : ''} data-act="${act}" data-all="${all}"${label ? ` aria-label="${label}"` : ''}>${opts.map(o => optHTML(o, cur.includes(o.v), multi)).join('')}</div></div>`;
}
const multiText = (on, n, all) => on.length === n ? all : on.length === 0 ? 'None' : on.length === 1 ? on[0] : `${on.length} groups`;
// Menu of actions. Items: {t, go, dlg, do, act, i}
function menu(btn, items, { cls = '', label = '', head = '' } = {}) {
  const id = 'mn' + ++uid;
  return `<div class="dd menu ${cls}"><button type="button" class="dd-b" popovertarget="${id}" aria-haspopup="menu" aria-expanded="false"${label ? ` aria-label="${label}"` : ''}>${btn}</button>
    <div class="pop" id="${id}" popover role="menu">${head}${items.map(o => o === '-' ? '<hr>' : `<button type="button" role="menuitem" class="opt${o.bad ? ' bad' : ''}" ${o.go ? `data-go="${o.go}"` : o.dlg ? `data-dlg="${o.dlg}"` : o.act ? `data-run="${o.act}"` : `data-do="${o.do || o.t}"`}>${o.i ? icon(o.i) : ''}<span>${o.t}${o.s ? `<small>${o.s}</small>` : ''}</span></button>`).join('')}</div></div>`;
}
const ACT = {
  unit: v => { S.unit = v; render(); },
  track: v => { S.track = v; MAPS.forEach(m => m.refresh()); },
  groups: (v, on) => { on ? S.off.delete(+v) : S.off.add(+v); MAPS.forEach(m => m.refresh()); D.onGroups && D.onGroups(); },
  goto: v => go(v),
  pub: () => { S.pub = true; S.sel = null; go('map'); render(); },
  signin: () => { S.pub = false; go(D.home); render(); },
};
document.addEventListener('beforetoggle', e => {
  const p = e.target; if (!p.classList || !p.classList.contains('pop')) return;
  const b = $(`[popovertarget="${p.id}"]`); if (b) b.setAttribute('aria-expanded', e.newState === 'open');
}, true);
document.addEventListener('toggle', e => {
  const p = e.target; if (!p.classList || !p.classList.contains('pop') || e.newState !== 'open') return;
  const b = $(`[popovertarget="${p.id}"]`).getBoundingClientRect(); p.style.minWidth = Math.max(b.width, 190) + 'px';
  const w = p.offsetWidth, h = p.offsetHeight;
  p.style.left = Math.max(8, Math.min(b.left + w > innerWidth - 8 ? b.right - w : b.left, innerWidth - w - 8)) + 'px';
  p.style.top = (b.bottom + 6 + h > innerHeight - 8 && b.top - h - 6 > 8 ? b.top - h - 6 : b.bottom + 6) + 'px';
  ($('.opt[aria-selected=true]', p) || $('.opt', p))?.focus({ preventScroll: true });
}, true);
document.addEventListener('keydown', e => {
  const up = e.key === 'ArrowUp' || e.key === 'ArrowLeft', dn = e.key === 'ArrowDown' || e.key === 'ArrowRight';
  if (!up && !dn) return;
  const box = e.target.closest?.('.pop,[role=tablist]'); if (!box || e.target.matches('input')) return;
  const f = $$('.opt,[role=tab]', box), i = f.indexOf(e.target); e.preventDefault();
  const n = f[(i + (dn ? 1 : -1) + f.length) % f.length]; n.focus(); if (n.matches('[role=tab]')) n.click();
});

/* ---------- tabs ---------- */
function tabs(name, list, cls = '') {
  return `<div class="tabs ${cls}"><div class="tablist" role="tablist" aria-label="${name}">${list.map(([t], i) => `<button type="button" role="tab" aria-selected="${!i}" tabindex="${i ? -1 : 0}">${t}</button>`).join('')}</div>${list.map(([, h], i) => `<div class="tabp" role="tabpanel"${i ? ' hidden' : ''}>${h}</div>`).join('')}</div>`;
}

/* ---------- dialogs ---------- */
function qr() {
  let r = 7, o = ''; const n = 25, eye = (x, y) => [[0, 0], [n - 7, 0], [0, n - 7]].some(([a, b]) => x >= a - 1 && x < a + 8 && y >= b - 1 && y < b + 8);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { r = r * 16807 % 2147483647; if (!eye(x, y) && r % 100 < 47) o += `M${x} ${y}h1v1h-1z`; }
  for (const [a, b] of [[0, 0], [n - 7, 0], [0, n - 7]]) o += `M${a} ${b}h7v7h-7zM${a + 1} ${b + 1}v5h5v-5zM${a + 2} ${b + 2}h3v3h-3z`;
  return `<svg class="qr" viewBox="-2 -2 ${n + 4} ${n + 4}" role="img" aria-label="Sample QR code"><rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#fff"/><path fill="#111827" fill-rule="evenodd" d="${o}"/></svg>`;
}
const gOpts = () => GROUPS.map(g => ({ v: String(g.id), t: g.name, g: g.id }));
const DLG = {
  invite: () => ['Invite to a group', `${field('Group', dd({ label: 'Group', opts: gOpts(), sel: String(S.arg || 2) }))}${tabs('Invite by', [['QR code', `<div class="qrw">${qr()}<p>Scan this with the MeshTrail app. The code works for 15 minutes.</p></div>`], ['Text', `<p>Send this text to the person you want to add.</p><output class="code">trail-invite 7KQ2 MX4D 91RB</output>`]])}`, 'Copy invite text'],
  group: () => ['Create a group', `${field('Group name', '<input value="" placeholder="For example, Night shift">')}${field('Show on the public map', toggle(true))}<p class="hint">This server already has four groups, which is the most it can run. End one to create another.</p>`, 'Create group'],
  note: () => ['Add a map note', `${field('What is there?', dd({ label: 'Kind of note', opts: ['Hazard', 'Searched area', 'Meeting point', 'Water', 'Other'] }))}${field('Note', '<input placeholder="For example, tree down">')}${field('Send to', dd({ label: 'Send to', opts: [{ v: 'all', t: 'All groups' }, ...gOpts()] }))}`, 'Add note'],
  tracker: () => ['Add a tracker', `${field('Name', '<input placeholder="For example, Blue backpack">')}${field('What does it follow?', dd({ label: 'Tracker type', opts: ['Kid', 'Pet', 'Backpack', 'Vehicle'] }))}${field('Group', dd({ label: 'Group', opts: gOpts(), sel: '4' }))}`, 'Add tracker'],
  announce: () => ['Send an announcement', `${field('Send to', dd({ label: 'Send to', opts: [{ v: 'all', t: 'All groups' }, ...gOpts()] }))}${field('Message', '<textarea rows="3" maxlength="200" placeholder="Everyone sees this as an announcement"></textarea>')}`, 'Send announcement'],
};
function openDlg(k) {
  const [t, b, ok] = DLG[k](); let d = $('#dlg'); if (!d) { d = document.createElement('dialog'); d.id = 'dlg'; document.body.append(d); }
  d.innerHTML = `<header><h2>${t}</h2><button type="button" class="ib" data-close aria-label="Close">${icon('x')}</button></header><div class="dlg-b">${b}</div><footer><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn pri" data-close data-do="${ok}">${ok}</button></footer>`;
  d.showModal();
}
let tt; function toast(s) {
  let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); t.popover = 'manual'; document.body.append(t); }
  t.innerHTML = `<b>${s}</b><span>Concept only, nothing was changed.</span>`; t.hidePopover(); t.showPopover(); clearTimeout(tt); tt = setTimeout(() => t.hidePopover(), 2600);
}

/* ---------- clicks ---------- */
document.addEventListener('click', e => {
  const q = s => e.target.closest(s); let b;
  if (b = q('.pop[role=listbox] .opt')) {
    const p = b.closest('.pop'), multi = p.hasAttribute('aria-multiselectable'), v = $(`[popovertarget="${p.id}"] .dd-v`);
    if (multi) { const on = b.getAttribute('aria-selected') !== 'true'; b.setAttribute('aria-selected', on); const a = $$('.opt', p), s = a.filter(x => x.getAttribute('aria-selected') === 'true'); v.textContent = multiText(s.map(x => x.children[x.children.length - 2].firstChild.textContent), a.length, p.dataset.all); ACT[p.dataset.act]?.(b.dataset.v, on); }
    else { $$('.opt', p).forEach(x => x.setAttribute('aria-selected', x === b)); v.innerHTML = ($('.dot', b)?.outerHTML || '') + b.querySelector('span').firstChild.textContent; p.hidePopover(); $(`[popovertarget="${p.id}"]`).focus(); ACT[p.dataset.act]?.(b.dataset.v); }
    return;
  }
  if (b = q('[role=tab]')) {
    const box = b.closest('.tabs'), all = $$('[role=tab]', b.parentNode), i = all.indexOf(b);
    all.forEach((x, j) => { x.setAttribute('aria-selected', i === j); x.tabIndex = i === j ? 0 : -1; });
    [...box.children].filter(x => x.matches('.tabp')).forEach((x, j) => x.hidden = i !== j); return;
  }
  const pop = q('.pop[role=menu]');
  if (b = q('[data-close]')) $('#dlg').close();
  if (b = q('[data-person]')) { pop?.hidePopover(); pick(b.dataset.person); }
  else if (b = q('[data-unpick]')) { S.sel = null; MAPS.forEach(m => m.refresh()); slots(); }
  else if (b = q('[data-go]')) { pop?.hidePopover(); go(b.dataset.go); }
  else if (b = q('[data-dlg]')) { pop?.hidePopover(); openDlg(b.dataset.dlg); }
  else if (b = q('[data-run]')) { pop?.hidePopover(); ACT[b.dataset.run](); }
  else if (b = q('[data-do]')) { pop?.hidePopover(); toast(b.dataset.do); }
});
document.addEventListener('submit', e => { e.preventDefault(); if (e.target.dataset.signin !== undefined) ACT.signin(); });
document.addEventListener('input', e => { if (!e.target.matches('[data-find]')) return; const v = e.target.value.toLowerCase(); $$('[data-name]').forEach(r => r.hidden = !r.dataset.name.toLowerCase().includes(v)); });

/* ---------- pages ---------- */
const go = r => { if (location.hash === '#/' + r) render(); else location.hash = '#/' + r; };
function slots() { $$('[data-slot=person]').forEach(s => { const p = PEOPLE.find(p => p.id === S.sel); s.innerHTML = p ? personCard(p) : (D.noPerson || ''); s.classList.toggle('has', !!p); }); }
function pick(id) {
  S.sel = id; const p = PEOPLE.find(p => p.id === id);
  if (!$('[data-slot=person]') || (D.pickOnMap && S.route !== 'map')) { go('map'); return; }
  slots(); MAPS.forEach(m => { m.refresh(); if (!p.hidden) m.focus(p); });
}
let shellFor = null;
function render() {
  let [r, a] = location.hash.replace(/^#\//, '').split('/');
  if (r === 'home' && !D.pages.home) r = 'map';
  if (!D.pages[r] && r !== 'signin') r = D.home;
  if (S.pub && !['map', 'signin'].includes(r)) r = 'map';
  S.route = r; S.arg = a ? Math.min(4, Math.max(1, +a || 1)) : null;
  document.body.classList.toggle('public', S.pub);
  document.body.dataset.route = r;
  const app = $('#app'), kind = r === 'signin' ? 'signin' : 'main';
  if (kind !== shellFor) { MAPS.forEach(m => m.kill()); app.innerHTML = kind === 'signin' ? signin() : D.shell(); shellFor = kind; if (kind === 'main') mountMaps(app); }
  if (kind === 'main') {
    const pg = $('#page'); MAPS.forEach(m => { if (pg.contains(m.el)) m.kill(); });
    pg.innerHTML = D.pages[r](S.arg); pg.scrollTop = 0; mountMaps(pg);
    $$('[data-nav]').forEach(n => { const on = n.dataset.nav === r && (!n.dataset.arg || +n.dataset.arg === (S.arg || 1)); on ? n.setAttribute('aria-current', 'page') : n.removeAttribute('aria-current'); });
    slots(); D.after?.(); MAPS.forEach(m => { m.refresh(); const p = PEOPLE.find(p => p.id === S.sel); if (p && !p.hidden && r === 'map') m.focus(p); });
  }
  $$('.cb a[data-d]').forEach(x => x.href = `${x.dataset.d}.html${location.hash}`);
}
function mountMaps(r) { $$('[data-map]', r).forEach(e => { if (!e.classList.contains('tmap')) new TMap(e, { ...D.map, ...(e.dataset.map ? JSON.parse(e.dataset.map) : {}) }); }); }

const DESIGNS = [['topo', 'Topo'], ['watch', 'Watch'], ['basecamp', 'Basecamp'], ['channels', 'Channels']];
let D;
function start(design) {
  D = design; const me = document.body.dataset.design;
  if (location.search.includes('thumb')) document.body.classList.add('thumb');
  document.body.insertAdjacentHTML('afterbegin', `<nav class="cb" aria-label="Concept designs"><a href="index.html">All designs</a><span>${DESIGNS.map(([k, n]) => `<a data-d="${k}" href="${k}.html"${k === me ? ' aria-current="true"' : ''}>${n}</a>`).join('')}</span><label><input type="checkbox" id="stt"> Mark unfinished features</label></nav><div id="app"></div>`);
  const c = $('#stt'); try { c.checked = sessionStorage.stt === '1'; } catch { } const f = () => { document.body.classList.toggle('status', c.checked); try { sessionStorage.stt = c.checked ? '1' : '0'; } catch { } }; c.onchange = f; f();
  addEventListener('hashchange', render); render();
}
