'use strict';
// The quick demo: the same bar and buttons as on the admin screen, with made-up people. It knows nothing of the server
// and the browser does not let it connect (demo.html). The admin screen closes it when a real call comes.
const byId = id => document.getElementById(id);
function el(tag, options = {}, ...children) {
  const { data, on, ...rest } = options, node = Object.assign(document.createElement(tag), rest);
  for (const [key, value] of Object.entries(data ?? {})) node.setAttribute('data-' + key, value);
  if (on) node.addEventListener('click', on);
  node.append(...children.filter(c => c !== null && c !== undefined));
  return node;
}
function icon(name) { // eslint-disable-line no-unused-vars -- calls.js draws with it
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  svg.setAttribute('class', 'ic');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
const clock = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const STEPS = [
  ['Somebody needs assistance', 'Megan pressed "Need assistance" on her phone. A red bar comes on top of every page, with who, where and when. On a real call it also sounds until somebody here answers.'],
  ['Answer with one press', 'Press "Help is on the way" in the bar. On a real call, Megan and the whole group get it as a message from the server.'],
  ['The bar turns green', 'Everyone who looks at this server now sees that help is coming. The call stays until you clear it. When you know that Megan is OK, press "Clear".'],
  ['Quick messages', 'One press sends one to the group. "Need assistance" is always first and sets off the alarm on everyone\'s phone. Here you can press any of them safely.'],
  ['Before a group heads out', 'Press "Ready check". Everyone is asked if they are ready, and you see who answered and when.'],
  ['That was it', 'You find this demo again under Server, Messages. There you can also change the quick messages.'],
];
let step = 0, answers = [], cleared = false, lines = [], ready = null, timers = [];

function go(to) {
  for (const timer of timers) clearTimeout(timer);
  timers = [];
  step = to;
  answers = to === 2 ? [{ from: null, text: ANSWERS[1], at: clock(), current: true }] : [];
  cleared = to > 2;
  ready = null;
  lines = [{ who: 'Luke', text: 'Camp is set by the two pines' }, { who: 'Megan', text: NEED }, ...(to > 1 ? [{ text: ANSWERS[1] }] : []), ...(to > 2 ? [{ who: 'Megan', text: "I'm OK" }] : [])];
  draw();
  byId('title').tabIndex = -1;
  byId('title').focus();
}
function send(text) { lines.push({ text }); draw(); byId('lines').scrollTop = 1e6; }
function answer(text) {
  lines.push({ text });
  if (ANSWERS.indexOf(text) < 2) { answers = [{ from: null, text, at: clock(), current: true }]; step = 2; } else answers = [...answers, { from: null, text, at: clock(), current: true }];
  draw();
}
function check() {
  for (const timer of timers) clearTimeout(timer);
  lines.push({ text: "Ready check: are you ready to go? If so, answer: I'm ready" });
  ready = [{ name: 'Luke' }, { name: 'Megan' }, { name: 'Owen' }];
  timers = [0, 1].map(i => setTimeout(() => { ready[i].at = clock(); lines.push({ who: ready[i].name, text: "I'm ready" }); draw(); }, 1200 * (i + 1)));
  draw();
}

function draw() {
  const calling = !cleared;
  byId('bars').replaceChildren(...(calling ? [callBar({ id: 1, count: 1, name: 'Megan', where: 'In Practice group at ' + clock() + ', just now. Last place 2 min ago: 0.6 mi NE.', help: step > 1 ? 'coming' : null, answers, stuck: '' },
    { open: step === 1 || step === 0, show: () => {}, answer, clear: step > 1 ? () => go(3) : null })] : []));
  if (step > 1) byId('bars').querySelector('[data-key^=alarm-answer]')?.remove();
  byId('lines').replaceChildren(...lines.map(l => el('li', { className: [l.who ? '' : 'me', l.text === NEED ? 'urgent' : ''].join(' ').trim() }, l.who ? el('i', { className: 'av g0' }, l.who[0]) : null,
    el('div', {}, el('header', {}, el('b', {}, l.who ?? 'Server')), el('p', {}, l.text), l.who ? null : el('small', {}, 'Practice: not sent')))));
  byId('lines').scrollTop = 1e6;
  byId('quick').hidden = step < 3;
  if (step >= 3) quickRow(byId('quick'), ["I'm OK", 'Stopping here', 'On my way', 'Please check in'], { need: () => send(NEED), send, edit: () => {}, more: () => el('button', { type: 'button', className: 'chip-more', hidden: true }) });
  byId('quick').querySelector('.ed')?.remove();
  byId('ready').hidden = step < 4;
  byId('panel').replaceChildren(...(ready ? [readyPanel({ title: 'Ready check: ' + ready.filter(p => p.at).length + ' of 3 ready', small: 'Asked just now.',
    people: ready.map(p => ({ name: p.name, initials: p.name[0], ready: p.at, out: p.name === 'Owen', text: p.at ? 'Ready, ' + p.at : p.name === 'Owen' ? 'Not reached yet: not connected' : 'No answer yet' })) })] : []));
  for (const node of document.querySelectorAll('.pointme')) node.classList.remove('pointme');
  const point = step === 1 ? '[data-key^=answer1]' : step === 2 ? '[data-key^=alarm-clear]' : step === 3 ? '.na' : step === 4 && !ready ? '#ready' : null;
  if (point) document.querySelector(point)?.classList.add('pointme');
  byId('count').textContent = 'Step ' + (step + 1) + ' of ' + STEPS.length;
  byId('title').textContent = STEPS[step][0];
  byId('text').textContent = STEPS[step][1];
  byId('steps').replaceChildren(...STEPS.map(([title], i) => el('li', { className: i === step ? 'now' : i < step ? 'ok' : '' }, el('span', {}, i < step ? '\u2713' : String(i + 1)), title)));
  byId('back').disabled = step === 0;
  byId('next').textContent = step === STEPS.length - 1 ? 'Done' : 'Next';
}
const leave = () => window.parent.postMessage('leave', location.origin);
if (window.top === window) document.body.replaceChildren(el('p', { className: 'signin' }, 'The quick demo opens from the admin screen, under Server. ', el('a', { href: '/admin.html' }, 'Open the admin screen')));
else {
  byId('leave').addEventListener('click', leave);
  byId('ready').addEventListener('click', check);
  byId('back').addEventListener('click', () => go(step - 1));
  byId('next').addEventListener('click', () => step === STEPS.length - 1 ? leave() : go(step + 1));
  document.addEventListener('keydown', event => { if (event.key === 'Escape') leave(); });
  new ResizeObserver(() => fitQuick(byId('quick'))).observe(byId('quick'));
  go(0);
}
