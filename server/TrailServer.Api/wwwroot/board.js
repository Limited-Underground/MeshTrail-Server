'use strict';
// "Who is out", a page of the admin screen: who went where, when they are due back, and what to do when somebody
// is late. The server watches the times; this only shows what it says. It works without any radio.
// Loaded before admin.js and uses its helpers; nothing here runs before that has started.

let tripOpen = null;           // the line whose card is open
let tripBySelf = false;        // the page opened it, because they are late
let onBoardMap = '';           // whose place its map was last told to show
let outWho = new Map();        // member -> name, chosen in the dialog
let outKey = '';               // one for each sign-out, so one sent again counts once
let turns = Promise.resolve();  // changes go one after the other: pressing two buttons does both
let waiting = 0, failed = false;

const TRIP_WHY = {
  not_found: 'That line has changed. Look at the list again.', already_out: 'One of them is out already. Look at the list.',
  invalid_time: 'That time has passed, or is more than 30 days away. Choose another.', full: 'There are too many lines on the board. Mark who is back first.',
  sent_before: 'It is on the board already, as you first sent it. Close this, look at the list, and sign out only who is missing.',
  invalid_request: 'The server could not use that. Check what you filled in.',
};
const CONFIRMED = { out: 'when they left', text: 'by message', screen: 'marked here', area: 'radio is home' };
const trips = () => state?.board.trips ?? [];
const tripName = t => [...t.members.map(m => m.name), t.others].filter(Boolean).join(', ');
const tripOf = member => trips().find(t => !t.backUtc && t.members.some(m => m.member === member));
// Another "Out" from somebody who is late is a new alarm, also where the first was muted.
const tripKey = t => ['trip', t.id, t.alarmUtc, t.log.findLast(e => e.what === 'said-out')?.atUtc].join(' ');
// Whoever needs assistance, then who is late, then who is due next. No time to be back: last.
const tripRank = t => Math.min(...t.members.map(m => callAt(m.member)), 999) < 999 ? 0 : { late: 1, due: 2, out: 3 }[t.stage];
const isOut = () => trips().filter(t => !t.backUtc).sort((a, b) => tripRank(a) - tripRank(b) || (Date.parse(a.nextUtc ?? '') || Infinity) - (Date.parse(b.nextUtc ?? '') || Infinity) || a.id - b.id);
const lateTrips = () => isOut().filter(t => t.alarmUtc);
// "Dana is late", "Ana, Lena are late". Of a name somebody typed nobody knows how many people it is.
const says = (t, one, many) => tripName(t) + (t.members.length > 1 ? ' ' + many : t.others ? ': ' + one.replace(/^is /, '') : ' ' + one);

function until(utc) {
  const minutes = Math.max(0, Math.round((Date.parse(utc) - serverNow()) / 60000)), hours = Math.floor(minutes / 60);
  return minutes < 1 ? 'now' : 'in ' + (hours >= 48 ? Math.round(hours / 24) + ' days' : hours ? hours + ' h' + (minutes % 60 ? ' ' + minutes % 60 + ' min' : '') : minutes + ' min');
}
const dueText = t => (t.why === 'checkin' ? 'Check-in was due at ' : 'Due back at ') + clockAndDay(t.nextUtc) + ', ' + ago(t.nextUtc);
const placeOfTrip = t => t.members.map(m => m.member).filter(m => positionOf(m)).sort((a, b) => Date.parse(positionOf(b).heardUtc) - Date.parse(positionOf(a).heardUtc))[0];

// ---- doing something ----

// Gives true when the server did it.
const tripAct = (path, body, done = '') => inTurn(mine => tripSend(path, body, done, mine));
function inTurn(run) {
  const mine = signedIn;
  if (!waiting++) failed = false;
  const turn = turns.then(() => mine === signedIn ? run(mine) : undefined).finally(() => { waiting--; });
  turns = turn.catch(() => {});
  return turn;
}
// Of several in a row, one that went right does not hide one that went wrong.
function tell(problem, done) {
  if (problem) failed = true;
  if (problem || !failed) notice(problem || done, Boolean(problem));
}
async function tripSend(path, body, done, mine) {
  let code;
  try { code = (await call('trips/' + path, { method: 'POST', body })).code; }
  catch (error) {
    if (mine === signedIn && error.status === 401) { showSignIn(); return false; }
    code = error.code ?? 'no_server';
  }
  if (mine !== signedIn) return false;
  tell(code ? TRIP_WHY[code] ?? 'The server did not answer, so this may not be on the board. Look at the list before you try again.' : '', done);
  await refresh();
  return !code;
}
const isBack = t => void tripAct('back', { id: t.id }, says(t, 'is back', 'are back') + '. Press "Not back" in the list if that was wrong.');

// The map shows the one whose card is open, also when that changes by itself: somebody is late, or is back.
function mapFollows(again) {
  const t = cardOpen(), at = t && placeOfTrip(t), now = t ? (tripShown() ? '' : 'team ') + (t.id ?? teamOpen) + (at ? ' placed' : '') : '';
  if (now === onBoardMap && !again) return;
  onBoardMap = now;
  byId('board-map').contentWindow?.postMessage({ type: 'show', id: at?.slice(0, 8) ?? null }, location.origin);
}

function openTrip(id) {
  teamOpen = null;
  tripOpen = id;
  tripBySelf = false;
  showTab('board');
  render();
  mapFollows(true);
  if (innerWidth <= 1180) byId('board-trip').scrollIntoView({ block: 'nearest' });
}

const moreTime = (key, t) => menuButton({ key: key + t.id, label: 'More time for ' + tripName(t), items: () => {
  const now = trips().find(x => x.id === t.id) ?? t, from = Math.max(serverNow(), Date.parse(now.backByUtc ?? '') || 0);
  const add = (text, minutes) => ({ text, small: 'Back by ' + clockAndDay(from + minutes * 60000), run: () => void tripAct('time', { id: t.id, backByUtc: new Date(from + minutes * 60000).toISOString() }) });
  return [add('30 minutes', 30), add('1 hour', 60), add('2 hours', 120), add('4 hours', 240), now.backByUtc ? null : undefined, now.backByUtc ? { text: 'No set time', small: 'Nobody is told when they are late', run: () => void tripAct('time', { id: t.id, backByUtc: null }) } : undefined].filter(x => x !== undefined);
} }, t.backByUtc ? 'More time' : 'Set a time', icon('down'));

function messageTrip(t) {
  const one = t.members.find(m => offersPrivate(m.member));
  if (one) return () => messagePerson(one.member);
  const group = everyone().find(p => t.members.some(m => m.member === p.member) && p.places.length)?.places[0].group;
  return group ? () => openFeed(group.group) : null;
}

// ---- the page ----

function tripAvatar(t) {
  const first = t.members[0], known = first && everyone().find(p => p.member === first.member);
  return avatar(first?.name ?? t.others, known?.marks ?? [], false);
}
const tripButton = (key, t, text, run, cls = '') => el('button', { type: 'button', className: 'btn ' + cls, data: { key: key + t.id }, on: run }, text);

const isOutAgain = t => t.hint?.startsWith('out ') ?? false;

function tripRow(t) {
  const calling = t.members.some(m => isCalling(m.member)), checkin = t.everyMinutes > 0 ? new Date(Date.parse(t.confirmedUtc) + t.everyMinutes * 60000) : null;
  const asked = checkin && !(t.stage === 'out' && t.backByUtc && checkin >= Date.parse(t.backByUtc));   // not one after they are due back
  const over = t.backByUtc && Date.parse(t.backByUtc) <= serverNow(), when = over ? (t.stage === 'late' && t.why === 'return' ? span(serverNow() - Date.parse(t.backByUtc)) + ' late' : 'due ' + ago(t.backByUtc)) : t.backByUtc ? until(t.backByUtc) : null;
  return el('tr', { className: (calling ? 'call ' : t.stage === 'out' ? '' : 'is-' + t.stage + ' ') + (t.id === tripShown()?.id ? 'sel' : ''), data: { trip: tripName(t) } },
    el('td', {}, el('button', { type: 'button', className: 'pn', data: { key: 'trip-' + t.id }, on: () => openTrip(t.id) }, tripAvatar(t),
      el('span', { className: 'name' }, tripName(t), calling ? el('small', { className: 'needs' }, 'Needs assistance') : null, t.where ? el('small', {}, t.where) : null, t.hint ? el('small', { className: isOutAgain(t) ? 'chk' : 'ok' }, isOutAgain(t) ? 'Out again?' : 'Looks back') : null))),
    el('td', { className: 'when' }, el('b', {}, t.backByUtc ? clockAndDay(t.backByUtc) : 'No set time'), when ? el('small', {}, when) : null,
      asked ? el('small', { className: t.why === 'checkin' && t.stage !== 'out' ? 'chk' : '' }, 'Check-in ' + (t.why === 'checkin' && t.stage !== 'out' ? 'missed at ' : 'by ') + clock(checkin)) : null),
    el('td', { className: 'c-h' }, ago(t.confirmedUtc), el('small', {}, CONFIRMED[t.confirmed] ?? '')),
    el('td', { className: 'ac' }, tripButton('row-back-', t, 'Mark back', () => isBack(t), 'sm')));
}

const tripShown = () => trips().find(t => t.id === tripOpen) ?? null;
// Without a card open, the first who is late gets it. It then stays theirs while somebody looks at it: another
// name under the same button could mark the wrong one back.
function openWhoIsLate() {
  const looking = !byId('board').hidden;
  if (tripBySelf && !looking) { tripOpen = null; tripBySelf = false; }
  const late = looking && !cardOpen() && isOut().find(t => t.stage === 'late');
  if (late) { tripOpen = late.id; tripBySelf = true; }
}

const LOG = {
  out: e => 'Out' + (e.detail === 'text' ? ', by message' : '') + (e.forUtc ? ', back by ' + clockAndDay(e.forUtc) : ''),
  due: e => e.detail === 'checkin' ? 'Check-in due' : 'Due back', late: e => e.detail === 'checkin' ? 'Missed the check-in' : 'Late', taken: () => 'Somebody took it on',
  heard: e => e.detail === 'screen' ? 'Heard from, marked here' : 'Message from ' + e.detail, said: e => e.detail + ' said they are back', 'said-out': e => e.detail + ' said they are out',
  more: e => e.forUtc ? 'New time: back by ' + clockAndDay(e.forUtc) : 'No set time to be back', in: e => e.detail + ' is back', back: e => 'Back' + ({ text: ', by message', area: ', their radio is home' }[e.detail] ?? ''), undone: () => 'Not back after all',
};

function tripCard() {
  const t = tripShown();
  if (!t) return [];
  const line = (name, ...value) => el('div', {}, el('dt', {}, name), el('dd', {}, ...value)), at = placeOfTrip(t), message = messageTrip(t), hint = t.hint?.split(' ');
  const close = el('button', { type: 'button', className: 'ib', data: { key: 'close-trip' }, on: () => { tripOpen = null; render(); } }, icon('x'));
  close.setAttribute('aria-label', 'Close');
  return [el('div', { className: 'trip' },
    el('header', {}, tripAvatar(t), el('div', {}, el('h3', {}, tripName(t)), el('p', {}, t.where || 'No place given')), tripBySelf && t.stage === 'late' ? null : close),
    t.stage === 'late' || t.stage === 'due' ? el('p', { className: 'alert' + (t.stage === 'due' ? ' warn' : '') }, icon('warn'), dueText(t)) : null,
    isOutAgain(t) ? el('div', { className: 'looks ask' }, el('b', {}, 'Out again?'),
      el('p', {}, (t.members.find(m => m.member === hint[1])?.name ?? 'One of them') + ' sent "Out", and was due back already. Give a new time, or nobody is told when they are late this time.'),
      el('div', { className: 'row' }, moreTime('hint-time-', t))) : hint ? el('div', { className: 'looks' }, el('b', {}, hint[0] === 'text' ? 'Is everyone back?' : 'Looks back. Confirm?'),
      el('p', {}, hint[0] === 'near' ? 'The radio was away and is near the server again. It may be in a car without them.' : (t.members.find(m => m.member === hint[1])?.name ?? 'One of them') + ' sent "Back"' + (hint[0] === 'old' ? ', but it may be from an earlier time out.' : '.')),
      el('div', { className: 'row' }, tripButton('hint-yes-', t, 'Mark back', () => isBack(t), 'pri sm'), tripButton('hint-no-', t, 'Not yet', () => void tripAct('not-back', { id: t.id }), 'sm'))) : null,
    el('dl', { className: 'more' }, line('Out since', clockAndDay(t.outUtc)),
      t.backUtc ? line('Back', clockAndDay(t.backUtc)) : line('Back by', t.backByUtc ? clockAndDay(t.backByUtc) : 'No set time'), t.everyMinutes ? line('Checks in', 'every ' + (t.everyMinutes % 60 ? t.everyMinutes + ' min' : plural(t.everyMinutes / 60, 'hour', 'hours'))) : null,
      line('Last confirmed', ago(t.confirmedUtc) + ', ' + (CONFIRMED[t.confirmed] ?? '')), at ? line('Last place', ...whereCell(at, 'trip')) : line('Last place', el('span', { className: 'mut' }, t.members.length ? 'Not sharing' : 'No radio'))),
    t.backUtc ? tripButton('undo-', t, 'Not back', () => void tripAct('undo', { id: t.id }))
      : el('div', { className: 'row' }, tripButton('back-', t, 'Mark back', () => isBack(t), 'pri'), moreTime('time-', t), ...(isFamily() && t.members.length + Number(Boolean(t.others)) > 1 ? t.members.filter(m => residents().some(p => p.id === m.member)).map(m => tripButton('one-' + m.member + '-', t, m.name + ' is home', () => void homeAct('in', { id: m.member }))) : []), tripButton('heard-', t, 'Heard from them', () => void tripAct('heard', { id: t.id })), message ? tripButton('msg-', t, 'Message', message) : null),
    t.stage === 'late' || t.stage === 'due' ? el('div', { className: 'todo' }, el('h2', {}, 'What to do now'), state.board.steps.length ? el('ol', { className: 'steps' }, ...state.board.steps.map(s => el('li', {}, s)))
      : el('p', { className: 'mut' }, 'No steps are written yet. Add them under Server, Who is out.')) : null,
    el('h2', {}, 'What happened'), el('ul', { className: 'rc' }, ...t.log.toReversed().map(e => el('li', {}, el('span', {}, LOG[e.what]?.(e) ?? e.what), el('time', { dateTime: e.atUtc }, clockAndDay(e.atUtc))))))];
}

function renderBoard() {
  openWhoIsLate();
  const atHome = isFamily(), rescue = isRescue(), first = atHome || rescue, out = atHome ? alsoOut() : isOut(), back = trips().filter(t => t.backUtc).sort((a, b) => Date.parse(b.backUtc) - Date.parse(a.backUtc));
  const head = names => el('thead', {}, el('tr', {}, ...names.map(([text, cls = '']) => el('th', { scope: 'col', className: cls }, text))));
  byId('board-title').textContent = atHome ? homeTitle() : rescue ? searchTitle() : 'Who is out';
  byId('board-title').className = atHome ? 'count' : '';
  byId('board-print').hidden = first;
  byId('board').classList.toggle('sar', rescue);
  byId('board-record').hidden = byId('out-open').hidden = rescue;
  for (const box of ['start-form', 'search-log']) if (!rescue) byId(box).hidden = true;
  put('search-tools', ...(rescue ? searchTools() : []));
  byId('fridge-form').hidden = !atHome;
  put('home-top', ...(atHome ? homeTop() : rescue ? searchTop() : []));
  if (atHome) renderFridge();
  put('board-list', atHome ? homeList() : rescue ? searchList() : null, first && out.length ? el('div', { className: 'bh' }, el('h2', {}, 'Also out')) : null, first && !out.length ? null : out.length ? el('table', { className: 'bt' }, head([['Who'], ['Back by'], ['Last confirmed', 'c-h'], ['']]), el('tbody', {}, ...out.map(tripRow)))
    : el('div', { className: 'empty' }, el('p', {}, 'Nobody is signed out.'), el('p', {}, 'Sign someone out here, with or without a radio. Or they send "Out" from their phone when they leave and "Back" when they return.')),
  back.length ? el('div', { className: 'bh' }, el('h2', {}, 'Back in the last day')) : null,
  back.length ? el('table', { className: 'bt done' }, el('tbody', {}, ...back.map(t => el('tr', { className: t.id === tripOpen ? 'sel' : '', data: { trip: tripName(t) } },
    el('td', {}, el('button', { type: 'button', className: 'pn', data: { key: 'trip-' + t.id }, on: () => openTrip(t.id) }, tripAvatar(t), el('span', { className: 'name' }, tripName(t), t.where ? el('small', {}, t.where) : null))),
    el('td', { className: 'when' }, clockAndDay(t.outUtc) + ' to ' + clockAndDay(t.backUtc)),
    el('td', { className: 'ac' }, tripButton('row-undo-', t, 'Not back', () => void tripAct('undo', { id: t.id }), 'sm')))))) : null);
  if (rescue) renderSearch(); else put('search-people');
  put('board-trip', ...(tripShown() || !teamShown() ? tripCard() : teamCard()));
  mapFollows(false);
  put('board-note', cardOpen() ? null : el('p', { className: 'mut pp' }, rescue ? (searchNow() ? 'Choose a team to see more. The map shows everyone signed in who shares a position.' : 'The map shows everyone who is signed in to a search and shares a position.') : atHome ? 'The map shows everyone in the household who shares a position.' : out.length ? 'Choose someone to see more.' : 'The map shows who is out and shares a position.'));
}

// For the top strip, "Needs attention" and the bars, on every page.
function boardFacts() {
  if (isFamily()) return homeFacts();
  if (isRescue()) return searchFacts();
  const out = isOut(), late = out.filter(t => t.stage === 'late').length, go = () => { tripOpen = null; showTab('board'); render(); };
  const fact = (key, n, text, cls = '') => el('button', { type: 'button', className: cls, data: { key }, on: go }, el('b', {}, String(n)), ' ' + text);
  return [out.length ? fact('out', out.length, 'out', late ? 'extra' : '') : null, late ? fact('late', late, 'late', 'bad') : null].filter(Boolean);
}

function boardAttention(add) {
  if (state.storage.tripsLostUtc) add('The board of who is out was lost', 'Its file was damaged when the server started at ' + clockAndDay(state.storage.tripsLostUtc) + '. Ask who is out, and sign them out again.', 'board', { bad: true });
  for (const t of isOut()) {
    if (t.stage === 'late') add(says(t, 'is late', 'are late'), dueText(t) + '.', 'board', { bad: true, trip: t.id });
    else if (t.stage === 'due') add(t.why === 'checkin' ? tripName(t) + ': check-in due' : says(t, 'is due back', 'are due back'), dueText(t) + '.', 'board', { trip: t.id });
    if (isOutAgain(t)) add(tripName(t) + ': out again?', 'They need a new time to be back.', 'board', { trip: t.id });
    else if (t.hint) add(tripName(t) + (t.members.length === 1 && !t.others ? ' looks back' : ': back?'), 'Nobody has confirmed it.', 'board', { trip: t.id });
  }
}

const lateTitle = t => t.why === 'checkin' ? says(t, 'missed a check-in', 'missed a check-in') : says(t, 'is late', 'are late');
function lateBar(t) {
  const at = placeOfTrip(t), where = at && whereIs(at), message = messageTrip(t);
  const place = !at ? (t.members.length ? 'No place known.' : 'No radio.') : 'Last place ' + positionAge(positionOf(at)) + (where.metres === undefined ? '' : ': ' + where.text) + '.';
  return el('div', { className: 'bar help late-bar' }, icon('clock'),
    el('div', {}, el('b', {}, lateTitle(t)), el('small', {}, dueText(t) + (t.where ? ', from ' + t.where : '') + '. Last confirmed ' + ago(t.confirmedUtc) + '. ' + place)),
    el('div', { className: 'row' }, tripButton('late-show-', t, 'What to do', () => openTrip(t.id)), message ? tripButton('late-msg-', t, 'Message', message) : null,
      el('button', { type: 'button', className: 'btn yes', data: { key: 'late-ok-' + t.id, alarm: t.alarmUtc }, on: () => void tripAct('taken', { id: t.id, alarmUtc: t.alarmUtc }) }, "I've got this")));
}

// ---- signing someone out ----

const localTime = ms => { const at = new Date(ms); return new Date(ms - at.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
function openOut(member = null, name = '') {
  byId('out-form').reset();
  outWho = new Map(member ? [[member, name]] : []);
  outKey = newKey();
  byId('out-note').textContent = '';
  setBackBy(state.board.usualMinutes);
  renderOut();
  byId('out-dialog').showModal();
  (member ? byId('out-where') : byId('out-people').querySelector('button') ?? byId('out-others')).focus();
}
function setBackBy(minutes) {
  byId('out-by').value = minutes ? localTime(Math.ceil((serverNow() + minutes * 60000) / 300000) * 300000) : '';
  renderOutTimes();
}
const hoursText = minutes => minutes % 60 ? minutes + ' min' : minutes / 60 + ' h';
function renderOutTimes() {
  const by = Date.parse(byId('out-by').value), usual = state.board.usualMinutes, off = minutes => minutes && Math.abs(by - serverNow() - minutes * 60000) < 330000;
  put('out-quick', ...[...new Set([60, 120, 240, 480, usual])].sort((a, b) => a - b).map(m => chip('quick-' + m, hoursText(m), Boolean(off(m)), () => setBackBy(m))), chip('quick-none', 'No set time', !byId('out-by').value, () => setBackBy(0)));
  byId('out-by-note').textContent = byId('out-by').value ? '' : 'Without a time, nobody is told when they are late.';
}
function chip(key, text, on, run) {
  const node = el('button', { type: 'button', className: 'chip', data: { key }, on: run }, text);
  node.setAttribute('aria-pressed', String(on));
  return node;
}
function renderOut() {
  // Who was chosen stays to be seen, also when they went out or left the group since.
  const known = [...everyone(), ...(isFamily() ? residents() : []).filter(p => !p.radio).map(p => ({ member: p.id, name: p.name }))].filter(p => !tripOf(p.member) && !outWho.has(p.member)).concat([...outWho].map(([member, name]) => ({ member, name }))).sort((a, b) => a.name.localeCompare(b.name));
  put('out-people', ...known.map(p => chip('who-' + p.member, p.name, outWho.has(p.member), () => { if (!outWho.delete(p.member)) outWho.set(p.member, p.name); renderOut(); })));
  byId('out-people').hidden = !known.length;
}
async function signOutOnBoard(event) {
  event.preventDefault();
  const others = byId('out-others').value.trim(), by = byId('out-by').value, note = byId('out-note');
  if (!outWho.size && !others) { note.textContent = 'Choose who goes out, or type a name.'; byId('out-others').focus(); return; }
  if (by && Date.parse(by) <= serverNow()) { note.textContent = 'That time has passed.'; byId('out-by').focus(); return; }
  note.textContent = '';
  const mine = signedIn;
  let code;
  byId('out-go').disabled = true;
  try {
    code = (await call('trips/out', { method: 'POST', body: { key: outKey, members: [...outWho].map(([member, name]) => ({ member, name })), others, where: byId('out-where').value.trim(),
      backByUtc: by ? new Date(by).toISOString() : null, everyMinutes: Number(byId('out-every').value) } })).code;
  } catch (error) { if (mine === signedIn && error.status === 401) { byId('out-go').disabled = false; return showSignIn(); } code = error.code ?? 'no_server'; }
  byId('out-go').disabled = false;
  if (mine !== signedIn) return;
  // The same key goes again, so pressing it twice is safe.
  if (code) { note.textContent = TRIP_WHY[code] ?? 'The server did not answer. Press it again; it will not count twice.'; return; }
  byId('out-dialog').close();
  notice('');
  showTab('board');
  await refresh();
}

// ---- the record and the paper ----

async function openRecord() {
  const mine = signedIn;
  put('record-list', el('p', { className: 'mut' }, 'Reading the record\u2026'));
  byId('record-title').textContent = 'The last ' + state.board.keptDays + ' days';
  byId('record').showModal();
  let all = null;
  try { all = (await call('trips')).trips; } catch (error) { if (mine === signedIn && error.status === 401) return showSignIn(); }
  if (mine !== signedIn) return;
  if (!all) return put('record-list', el('p', { className: 'warn' }, 'The server did not answer. Close this and try again.'));
  const days = Map.groupBy(all.sort((a, b) => Date.parse(b.outUtc) - Date.parse(a.outUtc)), t => dayOf(t.outUtc));
  put('record-list', all.length ? null : el('p', { className: 'mut' }, 'Nothing yet.'), ...[...days].flatMap(([day, list]) => [el('h3', {}, day), ...list.map(t => el('details', {},
    el('summary', {}, el('b', {}, tripName(t)), el('span', {}, (t.where ? t.where + ', ' : '') + clock(t.outUtc) + (t.backUtc ? ' to ' + clockAndDay(t.backUtc) : ', still out')), t.log.some(e => e.what === 'late') ? el('em', {}, 'Was late') : null),
    el('ul', { className: 'rc' }, ...t.log.map(e => el('li', {}, el('span', {}, LOG[e.what]?.(e) ?? e.what), el('time', { dateTime: e.atUtc }, clockAndDay(e.atUtc)))))))]));
}

// Today's list on paper: everyone still out, and who came back today, with room to write.
// Also for Ctrl+P on this page. On any other page that prints the page itself.
function fillPaper() {
  const today = dayOf(serverNow()), list = [...isOut(), ...trips().filter(t => t.backUtc && dayOf(t.backUtc) === today)];
  put('paper', el('h1', {}, 'Who is out'), el('p', {}, 'Printed ' + new Date(serverNow()).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' }) + '. ' + isOut().length + ' out.'),
    el('table', {}, el('thead', {}, el('tr', {}, ...['Who', 'Where', 'Out', 'Back by', 'Last confirmed', 'Back'].map(h => el('th', { scope: 'col' }, h)))), el('tbody', {}, ...list.map(t => el('tr', {},
      ...[tripName(t), t.where, clockAndDay(t.outUtc), t.backByUtc ? clockAndDay(t.backByUtc) : 'No set time', clockAndDay(t.confirmedUtc) + ', ' + (CONFIRMED[t.confirmed] ?? ''), t.backUtc ? clockAndDay(t.backUtc) : ''].map(x => el('td', {}, x)))))),
    state.board.steps.length ? el('h2', {}, 'When somebody is late') : null, state.board.steps.length ? el('ol', {}, ...state.board.steps.map(s => el('li', {}, s))) : null);
  document.body.classList.add('on-paper');
}
function printBoard() {
  fillPaper();
  window.print();
}
addEventListener('beforeprint', () => {
  if (!state || isFamily() || byId('board').hidden || document.body.classList.contains('on-paper')) return;
  if (!isRescue()) fillPaper(); else if (searchNow()) fillSearchPaper(searchNow());
});
addEventListener('afterprint', () => { document.body.classList.remove('on-paper'); put('paper'); });

// ---- Server, Who is out ----

function renderBoardSettings() {
  const usual = state.board.usualMinutes, times = [...new Set([60, 120, 180, 240, 360, 480, 720, usual])].sort((a, b) => a - b).map(m => ({ value: m, text: m % 60 ? m + ' minutes' : plural(m / 60, 'hour', 'hours') }));
  put('usual', choice('usual', 'Usual time out', () => times, () => state.board.usualMinutes, minutes => void tripAct('setup', { usualMinutes: minutes, steps: state.board.steps })));
  const box = byId('steps'), saved = state.board.steps.join('\n');
  // What somebody is typing stays.
  if (box.getAttribute('data-saved') === null || (box.value === box.getAttribute('data-saved') && saved !== box.value)) { box.value = saved; box.setAttribute('data-saved', saved); }
  byId('steps-save').disabled = box.value === box.getAttribute('data-saved');
}
async function saveSteps() {
  const box = byId('steps'), steps = box.value.split('\n').map(s => s.trim()).filter(Boolean);
  const wrong = steps.length > 8 ? 'At most 8 lines.' : steps.some(s => s.length > 160) ? 'One line is longer than 160 characters.' : '';
  byId('steps-note').textContent = wrong;
  if (wrong || !await tripAct('setup', { usualMinutes: state.board.usualMinutes, steps })) return;
  box.value = steps.join('\n');
  box.setAttribute('data-saved', box.value);
  byId('steps-note').textContent = 'Saved.';
  renderBoardSettings();
}

// Nothing of the board stays in the page after signing out.
function clearBoard() {
  tripOpen = null;
  tripBySelf = false;
  onBoardMap = '';
  document.body.classList.remove('on-paper');
  outWho.clear();
  byId('out-form').reset();
  byId('steps').value = byId('out-note').textContent = byId('steps-note').textContent = '';
  byId('steps').removeAttribute('data-saved');
  for (const box of ['board-list', 'board-trip', 'board-note', 'out-people', 'out-quick', 'record-list', 'paper', 'usual']) put(box);
}

function startBoard() {
  byId('out-open').addEventListener('click', () => openOut());
  byId('out-form').addEventListener('submit', signOutOnBoard);
  byId('out-by').addEventListener('input', renderOutTimes);
  byId('board-record').addEventListener('click', () => void openRecord());
  byId('board-print').addEventListener('click', printBoard);
  byId('steps').addEventListener('input', () => { byId('steps-note').textContent = ''; renderBoardSettings(); });
  byId('steps-save').addEventListener('click', () => void saveSteps());
}
