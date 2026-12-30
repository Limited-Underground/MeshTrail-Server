'use strict';
// "Search", the first page when the server is used for search and rescue: teams with the time since anybody had contact
// with them, who is signed in, and the log. The server watches the times; this only shows what it says. A missed call
// says "call them now", not that they are lost.
// Loaded before admin.js and uses its helpers; nothing here runs before that has started.

let teamOpen = null;           // the team whose card is open
let teamWho = new Set();       // the people chosen in the dialog
let teamEdit = null;           // the team in the dialog, or null for a new one
let searchKey = '';            // one for each thing made, so one sent again counts once
let startKey = '';             // the same for a search that is started
let noteFor = null;            // { need, run } while the dialog for a note is open

const SEARCH_WHY = {
  not_found: 'That has changed. Look at the list again.', ended: 'This search has ended.', changed: 'That team has changed since. Look at the list again.',
  search_open: 'Another search is running. End it first.', full: 'There is no room for more.', radio_taken: 'Somebody who is signed in has that radio. Sign them out first.',
  team_out: 'Their team is still out. Mark the team back first.', name_taken: 'There is a team with that name.', person_gone: 'One of them has signed out. Choose again.',
  person_out: 'One of them is out with another team. Mark that team back first.', still_in: 'People are still signed in. Sign them out, or write why the search ends anyway.',
  invalid_request: 'The server could not use that. Check what you filled in.', not_saved: 'The server could not save this. Check that its disk is not full.',
  sent_before: 'It is in the list already, as you first sent it. Close this and look at the list.',
  deleted_not_saved: 'It is gone from this page, but the server could not save that. After a restart it may be back. Check that its disk is not full.',
};
const RESCUE_QUICK = ['Return to command', 'Report position', 'Stop and wait'];
const CONTACT = { out: 'when they left', voice: 'by voice', text: 'by message', position: 'their radio sent a place' };
const CONTACT_MEANS = { position: 'A place shows that the radio works, not that the team is well.', text: 'A message may have waited in their radio until it was in range.' };
const CALL_TIMES = [15, 20, 30, 45, 60], LONG_SHIFT_MS = 12 * 3600000;
// A search that is running shows also when the server forgot what it is used for.
const isRescue = () => state?.setup === 'rescue' || Boolean(state?.search.running);
const searchNow = () => state?.search.running ?? null;
const signedInNow = () => searchNow()?.people.filter(p => !p.outUtc) ?? [];
const personIn = (s, id) => s.people.find(p => p.id === id);
const peopleOf = (s, t) => [t.leader, ...t.people.filter(id => id !== t.leader)].map(id => personIn(s, id)).filter(Boolean);
// Whom to call: the team lead. Without a number for them, also the first one in the team who left a number.
const leadOf = t => peopleOf(searchNow(), t)[0];
function callWho(t, but = null) {
  const who = peopleOf(searchNow(), t).filter(p => p.id !== but), lead = who.find(p => p.id === t.leader), other = !lead?.phone && who.find(p => p !== lead && p.phone);
  return [lead ? lead.name + ', team lead' + (lead.phone ? ', ' + lead.phone : '') : '', other ? other.name + ', ' + other.phone : ''].filter(Boolean).join(', or ');
}
// For the bar of somebody who needs assistance: who is near them.
function teamHelp(member) {
  const p = signedInNow().find(x => x.member === member), t = p && teamOf(p.id);
  if (!t) return '';
  const call = callWho(t, p.id);
  return (t.leader === p.id ? 'Leads ' : 'In ') + t.name + (call ? '. Also call ' + call : '');
}
const teamsOut = () => searchNow()?.teams.filter(t => t.stage === 'out') ?? [];
const teamOf = id => teamsOut().find(t => t.people.includes(id));
const teamOfRadio = member => { const p = signedInNow().find(x => x.member === member); return p && teamOf(p.id); };
// A button can be older than the list, so it looks the team up when it is pressed.
const teamNow = id => searchNow()?.teams.find(t => t.id === id) ?? null;
const teamShown = () => teamNow(teamOpen);
// Like a line on the board, for its place on the map and for messages: whoever carries a radio, the leader first.
const asTrip = t => ({ members: peopleOf(searchNow(), t).filter(p => p.member) });
const cardOpen = () => tripShown() ?? (teamShown() ? asTrip(teamShown()) : null);
const callingIn = t => peopleOf(searchNow(), t).filter(p => p.member && isCalling(p.member));
const silence = t => serverNow() - Date.parse(t.contactUtc);
// Whoever needs assistance, then the longest silence.
const byCare = (a, b) => Number(!callingIn(a).length) - Number(!callingIn(b).length) || silence(b) - silence(a) || a.id - b.id;
const missedTeams = () => teamsOut().filter(t => t.alarmUtc).sort(byCare);
const missedKey = t => ['team', t.id, t.alarmUtc].join(' ');
const missedTitle = t => t.name + ' missed a call';
const newKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
const every = s => 'every ' + (s.callMinutes === 60 ? 'hour' : s.callMinutes + ' minutes');
const searchWhy = code => SEARCH_WHY[code] ?? 'The server did not answer, so this may not be written down. Look before you try again.';

// ---- doing something ----

const searchCall = (path, body) => serverCall('search/' + path, body);
async function searchAct(path, body, done = '') {
  const code = await searchCall(path, { id: searchNow()?.id, ...body });
  if (code === 'signed_out') return false;
  tell(code ? searchWhy(code) : '', done);
  return !code;
}
const logCall = t => void searchAct('called', { team: t.id, note: '' }, 'Call with ' + t.name + ' written down.');
const sendOut = t => void searchAct('send', { team: t.id }, t.name + ' is out.');
const messageTeam = id => { const t = teamNow(id); if (t) messageTrip(asTrip(t))?.(); };

function openTeam(id) {
  tripOpen = null;
  teamOpen = id;
  showTab('board');
  render();
  mapFollows(true);
  if (innerWidth <= 1180) byId('board-trip').scrollIntoView({ block: 'nearest' });
}

// One box for a note: with a call, when a team is back, and at the end of a search.
function openNote({ title, body, label, yes, need = false, run }) {
  byId('note-form').reset();
  byId('note-title').textContent = title;
  byId('note-body').textContent = body;
  byId('note-label').textContent = label;
  byId('note-go').textContent = yes;
  byId('note-why').textContent = '';
  noteFor = { title, need, run };
  byId('note-dialog').showModal();
  byId('note-text').focus();
}
async function sendNote(event) {
  event.preventDefault();
  const text = byId('note-text').value.replace(/\s+/g, ' ').trim(), now = noteFor;
  if (now.need && !text) { byId('note-why').textContent = now.need; return; }
  byId('note-go').disabled = true;
  const code = await now.run(text);
  byId('note-go').disabled = false;
  if (code === 'signed_out') return;
  if (noteFor !== now) { if (code) tell(now.title + ': ' + searchWhy(code), ''); return; } // closed meanwhile
  if (code) byId('note-why').textContent = searchWhy(code); else { byId('note-dialog').close(); notice(''); }
}
const noteCall = (path, body) => { const { id } = searchNow(); return text => searchCall(path, { id, ...body, note: text }); };
const openCall = t => openNote({ title: 'Call with ' + t.name, body: 'Their clock starts again.', label: 'What they said', yes: 'Write it down', run: noteCall('called', { team: t.id }) });
const openBack = t => { const n = t.people.length; openNote({ title: t.name + ' is back?', body: (n > 1 ? 'Count them: ' + n + ' people, ' : 'Look for them: ') + nameList(peopleOf(searchNow(), t).map(p => p.name)) + '.',
  label: 'What they covered, and what they could not', yes: n > 1 ? 'All ' + n + ' are back' : 'They are back', run: noteCall('back', { team: t.id }) }); };
function openEnd() {
  const s = searchNow(), here = signedInNow().map(p => p.name), many = here.length;
  openNote({ title: 'End the search "' + s.name + '"?', label: many ? 'Why it ends anyway' : 'Closing note, if you want one', yes: 'End the search', need: many ? SEARCH_WHY.still_in : false, run: noteCall('end', {}),
    body: many ? plural(many, 'person is', 'people are') + ' still signed in: ' + (many > 12 ? here.slice(0, 12).join(', ') + ' and ' + (many - 12) + ' more' : nameList(here)) + '. Sign them out first, or write why the search ends anyway. No missed call sounds after that.'
      : 'Everyone is signed out. The record is kept until you delete it.' });
}

// ---- the page ----

const searchTitle = () => searchNow()?.name ?? 'Search and rescue';
const small = (key, text, run, cls = '') => el('button', { type: 'button', className: 'btn ' + cls, data: { key }, on: run }, text);

function searchTools() {
  const s = searchNow();
  return !s ? [] : [small('team-new', 'New team', () => openTeamDialog(null)), small('arrive', 'Sign in people', openArrive, 'pri'),
    menuButton({ key: 'search-more', label: 'More for this search', cls: 'ib', items: () => [{ text: 'Print', small: 'Check-in list, teams and log', run: () => void printSearch(s.id) }, { text: 'The whole log', run: () => void openSearch(s.id) }, null, { text: 'End the search', bad: true, run: openEnd }] }, icon('more'))];
}
function searchTop() {
  const s = searchNow();
  if (!s) return [];
  const out = teamsOut().length, here = signedInNow().length;
  return [el('div', { className: 'homel' }, icon('rescue'), el('p', {}, el('b', {}, plural(here, 'person', 'people') + ' signed in, ' + plural(out, 'team', 'teams') + ' out.'), ' Started ' + clockAndDay(s.startedUtc) + '. Teams call in ' + every(s) + '.'))];
}

const nextCall = t => t.call === 'missed' ? ['Missed', 'at ' + clock(t.nextUtc) + (t.taken && !t.alarmUtc ? ', somebody has it' : '')] : [clock(t.nextUtc), t.call === 'due' ? 'due ' + until(t.nextUtc) : until(t.nextUtc)];
function teamRow(t) {
  const calling = callingIn(t), out = t.stage === 'out', [big, less] = out ? nextCall(t) : [];
  return el('tr', { className: (calling.length ? 'call ' : t.call === 'missed' ? 'is-late ' : t.call === 'due' ? 'is-due ' : out ? '' : 'done ') + (t.id === teamShown()?.id ? 'sel' : ''), data: { team: t.name } },
    el('td', {}, el('button', { type: 'button', className: 'pn', data: { key: 'team-' + t.id }, on: () => openTeam(t.id) }, avatar(t.name),
      el('span', { className: 'name' }, t.name, calling.length ? el('small', { className: 'needs' }, nameList(calling.map(p => p.name)) + (calling.length > 1 ? ' need' : ' needs') + ' assistance') : null,
        el('small', {}, 'Team lead ' + leadOf(t)?.name + (t.people.length > 1 ? ' and ' + (t.people.length - 1) + ' more' : '')), t.task ? el('small', { className: 'task' }, t.task) : null))),
    el('td', { className: 'when' }, ...(out ? [el('b', {}, silence(t) < 60000 ? 'Just now' : span(silence(t)) + ' ago'), el('small', {}, CONTACT[t.contact]), t.call === 'ok' ? null : el('small', { className: 'only-s chk' }, t.call === 'due' ? 'Call ' + less : big + ' ' + less)]
      : [el('b', {}, t.stage === 'back' ? 'Back' : 'Not out yet'), t.stage === 'back' ? el('small', {}, 'since ' + clockAndDay(t.backUtc)) : null])),
    el('td', { className: 'c-h next' }, ...(out ? [el('b', {}, big), el('small', {}, less)] : [])),
    el('td', { className: 'ac' }, out ? small('call-' + t.id, 'Log a call', () => logCall(t), 'sm') : t.stage === 'ready' ? small('send-' + t.id, 'Send out', () => sendOut(t), 'sm') : null));
}

const heading = (...inside) => el('div', { className: 'bh' }, ...inside);
const teamColumns = (...names) => el('thead', {}, el('tr', {}, ...names.map(([text, cls = '']) => el('th', { scope: 'col', className: cls }, text))));
function searchList() {
  const s = searchNow(), rank = t => ['out', 'ready', 'back'].indexOf(t.stage);
  if (!s) return pastSearches();
  const teams = s.teams.toSorted((a, b) => rank(a) - rank(b) || (a.stage === 'out' ? byCare(a, b) : a.stage === 'back' ? Date.parse(b.backUtc) - Date.parse(a.backUtc) : a.id - b.id));
  return teams.length ? el('table', { className: 'bt hm tm' }, teamColumns(['Team'], ['Last contact'], ['Next call', 'c-h'], ['']), el('tbody', {}, ...teams.map(teamRow)))
    : el('div', { className: 'empty' }, el('p', {}, s.people.length ? 'No teams yet. Make one from the people who are signed in.' : 'Sign in everyone who arrives, with or without a radio. Then make teams from them.'));
}
function pastSearches() {
  const { past } = state.search;
  return el('div', {}, past.length ? heading(el('h2', {}, 'Earlier searches')) : null, past.length ? el('table', { className: 'bt' }, el('tbody', {}, ...past.map(s => el('tr', { data: { past: s.name } },
    el('td', {}, el('button', { type: 'button', className: 'pn', data: { key: 'past-' + s.id }, on: () => void openSearch(s.id) }, el('span', { className: 'name' }, s.name, el('small', {}, clockAndDay(s.startedUtc) + ' to ' + clockAndDay(s.endedUtc) + ', ' + plural(s.people, 'person', 'people') + ', ' + plural(s.teams, 'team', 'teams'))))),
    el('td', { className: 'ac' }, menuButton({ key: 'past-more-' + s.id, label: 'More for ' + s.name, cls: 'ib', items: () => [{ text: 'Print', small: 'Check-in list, teams and log', run: () => void printSearch(s.id) },
      { text: 'Open it again', small: 'It ended too early', run: () => void searchAct('reopen', { id: s.id }) }, null, { text: 'Delete', bad: true, run: () => void deleteSearch(s) }] }, icon('more')))))) ) : null);
}
async function deleteSearch(s) {
  if (await confirmed('Delete the search "' + s.name + '"?', 'Its people, teams and log are gone from this server for good. Print it first if somebody may ask for it. Nightly backups keep it for up to 14 days.', 'Delete it')) await searchAct('delete', { id: s.id }, 'Deleted.');
}

function searchPeople() {
  const s = searchNow();
  if (!s?.people.length) return [];
  const row = p => { const t = teamOf(p.id), calling = p.member && isCalling(p.member), long = !p.outUtc && serverNow() - Date.parse(p.inUtc) > LONG_SHIFT_MS;
    return el('tr', { className: calling ? 'call' : p.outUtc ? 'done' : '', data: { person: p.name } },
      el('td', {}, el('div', { className: 'pn' }, avatar(p.name), el('span', { className: 'name' }, p.name, calling ? el('small', { className: 'needs' }, 'Needs assistance') : null, p.unit ? el('small', {}, p.unit) : null, p.phone ? el('small', {}, p.phone) : null))),
      el('td', { className: 'when' }, p.outUtc ? 'Signed out' : t ? t.name + (t.leader === p.id ? ', team lead' : '') : 'Not in a team', el('small', { className: long ? 'chk' : '' }, p.outUtc ? clockAndDay(p.outUtc) : (long ? 'here for ' + span(serverNow() - Date.parse(p.inUtc)) : 'since ' + clockAndDay(p.inUtc)))),
      el('td', { className: 'c-h' }, p.member ? 'Has a radio' : 'No radio'),
      el('td', { className: 'ac' }, p.outUtc ? small('again-' + p.id, 'Not gone', () => void searchAct('again', { person: p.id }), 'sm') : small('left-' + p.id, 'Sign out', () => void searchAct('left', { person: p.id }, p.name + ' is signed out.'), 'sm'))); };
  const all = s.people.toSorted((a, b) => Number(Boolean(a.outUtc)) - Number(Boolean(b.outUtc)) || Number(!a.member || !isCalling(a.member)) - Number(!b.member || !isCalling(b.member)) || a.name.localeCompare(b.name));
  return [heading(el('h2', {}, 'Signed in')), el('table', { className: 'bt' }, el('tbody', {}, ...all.map(row)))];
}

const more = text => text ? ': ' + text : '';
const SEARCH_LOG = {
  start: () => 'The search started', calls: e => 'Teams now call in every ' + e.detail + ' minutes', in: e => e.who + ' signed in' + (e.detail ? ', ' + e.detail : ''), left: e => e.who + ' signed out', again: e => e.who + ' had not left after all',
  team: e => e.team + ' was made with ' + e.who, changed: e => e.team + ' was changed. In it now: ' + e.who, lead: e => e.who + ' leads ' + e.team + ' now', out: e => e.team + ' went out with ' + e.who + more(e.detail), voice: e => 'Call with ' + e.team + more(e.detail), text: e => e.who + (e.team ? ', ' + e.team : '') + ': "' + e.detail + '"',
  private: e => e.who + ' sent a private message', asks: e => e.who + (e.team ? ', ' + e.team : '') + ', needs assistance', missed: e => e.team + ' missed a call', taken: e => 'Somebody took on the missed call of ' + e.team,
  back: e => e.team + ' is back' + more(e.detail), undone: e => e.team + ' is not back after all', note: e => e.detail, end: e => 'The search ended' + more(e.detail), reopen: () => 'The search was opened again',
};
const logText = e => SEARCH_LOG[e.what]?.(e) ?? e.what;
const logLine = e => el('li', { className: ['missed', 'asks'].includes(e.what) ? 'bad' : '' }, el('span', {}, logText(e)), el('time', { dateTime: e.atUtc }, clockAndDay(e.atUtc)));

function teamCard() {
  const s = searchNow(), t = teamShown(), who = peopleOf(s, t), out = t.stage === 'out', at = placeOfTrip(asTrip(t)), message = out && messageTrip(asTrip(t)), log = s.log.filter(e => e.teamId === t.id).toReversed();
  const line = (name, ...value) => el('div', {}, el('dt', {}, name), el('dd', {}, ...value));
  const close = el('button', { type: 'button', className: 'ib', data: { key: 'close-team' }, on: () => { teamOpen = null; render(); } }, icon('x'));
  close.setAttribute('aria-label', 'Close');
  return [el('div', { className: 'trip' }, el('header', {}, avatar(t.name), el('div', {}, el('h3', {}, t.name), el('p', {}, t.task || 'No task written down')), close),
    t.call === 'missed' ? el('p', { className: 'alert' }, icon('warn'), 'No contact for ' + span(silence(t)) + '. Call ' + callWho(t) + '.') : t.call === 'due' ? el('p', { className: 'alert warn' }, icon('warn'), 'Their call is due ' + until(t.nextUtc) + '.') : null,
    el('dl', { className: 'more' }, out ? line('Last contact', clockAndDay(t.contactUtc) + ', ' + CONTACT[t.contact]) : null, out ? line('Out since', clockAndDay(t.outUtc)) : t.stage === 'back' ? line('Back', clockAndDay(t.backUtc)) : line('Out', 'Not yet'),
      out ? at ? line('Last place', ...whereCell(at, 'team')) : line('Last place', el('span', { className: 'mut' }, asTrip(t).members.length ? 'Not sharing' : 'No radio')) : null),
    el('div', { className: 'row' }, ...(out ? [small('log-call', 'Log a call', () => logCall(t), 'pri'), small('call-note', 'Call with a note', () => openCall(t)), small('team-back', 'They are back', () => openBack(teamNow(t.id))), message ? small('team-msg', 'Message', () => messageTeam(t.id)) : null]
      : [small('team-send', t.stage === 'back' ? 'Send out again' : 'Send out', () => t.stage === 'back' ? openTeamDialog(teamNow(t.id)) : sendOut(t), 'pri'), t.stage === 'back' ? small('team-undo', 'Not back', () => void searchAct('not-back', { team: t.id })) : null]), small('team-edit', 'Change', () => openTeamDialog(teamNow(t.id)))),
    out && CONTACT_MEANS[t.contact] ? el('p', { className: 'hint' }, CONTACT_MEANS[t.contact]) : null,
    el('h2', {}, 'Who is in it'), el('ul', { className: 'rc' }, ...who.map((p, i) => el('li', {}, el('span', {}, p.name, i ? null : el('b', { className: 'lead' }, 'Team lead'), p.unit ? el('small', { className: 'mut' }, ' ' + p.unit) : null), el('span', { className: 'mut' }, p.phone || (p.member ? 'Radio' : 'No phone'))))),
    el('h2', {}, 'What happened'), log.length ? el('ul', { className: 'rc' }, ...log.map(logLine)) : el('p', { className: 'mut' }, 'Nothing lately. The whole log is under More.'))];
}

function renderSearch() {
  const s = searchNow();
  if (!s) teamOpen = null;
  byId('start-form').hidden = Boolean(s);
  byId('search-log').hidden = !s;
  put('search-lines', ...(s ? [el('ul', { className: 'rc' }, ...s.log.toReversed().slice(0, 8).map(logLine)), s.lines > 8 ? small('log-all', 'Show all ' + s.lines + ' lines', () => void openSearch(s.id), 'sm') : null] : []));
  put('search-people', ...searchPeople());
  if (byId('arrive-dialog').open) renderRadios();
  if (byId('team-dialog').open) renderTeam();
}
async function writeLog(event) {
  event.preventDefault();
  const box = byId('search-note'), text = box.value.trim();
  if (text && searchNow() && await searchAct('note', { note: text }) && box.value.trim() === text) box.value = '';
}
async function startSearch(event) {
  event.preventDefault();
  const name = byId('start-name').value.trim();
  if (!name) return byId('start-name').focus();
  startKey ||= newKey();
  // The same key goes again after a lost answer, so it is not started twice.
  const code = await searchCall('start', { key: startKey, name });
  if (code === 'signed_out') return;
  if (code !== 'no_server') startKey = '';
  tell(code === 'sent_before' ? 'That search was started and has ended since. Press Start again for a new one.' : code ? searchWhy(code) : '', '');
  if (!code) { byId('start-form').reset(); render(); }
}

// ---- for the top strip, "Needs attention" and the bars, on every page ----

function searchFacts() {
  const out = teamsOut().length, missed = teamsOut().filter(t => t.call === 'missed').length, go = () => { showTab('board'); render(); };
  const fact = (key, n, text, cls = '') => el('button', { type: 'button', className: cls, data: { key }, on: go }, el('b', {}, String(n)), ' ' + text);
  return searchNow() ? [fact('teams', out, out === 1 ? 'team out' : 'teams out', missed ? 'extra' : ''), missed ? fact('missed', missed, missed === 1 ? 'missed call' : 'missed calls', 'bad') : null].filter(Boolean) : [];
}
function searchAttention(add) {
  if (state.storage.searchLostUtc) add('The searches were lost', 'Their file was damaged when the server started at ' + clockAndDay(state.storage.searchLostUtc) + '. If one was running, start it again and sign in everyone.', 'board', { bad: true });
  if (searchNow()?.logFull) add('The log of this search is full', 'Messages are not written in it any more. The calls, the clocks and the alarms go on, and your own lines while there is room.', 'board');
  for (const t of teamsOut().toSorted(byCare)) if (t.call !== 'ok') add(t.call === 'missed' ? missedTitle(t) : t.name + ': call due', 'Last contact ' + clockAndDay(t.contactUtc) + ', ' + CONTACT[t.contact] + '.', 'board', { bad: t.call === 'missed', team: t.id });
  for (const p of signedInNow()) if (serverNow() - Date.parse(p.inUtc) > LONG_SHIFT_MS) add(p.name + ' has been here for ' + span(serverNow() - Date.parse(p.inUtc)), 'Do they need rest?', 'board');
}
function missedBar(t) {
  const message = messageTrip(asTrip(t));
  return el('div', { className: 'bar help late-bar' }, icon('clock'), el('div', {}, el('b', {}, missedTitle(t)), el('small', {}, 'Last contact ' + clockAndDay(t.contactUtc) + ', ' + CONTACT[t.contact] + '. Call ' + callWho(t) + '.')),
    el('div', { className: 'row' }, small('missed-call-' + t.id, 'Log a call', () => logCall(t)), small('missed-show-' + t.id, 'Show', () => openTeam(t.id)), message ? small('missed-msg-' + t.id, 'Message', () => messageTeam(t.id)) : null,
      el('button', { type: 'button', className: 'btn yes', data: { key: 'missed-ok-' + t.id, alarm: t.alarmUtc }, on: () => void searchAct('taken', { team: t.id, alarmUtc: t.alarmUtc }) }, "I've got this")));
}

// The file was damaged while a search may have been running: then nothing watches the teams, and that must not be quiet.
const lostSearch = () => state?.search.lostAlarmUtc ?? null;
const lostTitle = () => 'The searches were lost';
function lostBar(at) {
  return el('div', { className: 'bar help late-bar' }, icon('warn'), el('div', {}, el('b', {}, lostTitle()), el('small', {}, 'Their file was damaged when the server started at ' + clockAndDay(at) + '. If teams are out, call them now: nothing watches their calls.')),
    el('div', { className: 'row' }, el('button', { type: 'button', className: 'btn yes', data: { key: 'lost-ok', at }, on: () => void searchAct('lost-taken', { lostUtc: at }) }, "I've got this")));
}

// ---- signing in, one after the other ----

function openArrive() {
  byId('arrive-form').reset();
  byId('arrive-note').textContent = byId('arrive-done').textContent = '';
  searchKey = newKey();
  byId('arrive-radio').replaceChildren();
  renderRadios();
  byId('arrive-dialog').showModal();
  byId('arrive-name').focus();
}
function renderRadios() {
  const box = byId('arrive-radio'), now = box.value, free = everyone().filter(p => !signedInNow().some(x => x.member === p.member)).sort((a, b) => a.name.localeCompare(b.name));
  if ([...box.options].slice(1).map(o => o.value).join() === free.map(p => p.member).join() && box.options.length) return;
  box.replaceChildren(el('option', { value: '' }, 'No radio'), ...free.map(p => el('option', { value: p.member }, p.name + "'s radio")));
  box.value = free.some(p => p.member === now) ? now : '';
}
async function arrive(event) {
  event.preventDefault();
  const name = byId('arrive-name'), note = byId('arrive-note'), body = { id: searchNow()?.id, key: searchKey, name: name.value.trim(), unit: byId('arrive-unit').value.trim(), phone: byId('arrive-phone').value.trim(), member: byId('arrive-radio').value || null };
  note.textContent = body.name ? '' : 'Type their name.';
  if (!body.name) return name.focus();
  const typed = ['arrive-name', 'arrive-phone', 'arrive-radio'].map(id => [byId(id), byId(id).value]), key = searchKey;
  byId('arrive-go').disabled = true;
  const code = await searchCall('in', body);
  byId('arrive-go').disabled = false;
  if (code === 'signed_out') return;
  if (!byId('arrive-dialog').open || key !== searchKey) { if (code) tell(body.name + ' is not signed in: ' + searchWhy(code), ''); return; } // closed meanwhile
  if (code) { note.textContent = SEARCH_WHY[code] ?? 'The server did not answer. Press it again; it will not count twice.'; return; }
  searchKey = newKey();
  for (const [box, was] of typed) if (box.value === was) box.value = ''; // the next one is often from the same unit, and may be half typed
  byId('arrive-done').textContent = body.name + ' is signed in. ' + plural(signedInNow().length, 'person', 'people') + ' so far.';
  name.focus();
}

// ---- a team ----

function openTeamDialog(t) {
  const s = searchNow();
  teamEdit = t && { id: t.id, stage: t.stage, version: t.version };
  searchKey = newKey();
  teamWho = new Set(t?.people ?? []);
  byId('team-form').reset();
  byId('team-title').textContent = t ? 'Change ' + t.name : 'New team';
  let n = 1;
  while (s.teams.some(x => x.name.toLowerCase() === 'team ' + n)) n++;
  byId('team-name').value = t?.name ?? 'Team ' + n;
  byId('team-task').value = t?.task ?? '';
  byId('team-note').textContent = '';
  byId('team-later').hidden = t?.stage === 'out';
  byId('team-later').textContent = t ? 'Save' : 'Save for later';
  byId('team-go').textContent = t?.stage === 'out' ? 'Save' : 'Send out now';
  byId('team-leader').replaceChildren();
  renderTeam(t?.leader);
  byId('team-dialog').showModal();
  (byId('team-people').querySelector('button') ?? byId('team-name')).focus();
}
function renderTeam(leader = Number(byId('team-leader').value)) {
  const s = searchNow();
  if (!s) return byId('team-dialog').close();
  const elsewhere = id => { const t = teamOf(id); return t && t.id !== teamEdit?.id ? t.name : null; };
  const list = s.people.filter(p => (!p.outUtc && !elsewhere(p.id)) || teamWho.has(p.id)).sort((a, b) => a.name.localeCompare(b.name));
  put('team-people', ...list.map(p => chip('in-team-' + p.id, p.name + (p.outUtc ? ', signed out' : elsewhere(p.id) ? ', in ' + elsewhere(p.id) : ''), teamWho.has(p.id), () => { if (!teamWho.delete(p.id)) teamWho.add(p.id); renderTeam(); })));
  byId('team-none').hidden = list.length > 0;
  const box = byId('team-leader'), chosen = list.filter(p => teamWho.has(p.id));
  if ([...box.options].map(o => o.value).join() !== chosen.map(p => p.id).join()) box.replaceChildren(...chosen.map(p => el('option', { value: String(p.id) }, p.name)));
  box.value = String(teamWho.has(leader) ? leader : chosen[0]?.id ?? '');
  box.disabled = !chosen.length;
}
async function sendTeam(event) {
  event.preventDefault();
  const send = event.submitter?.id !== 'team-later', note = byId('team-note'), name = byId('team-name').value.trim();
  note.textContent = !name ? 'Give the team a name.' : !teamWho.size ? 'Choose who is in it.' : '';
  if (note.textContent) return;
  const key = searchKey;
  for (const b of ['team-go', 'team-later']) byId(b).disabled = true;
  const code = await searchCall('team', { id: searchNow()?.id, team: teamEdit?.id ?? 0, version: teamEdit?.version ?? 0, key, name, leader: Number(byId('team-leader').value), people: [...teamWho], task: byId('team-task').value.replace(/\s+/g, ' ').trim(), send: send && teamEdit?.stage !== 'out' });
  for (const b of ['team-go', 'team-later']) byId(b).disabled = false;
  if (code === 'signed_out') return;
  if (!byId('team-dialog').open || key !== searchKey) { if (code) tell(name + ' is not saved' + (send ? ' and not sent out' : '') + ': ' + searchWhy(code), ''); return; } // closed meanwhile
  if (code) { note.textContent = code === 'changed' ? 'Somebody changed this team while you had it open. Close this and open it again.' : SEARCH_WHY[code] ?? 'The server did not answer. Press it again; it will not count twice.'; return; }
  byId('team-dialog').close();
  notice('');
}

// ---- the whole record, on the screen and on paper ----

async function readSearch(id) {
  const mine = signedIn;
  try { const s = await call('search/' + id); return mine === signedIn ? s : null; }
  catch (error) { if (mine === signedIn) { if (error.status === 401) showSignIn(); else notice(error.status === 404 ? 'That search is gone.' : 'The server did not answer. Try again.', true); } return null; }
}
async function openSearch(id) {
  const s = await readSearch(id);
  if (!s) return;
  byId('record-title').textContent = s.name;
  put('record-list', el('p', { className: 'mut' }, clockAndDay(s.startedUtc) + (s.endedUtc ? ' to ' + clockAndDay(s.endedUtc) : ', still running') + '. ' + plural(s.people.length, 'person', 'people') + ', ' + plural(s.teams.length, 'team', 'teams') + '.'),
    el('ul', { className: 'rc' }, ...s.log.toReversed().map(logLine)));
  byId('record').showModal();
}
function fillSearchPaper(s) {
  // On paper always with the day: a search can go past midnight, and the paper is read later.
  const at = utc => utc ? new Date(utc).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '', table = (heads, rows) => el('table', {}, el('thead', {}, el('tr', {}, ...heads.map(h => el('th', { scope: 'col' }, h)))), el('tbody', {}, ...rows.map(row => el('tr', {}, ...row.map(x => el('td', {}, x))))));
  put('paper', el('h1', {}, s.name), el('p', {}, 'Started ' + new Date(s.startedUtc).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' }) + (s.endedUtc ? ', ended ' + at(s.endedUtc) : ', still running') + '. Printed ' + new Date(serverNow()).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) + '. These are not the official forms; the check-in list, the teams and the log hold what forms 211, 204 and 214 ask for.'),
    el('h2', {}, 'Check-in list'), table(['Name', 'Unit', 'Phone', 'Signed in', 'Signed out'], s.people.map(p => [p.name, p.unit, p.phone, at(p.inUtc), at(p.outUtc)])),
    el('h2', {}, 'Teams'), table(['Team', 'Team lead', 'People', 'Task', 'Out', 'Back'], s.teams.map(t => [t.name, personIn(s, t.leader)?.name ?? '', peopleOf(s, t).slice(1).map(p => p.name).join(', '), t.task, at(t.outUtc), at(t.backUtc)])),
    el('h2', {}, 'Log'), s.log.length < s.lines ? el('p', {}, 'Only the newest ' + s.log.length + ' of ' + s.lines + ' lines. Use Print on the Search page for all of them.') : null, table(['Time', 'What happened'], s.log.map(e => [at(e.atUtc), logText(e)])));
  document.body.classList.add('on-paper');
}
async function printSearch(id) {
  const s = await readSearch(id);
  if (!s) return;
  fillSearchPaper(s);
  window.print();
}

// ---- Server, What it's for ----

function openRescue() {
  byId('rescue-form').reset();
  byId('rescue-note').textContent = '';
  byId('rescue-calls').replaceChildren(...callTimes().map(o => el('option', { value: String(o.value) }, o.text)));
  byId('rescue-calls').value = String(state.search.callMinutes);
  byId('rescue-home').hidden = !state.home.open;
  byId('rescue-dialog').showModal();
  byId('rescue-calls').focus();
}
const callTimes = () => [...new Set([...CALL_TIMES, state.search.callMinutes])].sort((a, b) => a - b).map(m => ({ value: m, text: 'Every ' + (m === 60 ? 'hour' : m + ' minutes') }));
async function startRescue(event) {
  event.preventDefault();
  const note = byId('rescue-note'), open = byId('rescue-form').elements['rescue-open'].value === 'yes', minutes = Number(byId('rescue-calls').value), mine = signedIn;
  byId('rescue-go').disabled = true;
  // Closed before anything else changes; opened only once all the rest is done.
  let code = !open && !state.settings.positionsAdminsOnly && !await saveSettings({ positionsAdminsOnly: true }) ? 'not_saved' : null;
  code ??= minutes === state.search.callMinutes ? null : await searchCall('calls', { minutes });
  code ??= await homeCall('setup', { setup: 'rescue', people: null, evening: null, open: false });
  if (!code && open && state.settings.positionsAdminsOnly && !await saveSettings({ positionsAdminsOnly: false })) code = 'not_open';
  byId('rescue-go').disabled = false;
  if (code === 'signed_out' || mine !== signedIn) return;
  if (code && code !== 'not_open') { note.textContent = searchWhy(code); return; }
  byId('rescue-dialog').close();
  notice(code ? 'The setup is changed, but people still show only after signing in. Change that under Server, Access.' : '', Boolean(code));
  showTab('board');
  render();
}

// ---- start, and after signing out ----

function startRescuePage() {
  for (const [form, run] of [['start-form', startSearch], ['search-form', writeLog], ['note-form', sendNote], ['arrive-form', arrive], ['team-form', sendTeam], ['rescue-form', startRescue]]) byId(form).addEventListener('submit', run);
  byId('note-dialog').addEventListener('close', () => { if (!byId('note-dialog').open) noteFor = null; }); // it may be open again by now
  // Their name goes in by itself; it can be changed.
  byId('arrive-radio').addEventListener('change', () => { const p = everyone().find(x => x.member === byId('arrive-radio').value); if (p && !byId('arrive-name').value.trim()) byId('arrive-name').value = p.name; });
}

// Nothing about who searches, or their phone numbers, stays in the page.
function clearSearch() {
  teamOpen = teamEdit = noteFor = null;
  searchKey = startKey = '';
  teamWho.clear();
  for (const form of ['start-form', 'search-form', 'note-form', 'arrive-form', 'team-form', 'rescue-form']) byId(form).reset();
  byId('arrive-radio').replaceChildren();
  byId('team-leader').replaceChildren();
  for (const box of ['note-title', 'note-body', 'note-why', 'arrive-note', 'arrive-done', 'team-title', 'team-note', 'rescue-note', 'record-title']) byId(box).textContent = '';
  for (const box of ['search-tools', 'search-lines', 'search-people', 'team-people', 'rescue-calls-set']) put(box);
}
