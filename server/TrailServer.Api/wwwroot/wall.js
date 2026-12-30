'use strict';
// A family's "home and out" on the open page and the server's own screen: big, plain, and only after an admin said
// yes to it. The server otherwise answers that there is nothing to show, and this page stays the map.
// map.js calls showHome with every refresh, never inside the admin screen.
const wallNode = (tag, cls, ...inside) => {
  const node = document.createElement(tag);
  node.className = cls;
  node.append(...inside.filter(x => x || x === 0));
  return node;
};
const wallTime = (utc, now) => {
  const at = new Date(utc), today = new Date(now).toDateString() === at.toDateString();
  return at.toLocaleString([], {...(today ? {} : {weekday: 'short'}), hour: 'numeric', minute: '2-digit'});
};
const wallNames = names => names.length < 3 ? names.join(' and ') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);
const wallWords = name => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => [...w][0]).join('').toUpperCase();

function wallOut(p, now) {
  const over = p.backByUtc && Date.parse(p.backByUtc) <= now, late = p.stage === 'late' && over;
  const when = p.home ? 'Home' : late ? 'Was due at ' + wallTime(p.backByUtc, now) : p.backByUtc ? 'Back by ' + wallTime(p.backByUtc, now) : p.byRadio ? 'Left at ' + wallTime(p.sinceUtc, now) : 'Out since ' + wallTime(p.sinceUtc, now);
  return wallNode('li', p.assistance ? 'call' : late ? 'late' : '', wallNode('i', 'av', wallWords(p.name)),
    wallNode('div', '', wallNode('b', '', p.name), p.assistance ? wallNode('strong', '', 'Needs assistance') : null, p.where ? wallNode('span', '', p.where) : null), wallNode('time', '', when));
}
function wallParts(data, now) {
  const home = data.people.filter(p => p.home), due = p => Date.parse(p.backByUtc ?? '') || Infinity;
  const out = data.people.filter(p => !p.home).sort((a, b) => b.assistance - a.assistance || (b.stage === 'late') - (a.stage === 'late') || due(a) - due(b) || a.name.localeCompare(b.name));
  const calls = home.filter(p => p.assistance), at = data.eveningAt && new Date(2000, 0, 1, ...data.eveningAt.split(':').map(Number)).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  const title = !data.people.length ? 'Nobody is on the list yet' : !out.length ? 'Everyone is home' : !home.length ? 'Everyone is out' : home.length + ' home, ' + out.length + ' out';
  return [wallNode('h2', 'count', title),
    data.eveningUtc && data.people.length ? out.length ? wallNode('p', 'even ask', 'Not in at ' + at + ': ' + wallNames(out.length > 5 ? [...out.slice(0, 4).map(p => p.name), out.length - 4 + ' more'] : out.map(p => p.name))) : wallNode('p', 'even fine', 'Everyone is in for the night') : null,
    out.length || calls.length ? wallNode('ul', 'outs', ...calls.map(p => wallOut(p, now)), ...out.map(p => wallOut(p, now))) : null,
    home.length && out.length ? wallNode('div', 'ins', wallNode('h3', '', 'Home'), wallNode('p', '', wallNames(home.map(p => p.name)))) : home.length ? wallNode('p', 'ins', wallNames(home.map(p => p.name))) : null,
    data.fridge ? wallNode('div', 'fridge', wallNode('h3', '', 'On the fridge'), wallNode('p', '', data.fridge.text), new Date(data.fridge.atUtc).toDateString() === new Date(now).toDateString() ? null : wallNode('small', '', 'from ' + wallTime(data.fridge.atUtc, now).split(' ')[0].replace(',', ''))) : null].filter(Boolean);
}
// Everything on one screen, as nobody scrolls on a wall: first in two smaller columns, then the last ones as a number.
// Who calls or is late is first in the list, so they stay.
function wallFit(box) {
  const list = box.querySelector('.outs'), full = () => box.scrollHeight > box.clientHeight + 1;
  if (!list || innerWidth <= 760 || !full()) return;
  list.classList.add('many');
  const rows = [...list.children], more = wallNode('li', 'more');
  for (let left = rows.length; full() && left > 1;) {
    rows[--left].remove();
    more.textContent = 'and ' + (rows.length - left) + ' more';
    list.append(more);
  }
}
async function showHome() {
  const box = document.getElementById('home');
  if (!box) return;
  let data;
  try {
    const response = await fetch('/api/live/v1/home', {cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000)});
    data = response.ok ? await response.json() : response.status === 404 ? {shown: false} : null;
  } catch { data = null; }
  if (!data) return; // the bar on top says that the server does not answer
  const shown = data.shown === true;
  document.body.classList.toggle('family', shown);
  box.hidden = !shown;
  const parts = shown ? wallParts(data, Date.parse(data.serverTimeUtc)) : [], key = (innerWidth > 760 ? box.clientWidth + 'x' + box.clientHeight : '') + parts.map(n => n.outerHTML).join(''); // a bar on top leaves less room
  if (box.getAttribute('data-now') === key) return;
  box.setAttribute('data-now', key);
  box.replaceChildren(...parts);
  wallFit(box);
}
