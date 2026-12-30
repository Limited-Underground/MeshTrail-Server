// Wall view for Watch: nobody touches it, so it moves through the map by itself.
// Loaded before watch.js, which adds wallPage() as a page and calls wallStart() after each page change.
const WALL = { groups: 'pub', every: '12', at: 0, timer: 0, idle: 0, scenes: [] };
const wallSees = g => WALL.groups === 'all' || GROUPS[g - 1].pub;
const minutes = t => { const [h, m] = t.split(/[: ]/); return (h % 12 + (t.includes('PM') ? 12 : 0)) * 60 + +m; };
const farthest = l => { const s = l.filter(p => !p.hidden).sort((a, b) => metres(b) - metres(a))[0]; return s ? `Farthest ${where(s)}` : ''; };

function wallPage() {
  const all = PEOPLE.filter(p => wallSees(p.g)), gone = all.filter(p => p.ago > 15), low = all.filter(p => p.bat < 20 && p.ago <= 15);
  WALL.scenes = [{ t: 'Everyone', s: `${all.length} members`, only: 0 }, ...gone.map(p => ({ t: p.name.split(' ')[0], s: 'Last seen here', only: 0, who: p, bad: 1 })),
    ...GROUPS.filter(g => wallSees(g.id)).map(g => ({ t: g.name, s: farthest(members(g.id)), only: g.id }))];
  const msgs = GROUPS.filter(g => wallSees(g.id)).flatMap(g => MESSAGES[g.id].map(m => ({ ...m, g: g.id }))), note = msgs.filter(m => m.ann).sort((a, b) => minutes(b.at) - minutes(a.at))[0];
  const latest = msgs.filter(m => !m.ann).sort((a, b) => minutes(b.at) - minutes(a.at)).slice(0, 3);
  return `<div class="wall awake">
    <header class="w-top"><div class="w-name">${logo}Cedar Ridge</div><p class="w-sum">${gone.length ? `<b class="bad">${gone.length} not heard</b>` : '<b class="good">Everyone is in touch</b>'}<span>${all.length - gone.length} of ${all.length} heard</span></p><time>Sat 10:54 AM</time></header>
    <section class="w-map"><div data-map='{"zoom":false,"l":90,"t":70,"r":130,"b":70}'></div></section>
    <aside class="w-side">
      ${gone.map(p => `<section class="w-alert"><h2>${p.name}</h2><p class="big">Not heard for ${p.ago} minutes</p><p>Last seen ${where(p)} of the server. Battery was ${p.bat}%.</p></section>`).join('')}
      ${low.map(p => `<section class="w-alert low"><h2>${p.name}</h2><p>${p.tracker ? 'Tracker b' : 'B'}attery at ${p.bat}%, ${where(p)} of the server</p></section>`).join('')}
      <section class="w-msgs"><h2>Latest messages</h2><ul>${latest.map(m => { const p = PEOPLE.find(p => p.id === m.who); return `<li style="--c:var(--g${m.g})"><header><b>${p ? p.name.split(' ')[0] : 'Server'}</b><span>${GROUPS[m.g - 1].name}</span><time>${m.at}</time></header><p>${m.text}</p></li>`; }).join('')}</ul></section>
      ${note ? `<section class="w-ann"><h2>Announcement</h2><p>${note.text}</p></section>` : ''}
    </aside>
    <nav class="w-scenes" aria-label="Map views">${WALL.scenes.map((s, i) => `<button type="button" data-scene="${i}" class="${s.bad ? 'bad' : ''}" style="--c:${s.only ? `var(--g${s.only})` : s.bad ? 'var(--bad)' : 'var(--acc)'}"><b>${s.t}</b><span>${s.s}</span><i></i></button>`).join('')}</nav>
    <div class="w-ctl">${dd({ label: 'Groups on this screen', opts: [{ v: 'all', t: 'All groups' }, { v: 'pub', t: 'Public groups only', s: 'For screens visitors can see' }], sel: WALL.groups, act: 'wallGroups' })}${dd({ label: 'Change view every', opts: [{ v: '12', t: 'Change every 12 seconds' }, { v: '30', t: 'Change every 30 seconds' }, { v: '60', t: 'Change every minute' }, { v: '0', t: 'Stay on one view' }], sel: WALL.every, act: 'wallEvery' })}${btn('Close wall view', 'data-run="wallExit"', 'pri')}</div></div>`;
}
function wallShow(i) {
  const m = [...MAPS].find(m => m.el.closest('.wall')), s = WALL.scenes[i]; if (!m || !s) return;
  WALL.at = i; m.o.only = s.only; m.el.classList.toggle('solo', !!s.only); m.refresh();
  if (s.who && !s.who.hidden) { m.focus(s.who); $(`.wall .mk[data-person="${s.who.id}"]`)?.classList.add('on'); } else { m.fit(); m.place(); }
  $$('[data-scene]').forEach((b, j) => j === i ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current'));
}
function wallTimer() {
  clearInterval(WALL.timer); const w = $('.wall'); if (!w) return;
  w.style.setProperty('--every', WALL.every + 's'); w.classList.toggle('still', WALL.every === '0');
  if (WALL.every !== '0') WALL.timer = setInterval(() => wallShow((WALL.at + 1) % WALL.scenes.length), WALL.every * 1000);
}
function wallWake() {
  const w = $('.wall'); if (!w) return; w.classList.add('awake'); clearTimeout(WALL.idle);
  WALL.idle = setTimeout(() => $('.wall :popover-open') || $('.w-ctl :focus-visible') ? wallWake() : w.classList.remove('awake'), 3500);
}
function wallStart() {
  clearInterval(WALL.timer); if (S.route !== 'wall') return;
  S.sel = null; const m = [...MAPS].find(m => m.el.closest('.wall'));
  m.shown = () => PEOPLE.filter(p => !p.hidden && wallSees(p.g) && (!m.o.only || p.g === m.o.only)); // ignores filters set on other pages
  wallShow(0); wallTimer(); wallWake(); wallTrim();
}
// show only the messages that fit whole
function wallTrim() {
  const box = $('.w-msgs'); if (!box) return;
  const li = $$('li', box); li.forEach(l => l.hidden = false);
  if (innerWidth <= 1000) return;
  const end = box.getBoundingClientRect().bottom, over = li.map(l => l.getBoundingClientRect().bottom > end);
  li.forEach((l, i) => l.hidden = over[i]);
}
addEventListener('resize', wallTrim);
Object.assign(ACT, {
  wall: () => { document.documentElement.requestFullscreen?.().catch(() => {}); go('wall'); },
  wallExit: () => { if (document.fullscreenElement) document.exitFullscreen(); go('map'); },
  wallGroups: v => { WALL.groups = v; render(); },
  wallEvery: v => { WALL.every = v; wallShow(WALL.at); wallTimer(); },
});
for (const e of ['pointermove', 'pointerdown', 'keydown']) document.addEventListener(e, wallWake);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && S.route === 'wall' && !$(':popover-open')) ACT.wallExit(); });
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && S.route === 'wall') go('map'); });
// markers and notes are for looking at here, not opening
document.addEventListener('click', e => {
  const b = e.target.closest('[data-scene]'); if (b) { wallShow(+b.dataset.scene); wallTimer(); }
  if (e.target.closest('.w-map button')) e.stopPropagation();
}, true);
