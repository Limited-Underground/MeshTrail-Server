'use strict';
// What the admin screen and the quick demo draw the same way: the bar of a call for assistance with its ready-made
// answers, and the quick messages. Nothing here talks to the server: what a press does is given by the page.
// Words that are also in the phone app are the same there.
const NEED = 'Need assistance';
// How long that button has to be held before it sends; 0: one press. The same everywhere, so change it only here.
let needHoldMs = 0;
// As in Alarms.cs. The first two say that somebody comes.
const ANSWERS = ['On my way', 'Help is on the way', 'I got your message', 'Where are you?'];

function needButton(run, off = false) {
  const button = el('button', { type: 'button', className: 'na', disabled: off, data: { key: 'need' } }, NEED);
  let timer = 0;
  const stop = () => { clearTimeout(timer); timer = 0; button.classList.remove('held'); };
  const begin = () => {
    if (!needHoldMs || timer) return;
    button.style.setProperty('--hold', needHoldMs + 'ms');
    button.classList.add('held');
    timer = setTimeout(() => { stop(); if (button.isConnected && !button.disabled) run(); }, needHoldMs);
  };
  if (needHoldMs) button.title = 'Hold it to send';
  button.addEventListener('click', () => { if (!needHoldMs) run(); });
  button.addEventListener('pointerdown', begin);
  button.addEventListener('keydown', event => { if (needHoldMs && [' ', 'Enter'].includes(event.key)) { event.preventDefault(); begin(); } });
  for (const end of ['pointerup', 'pointerleave', 'pointercancel', 'keyup', 'blur']) button.addEventListener(end, stop);
  return button;
}

// "Need assistance" and "Edit" are always whole. What does not fit in three lines goes under "More", so nothing is cut
// off and nothing scrolls. more(texts): the button that opens the rest.
function quickRow(box, texts, { off = false, needOff = off, need, send, more, edit }) {
  const chips = texts.map(text => el('button', { type: 'button', className: 'chip', disabled: off, data: { key: 'quick ' + text }, on: () => send(text) }, text));
  const rest = more(() => chips.filter(c => c.hidden).map(c => c.textContent));
  box.replaceChildren(needButton(need, needOff), ...chips, rest, el('button', { type: 'button', className: 'ed', data: { key: 'quick-edit' }, on: edit }, 'Edit'));
  fitQuick(box);
}
function fitQuick(box) {
  if (!box.offsetParent || !box.firstElementChild) return;
  const chips = [...box.querySelectorAll('.chip')], rest = box.querySelector('.chip-more');
  const lines = () => { let count = 0, end = -1; for (const n of box.children) if (n.offsetParent) { if (n.offsetTop >= end) count++; end = Math.max(end, n.offsetTop + n.offsetHeight); } return count; };
  for (const chip of chips) chip.hidden = false;
  rest.hidden = true;
  for (let i = chips.length - 1; i >= 0 && lines() > 3; i--) { chips[i].hidden = true; rest.hidden = false; }
}

// call: { id, count, name, where, help, answers, old: what it said at the last place, stuck: why nothing can be sent }.
// act: what the buttons do, and "open": whether the answers show. what is missing there has no button.
function callBar(call, act) {
  const calm = Boolean(call.help), coming = call.answers.findLast(a => !a.from && a.current && ANSWERS.indexOf(a.text) >= 0 && ANSWERS.indexOf(a.text) < 2);
  const button = (key, text, run, cls = '', off = act.off) => el('button', { type: 'button', className: 'btn ' + cls, disabled: Boolean(off), data: { key: key + '-' + call.id, asked: call.count }, on: run }, text);
  const title = call.help === 'coming' ? (coming?.text === ANSWERS[0] ? 'Server is on the way to ' : 'Help is on the way to ') + call.name : call.name + ' needs assistance';
  const open = act.open && !call.stuck, clear = act.clear ? button('alarm-clear', 'Clear', act.clear) : null;
  return el('div', { className: 'bar help u' + (calm ? ' calm' : '') }, icon(calm ? 'check' : 'warn'),
    el('div', {}, el('b', {}, title), el('small', {}, call.where),
      ...call.answers.slice(-3).map(a => el('span', { className: 'says' }, el('strong', {}, (a.from ?? 'Server') + ': '), a.text === 'taken' ? 'Taking care of it. Nothing was sent.' : a.text, el('small', {}, ' ' + [a.at, a.arrived, a.caller ? 'May be from before the call: ask before you clear it' : ''].filter(Boolean).join('. ')))),
      call.stuck ? el('span', { className: 'says stuck' }, call.stuck) : null),
    el('div', { className: 'row' }, open || call.stuck ? null : button('alarm-answer', 'Answer', act.show, calm ? '' : 'yes', false),
      open ? null : clear, act.map ? button('alarm-map', 'Show on map', act.map, '', false) : null, act.chat ? button('alarm-chat', act.chatName, act.chat, '', false) : null),
    open ? el('div', { className: 'ans' }, ...ANSWERS.map((text, i) => button('answer' + i, text, () => act.answer(text), i ? '' : 'yes')), el('span', { className: 'sep' }), clear)
      : call.stuck && !calm ? el('div', { className: 'ans' }, button('alarm-taken', "I've got this", act.taken, 'yes')) : null);
}

// "Ready check": who answered and when.
function readyPanel({ title, small, people }, ...buttons) {
  return el('section', { className: 'rdy' }, el('header', {}, el('div', {}, el('b', {}, title), el('small', {}, small)), ...buttons),
    el('ul', {}, ...people.map(p => el('li', {}, el('i', { className: 'av none' }, p.initials), el('div', {}, el('b', {}, p.name), el('small', { className: p.ready ? 'yes' : p.out ? 'no' : '' }, p.text))))));
}
