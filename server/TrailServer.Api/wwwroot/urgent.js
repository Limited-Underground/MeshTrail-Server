'use strict';
// Admin screen: answering a call for assistance, the quick messages and their list, "Ready check", and the quick demo.
// Drawn with calls.js. The server keeps all of it; here is only what is open on this device.
let answering = null, allCalls = false; // the call whose answers show, and whether each of several has its own bar
let quickEdit = null;                   // the quick message that is being changed, by its text
let pinned = null, lastOpen = null, movedAt = 0; // the call that opened by itself, the one that was open last, and when another took its place
const answeringNow = new Set();         // calls with an answer on its way; anything else being sent does not hold one up
let demoOpen = false, demoCalls = new Set();
const DEMO_SEEN = 'meshtrail-demo-offered';

// ---- a call for assistance ----

const NO_SEND = 'Nothing can be sent: the Gateway is not connected. Reach them another way.';
const canPrivate = member => state.gateways.some(g => g.connected) && direct.people.some(p => p.member === member && !p.why);
// Where an answer goes: to the group they asked in, or to them alone.
const wayTo = a => { const found = !a.onlyPrivate && reachable().find(g => g.id === a.group); return found ? { gateway: found.g.name } : canPrivate(a.member) ? { gateway: '' } : null; };
const isAnswered = a => a.answers.some(x => !x.from && x.current && x.sent);

function drawCall(a, open) {
  const position = positionOf(a.member), where = position && whereIs(a.member), group = groupNames.get(a.group), team = teamHelp(a.member), way = wayTo(a);
  const place = !position ? 'No place known.' : 'Last place ' + positionAge(position) + (where.metres === undefined ? '' : ': ' + where.text) + '.';
  const arrived = x => !x ? '' : x.state ? { queued: 'Not sent yet', sending: 'Not arrived yet', delivered: 'Delivered', failed: 'It was not sent' }[x.state] ?? 'May not have arrived' : 'Delivered to ' + x.delivered + ' of ' + x.total;
  return callBar({ id: a.id, count: a.count, name: a.name, help: a.help,
    where: [a.onlyPrivate ? 'In a private message' : group ? 'In ' + group : 'In a group', ' at ' + clockAndDay(a.lastAtUtc) + ', ' + ago(a.lastAtUtc), a.count > 1 ? ', asked ' + a.count + ' times since ' + clockAndDay(a.atUtc) : '', '. ', place, team ? ' ' + team + '.' : ''].join(''),
    // What was answered before they asked again is no answer to this.
    answers: a.answers.filter(x => x.current).map(x => ({ ...x, current: x.sent, at: clockAndDay(x.atUtc), arrived: arrived(x.arrived) })),
    stuck: way ? '' : state.gateways.some(g => g.connected) ? 'Nothing can be sent to them from here now. Reach them another way.' : NO_SEND,
  }, {
    open, off: answeringNow.has(a.id), show: () => { answering = lastOpen = a.id; renderBars(); byKey(byId('bars'), 'answer0-' + a.id)?.focus(); },
    answer: text => { if (performance.now() - movedAt > 700) void answerCall(a, text); }, taken: () => void answerCall(a, 'taken'), clear: () => void clearCall(a),
    map: position ? () => showOnMap(a.member) : null,
    chatName: offersPrivate(a.member) ? 'Message' : 'Message group', chat: offersPrivate(a.member) ? () => messagePerson(a.member) : reachable().some(g => g.id === a.group) ? () => openFeed(a.group) : null,
  });
}

// Up to two have a bar each, and the first without an answer is open. From three on there is one bar for all of them.
function callBars() {
  const calls = openAlarms().toSorted((a, b) => Number(Boolean(a.help)) - Number(Boolean(b.help))), waiting = calls.filter(a => !a.help);
  if (!calls.some(a => a.id === answering)) answering = null;
  const many = calls.length > 2;
  if (!many) allCalls = false;
  // The one that is open stays open when another comes, so the buttons are not suddenly somebody else's.
  if (many || !waiting.some(a => a.id === pinned)) pinned = many ? null : waiting[0]?.id ?? null;
  const shown = answering ?? pinned;
  if (lastOpen !== null && shown !== null && lastOpen !== shown) movedAt = performance.now();
  lastOpen = shown;
  const each = calls.map(a => drawCall(a, a.id === shown));
  if (!many) return each;
  const names = [...new Set(calls.map(a => a.name))], first = waiting.toSorted((a, b) => Date.parse(a.atUtc) - Date.parse(b.atUtc))[0];
  const all = el('div', { className: 'bar help u sum' + (waiting.length ? '' : ' calm') }, icon(waiting.length ? 'warn' : 'check'), el('div', {}, el('b', {}, calls.length + ' people need assistance'),
    el('small', {}, names.slice(0, -1).join(', ') + ' and ' + names.at(-1) + '. ' + (first ? waiting.length + ' without help on the way, first at ' + clockAndDay(first.atUtc) + '.' : calls.every(a => a.help === 'coming') ? 'Help is on the way to all of them.' : 'Somebody here is taking care of each of them.'))),
  el('div', { className: 'row' }, el('button', { type: 'button', className: 'btn' + (allCalls ? '' : ' yes'), data: { key: 'calls-all' }, on: () => { allCalls = !allCalls; if (!allCalls) answering = null; renderBars(); } }, allCalls ? 'Show fewer' : 'Show all')));
  return [all, ...(allCalls ? each : [])];
}

// A button that was pressed is redrawn or gone afterwards; the keyboard stays there, or at the first of the others.
function holdFocus(box) {
  const key = box.contains(document.activeElement) ? document.activeElement.getAttribute('data-key') : null;
  return (...others) => {
    if (key === null || (document.activeElement && document.activeElement !== document.body)) return;
    [key, ...others].map(k => byKey(box, k)).find(b => b?.offsetParent && !b.disabled)?.focus();
  };
}

async function answerCall(a, text) {
  if (answeringNow.has(a.id)) return;
  const focus = holdFocus(byId('bars'));
  answeringNow.add(a.id);
  const mine = signedIn, way = wayTo(a);
  notice('');
  render();
  let answer;
  try { answer = await call('alarms/answer', { method: 'POST', wait: 90000, body: { id: a.id, count: a.count, text, key: textKey(), gateway: way?.gateway ?? '' } }); }
  catch (error) { answer = { ok: false, code: error.status === 401 ? 'signed_out' : 'no_server' }; }
  answeringNow.delete(a.id);
  if (mine !== signedIn) return;
  if (answer.code === 'signed_out') return showSignIn();
  if (answer.ok) {
    if (answering === a.id) answering = null;
    if (!answer.sent) notice('The Gateway has not taken your answer yet. It goes out as soon as it can. Until then the call stays as it is.', true);
  }
  else notice({ asked_again: 'They asked again just now. Look at the call once more and answer it again.', cleared: 'This call was cleared already.', same_now: 'The same answer is being sent from another screen right now.',
    sent_asked_again: 'Your answer was sent, but ' + a.name + ' asked again in the meantime. Answer once more.', sent_cleared: 'Your answer was sent. Somebody else cleared the call in the meantime.',
    private: answer.why === 'full' ? 'Too many messages are already waiting for ' + a.name + '. Your answer was not sent.' : 'Your answer was not sent. ' + whyNotPrivate(answer.why, a.name),
    uncertain: 'The Gateway did not confirm your answer, so they may not have got it. Check the messages before you answer again.',
    no_server: 'The server did not answer, so your answer may or may not have gone out. Check the messages before you press again.' }[answer.code] ?? 'Your answer was not sent. ' + why(answer.code, 'group.send'), true);
  await refresh();
  focus('alarm-answer-' + a.id, 'calls-all');
  void readDirect();
}

async function clearCall(a) {
  if (await confirmed('Clear ' + a.name + "'s call?", 'Do this only when you know that ' + a.name + ' is OK. The call goes away on every screen of this server. Phones are not told, and the message stays in the chat.', 'Clear')) await confirmAlarm(a.id, a.count);
}

// ---- the quick messages ----

const textKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
// Until somebody changes the list, it begins with those for what the server is used for.
const quickTexts = () => state.quick.texts ?? [...(isFamily() ? HOME_QUICK : isRescue() ? RESCUE_QUICK : []), ...state.quick.builtIn];
function renderQuick(c, stop) {
  const none = Boolean(c.member && !privateChat), off = running || none, needOff = needing || none, texts = stop ? null : quickTexts(), key = JSON.stringify([texts, off, needOff, needHoldMs]);
  c.quick.hidden = Boolean(stop);
  if (c.quickNow === key) return;
  const focus = c.quick.contains(document.activeElement) ? document.activeElement.getAttribute('data-key') : null;
  c.quickNow = key;
  if (stop) return void c.quick.replaceChildren();
  quickRow(c.quick, texts, { off, needOff, need: () => void sendText(c, NEED), send: text => void sendText(c, text), edit: openQuick,
    more: rest => menuButton({ key: 'quick-more-' + c.key, label: 'More quick messages', cls: 'chip-more', items: () => rest().map(text => ({ text, off: running, run: () => void sendText(c, text) })) }, 'More', icon('down')) });
  if (focus) byKey(c.quick, focus)?.focus();
}

function openQuick() {
  quickEdit = null;
  byId('quick-note').textContent = '';
  byId('quick-new').value = '';
  renderQuickList();
  byId('quick-dialog').showModal();
}
function renderQuickList() {
  const version = state.quick.version, texts = quickTexts(), own = texts.filter(t => !state.quick.builtIn.includes(t)).length;
  const small = (sign, label, text, run, off = false) => { const b = el('button', { type: 'button', className: 'ib', title: label, disabled: off, data: { key: label + ' ' + text }, on: run }, sign); b.setAttribute('aria-label', label + ': ' + text); return b; };
  const change = (text, next, ...then) => void saveQuick(texts.flatMap(t => t === text ? next : [t]), version, ...then);
  put('quick-list', el('li', {}, el('span', {}, el('b', {}, NEED), el('small', {}, "Always first, and always an alarm. It can't be changed, moved or switched off.")), el('span', { className: 'na' }, 'Urgent')),
    ...texts.map((text, i) => {
      if (text === quickEdit) {
        const box = el('input', { autocomplete: 'off', data: { key: 'quick-box' } });
        box.setAttribute('value', text);
        box.setAttribute('aria-label', 'Change: ' + text);
        const done = () => { const next = box.value.trim(); quickEdit = null; if (next && next !== text) change(text, [next], 'Edit ' + next); else { renderQuickList(); byKey(byId('quick-list'), 'Edit ' + text)?.focus(); } };
        box.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); done(); } else if (event.key === 'Escape') { event.preventDefault(); quickEdit = null; renderQuickList(); byKey(byId('quick-list'), 'Edit ' + text)?.focus(); } });
        return el('li', {}, box, el('button', { type: 'button', className: 'btn pri', data: { key: 'quick-done' }, on: done }, 'Save'));
      }
      return el('li', {}, el('span', {}, text), small('\u2191', 'Move up', text, () => void saveQuick(texts.toSpliced(i - 1, 2, text, texts[i - 1]), version, 'Move up ' + text, 'Edit ' + text), i === 0),
        small('\u270e', 'Edit', text, () => { quickEdit = text; renderQuickList(); byKey(byId('quick-list'), 'quick-box').select(); }), small('\u2715', 'Remove', text, () => change(text, [], 'Remove ' + (texts[i + 1] ?? texts[i - 1]))));
    }));
  byId('quick-count').textContent = own + ' of ' + state.quick.maximumOwn + ' own messages. Up to ' + state.limits.textBytes + ' characters; accented letters and emoji take more than one.';
  byId('quick-add').disabled = own >= state.quick.maximumOwn;
}
// version: of the list that was changed. then: what the keyboard goes to afterwards.
async function saveQuick(texts, version = state.quick.version, ...then) {
  const mine = signedIn, note = byId('quick-note');
  let answer;
  note.textContent = '';
  if (texts.some(t => bytes(t) > state.limits.textBytes)) { note.textContent = 'That is too long for one radio message. Shorten it.'; renderQuickList(); return false; }
  try { answer = await call('quick', { method: 'POST', body: { version, texts } }); }
  catch (error) { answer = { ok: false, code: error.status === 401 ? 'signed_out' : 'no_server' }; }
  if (mine !== signedIn) return false;
  if (answer.code === 'signed_out') { showSignIn(); return false; }
  note.textContent = answer.ok ? '' : { changed: 'Somebody else changed the list just now. Here it is; make your change again.', twice: 'That one is in the list already.', full: 'There is no room for more. Remove one first.',
    need_is_first: '"Need assistance" is there already, always first.', not_saved: 'The server could not save this. Check that its disk is not full.' }[answer.code] ?? 'The server did not answer. Look at the list before you try again.';
  await refresh();
  if (mine !== signedIn) return false;
  renderQuickList();
  if (then.length) (then.map(k => byKey(byId('quick-list'), k)).find(b => b && !b.disabled) ?? byId('quick-new')).focus();
  return answer.ok;
}
async function addQuick(event) {
  event.preventDefault();
  const text = byId('quick-new').value.trim();
  if (text && await saveQuick([...quickTexts(), text])) { byId('quick-new').value = ''; byId('quick-new').focus(); }
}

// ---- "Ready check" ----

const readyOf = group => state.ready.find(c => c.group === group.group);
function readyButton({ g, group }) {
  if (group.state !== 'active' || whyNotGroup({ g, group }) || !(group.members ?? []).some(m => !isGateway(group, m))) return null;
  return el('button', { type: 'button', className: 'btn', disabled: running, data: { key: 'ready-check', at: group.group }, on: async () => {
    if (await confirmed('Ask everyone in ' + group.name + ' if they are ready?', 'They get one message, and here you see who answers "I\'m ready" and when.' + (readyOf(group) ? ' The check that is open now is closed.' : ''), 'Start a ready check')) await askReady(g, group, 0);
  } }, 'Ready check');
}
async function askReady(g, group, id) {
  if (running) return;
  const focus = holdFocus(byId('group-notes'));
  running = true;
  const mine = signedIn;
  notice('Asking ' + group.name + '\u2026');
  const own = notices;
  render();
  let answer;
  try { answer = await call('ready/ask', { method: 'POST', wait: 90000, body: { id, gateway: g.name, group: group.group } }); }
  catch (error) { answer = { ok: false, code: error.status === 401 ? 'signed_out' : 'no_server' }; }
  running = false;
  if (mine !== signedIn) return;
  if (answer.code === 'signed_out') return showSignIn();
  noticeAfter(own, answer.ok ? '' : { nobody: 'Nobody else is in this group yet.', closed: 'This ready check was closed already.', starting: 'Somebody is asking this group right now.', uncertain: 'The Gateway did not confirm the question, so some may not have got it. Ask again if nobody answers.' }[answer.code] ?? why(answer.code, 'group.send'));
  await refresh();
  focus('ready-close');
}
async function closeReady(id) {
  const mine = signedIn;
  try { await call('ready/close', { method: 'POST', body: { id } }); }
  catch (error) { if (mine === signedIn) { if (error.status === 401) return showSignIn(); notice('The server did not answer. Try again.', true); } }
  if (mine === signedIn) await refresh();
}
function readyNote({ g, group }) {
  const check = readyOf(group);
  if (!check) return null;
  const ready = check.people.filter(p => p.readyUtc), all = check.people.length, left = id => !(group.members ?? []).some(m => m.member === id), away = id => (group.members ?? []).some(m => m.member === id && m.connected === false);
  const asked = state.sent.find(s => s.group === group.group && s.text.startsWith('Ready check:') && Date.parse(s.atUtc) >= Date.parse(check.askedUtc) - 1000);
  return readyPanel({ title: ready.length === all ? 'Ready check: everyone is ready' : 'Ready check: ' + ready.length + ' of ' + all + ' ready',
    small: 'Asked at ' + clockAndDay(check.askedUtc) + (check.againUtc ? ', again at ' + clockAndDay(check.againUtc) : '') + '.' + (asked?.delivered >= 0 && asked.total ? ' The question reached ' + asked.delivered + ' of ' + asked.total + '.' : ''),
    people: check.people.map(p => ({ name: p.name, initials: initials(p.name), ready: p.readyUtc, out: p.maybeUtc || left(p.member) || away(p.member),
      text: p.readyUtc ? 'Ready, ' + clockAndDay(p.readyUtc) : p.maybeUtc ? 'Wrote "I\'m ready", maybe before you asked' : left(p.member) ? 'Not in the group any more' : away(p.member) ? 'Not reached yet: not connected' : 'No answer yet' })) },
  ready.length < all && !whyNotGroup({ g, group }) ? el('button', { type: 'button', className: 'btn', disabled: running, data: { key: 'ready-again', at: check.id }, title: 'The question goes to the whole group once more', on: () => void askReady(g, group, check.id) }, 'Ask again') : null,
  el('button', { type: 'button', className: 'btn', data: { key: 'ready-close', at: check.id }, on: () => void closeReady(check.id) }, 'Close'));
}

// ---- the quick demo: a page of its own that cannot reach the server ----

function seenDemo() { try { localStorage.setItem(DEMO_SEEN, '1'); } catch { /* it is offered again */ } byId('offer').hidden = true; }
function renderOffer() {
  let seen = false;
  try { seen = localStorage.getItem(DEMO_SEEN) === '1'; } catch { seen = true; }
  byId('offer').hidden = seen || demoOpen || sounding().length > 0;
}
function openDemo() {
  if (demoOpen) return;
  if (sounding().length) return notice('Somebody needs attention now, so the quick demo has to wait.', true);
  seenDemo();
  demoOpen = true;
  demoCalls = new Set(openAlarms().map(alarmKey));
  const frame = el('iframe', { id: 'demo', title: 'Quick demo', src: '/demo.html' });
  frame.addEventListener('load', () => frame.contentWindow?.focus());
  byId('app').inert = true;
  document.body.append(frame);
}
function closeDemo(why = '') {
  if (!demoOpen) return;
  demoOpen = false;
  byId('demo').remove();
  byId('app').inert = false;
  (byId('demo-open').offsetParent ? byId('demo-open') : document.querySelector('.side [role=tab][aria-selected=true]'))?.focus();
  if (why) notice(why, true);
}
// A real call comes first: the demo goes away by itself.
function demoGivesWay() { if (demoOpen && (sounding().length || openAlarms().some(a => !demoCalls.has(alarmKey(a))))) closeDemo('The quick demo closed: this is a real call.'); }

function startUrgent() {
  byId('quick-open').addEventListener('click', openQuick);
  byId('quick-form').addEventListener('submit', event => void addQuick(event));
  byId('demo-open').addEventListener('click', openDemo);
  byId('offer-yes').addEventListener('click', openDemo);
  byId('offer-no').addEventListener('click', seenDemo);
  window.addEventListener('message', event => { if (demoOpen && event.source === byId('demo').contentWindow && event.data === 'leave') closeDemo(); });
}
