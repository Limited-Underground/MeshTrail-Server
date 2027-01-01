'use strict';
// The bars at the top of the open pages: that someone needs assistance, and that places are old. The
// server tells these pages only that, not which group or Gateway, and who only on the map, for someone it shows anyway. The admin screen has its own
// bars, with the names, and uses these while nobody is signed in.
// data: an answer of /api/live/v1/positions, or null when the server did not answer.
const openBars = {answeredAt: null, failed: 0, last: null, links: true, marks: false};
function barTime(utc) {
  const at = new Date(utc), today = new Date().toDateString() === at.toDateString();
  return at.toLocaleString([], {...(today ? {} : {month: 'short', day: 'numeric'}), hour: 'numeric', minute: '2-digit'});
}
function barTexts(data) {
  const {answeredAt, failed, last} = openBars, bars = [], radio = data?.radio;
  // While the server is silent the call for assistance stays: nobody has said that they have it.
  const help = (data ?? last)?.help;
  // Only that help comes. Who answered and what they wrote is for signed-in admins.
  if ((data ?? last)?.assistance && help) bars.push(['help calm', 'Someone needs assistance', help === 'coming' ? 'Help is on the way.' : 'Somebody is taking care of it.']);
  else if ((data ?? last)?.assistance) bars.push(['help', 'Someone needs assistance', (data ?? last).people?.some(p => p.assistance) && openBars.marks ? 'Shown in red on this page.' + (openBars.links ? ' Sign in to see every call and to answer.' : '')
    : openBars.links ? 'Sign in to see who and where.' : '']);
  if (!data) { if (failed > 1 && answeredAt) bars.push(['old', 'This page lost the server at ' + barTime(answeredAt), 'Places are old.']); }
  else if (radio?.lostUtc) bars.push(['old', radio.sinceStart ? 'No radio since the server started at ' + barTime(radio.lostUtc) : 'No radio since ' + barTime(radio.lostUtc), 'Places are old, and no messages come in.']);
  else if (radio?.partUtc) bars.push(['old', 'Part of the radio has been off since ' + barTime(radio.partUtc), 'Some places are old.']);
  return bars;
}
// marks: this page shows in red who needs assistance, where it may.
function showBars(data, marks = false) {
  const box = document.getElementById('bars');
  if (!box) return;
  if (data) Object.assign(openBars, {marks, answeredAt: Date.now(), failed: 0, last: data}); else openBars.failed++;
  const bars = barTexts(data), key = JSON.stringify(bars);
  if (box.getAttribute('data-now') === key) return; // the same: it is not read out again
  box.setAttribute('data-now', key);
  box.replaceChildren(...bars.map(([kind, title, more]) => {
    const bar = document.createElement('p'), strong = document.createElement('b');
    bar.className = 'bar ' + kind;
    bar.setAttribute('role', 'alert');
    strong.textContent = title + '.';
    bar.append(strong, more ? ' ' + more : '');
    return bar;
  }));
}
