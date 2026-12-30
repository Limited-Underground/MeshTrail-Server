'use strict';
// Setting up a device for the encrypted pages: get the server's certificate, compare it, add it, open the secure page.
// This page itself is not encrypted yet, so it never shows the check code: somebody who changed the certificate
// could change that too.
const byId = id => document.getElementById(id);
const el = (tag, props, ...inside) => { const n = Object.assign(document.createElement(tag), props); n.append(...inside.filter(x => x != null)); return n; };
// *word*: the name of something to press or look for.
const text = line => line.split('*').map((part, i) => i % 2 ? el('b', {}, part) : part);
const list = (cls, lines) => el('ol', { className: cls }, ...lines.map(line => el('li', {}, ...text(line))));

const CODE = 'Compare it with the check code on the screen connected to the server. The code appears within 15 seconds of the download and stays for 30 minutes.';
const NO_SCREEN = 'A device that is already set up shows the same code under Server > Access. Without one, the installation guide says how to read it on the server. Never use a code from an unencrypted page, or one that somebody sends you.';
const WRONG = 'Not the same, or no code on that screen after a minute? Somebody may have swapped the file.';
const DEVICES = {
  windows: { name: 'Windows',
    check: ['Open the downloaded file. Don\'t install it yet.', 'On the *Details* tab, scroll down and press *Thumbprint*.', 'Its first 20 characters must be the same as the *Windows* code. Capital letters and spaces don\'t matter.'],
    wrong: ' Close it and delete it.',
    add: ['On the *General* tab, press *Install Certificate*.', 'Choose *Current User*, then *Next*.', 'Choose *Place all certificates in the following store*, press *Browse* and pick *Trusted Root Certification Authorities*.', 'Press *Next* and *Finish*. Windows asks if you are sure: press *Yes*.', 'Close the browser and open it again.'],
    remove: ['Press Start, type *Manage user certificates* and open it.', 'Open *Trusted Root Certification Authorities*, then *Certificates*.', 'Right-click *MeshTrail Server* and press *Delete*.'] },
  android: { name: 'Android', addFirst: true,
    add: ['Use Chrome for these pages. Firefox on Android doesn\'t use certificates you add.', 'Open the phone\'s *Settings* and search for *CA certificate*.', 'Android warns that others could watch your traffic, as it does for every certificate of this kind. Press *Install anyway*.', 'Unlock the phone, then pick *meshtrail-server.crt* under Downloads.', 'A phone without a screen lock asks you to set one first.'],
    check: ['Android shows the details only after adding, so compare now, before you open anything else.', 'In *Settings*, search for *Trusted credentials*. On a Samsung it is *View security certificates*.', 'Under *User*, press *MeshTrail Server* and look for the *SHA-256 fingerprint*.', 'Its first 20 characters must be the same as the *Phone or Mac* code. Colons don\'t matter.'],
    wrong: ' Remove it at once, on the same page.',
    remove: ['In *Settings*, search for *Trusted credentials*. On a Samsung it is *View security certificates*.', 'Under *User*, press *MeshTrail Server*.', 'Scroll down and press *Uninstall* or *Remove*.'] },
  iphone: { name: 'iPhone or iPad',
    check: ['Use Safari. When it asks to download a profile, press *Allow*.', 'Open *Settings* and press *Profile Downloaded*. Don\'t press *Install* yet.', 'Press *More Details*, then *MeshTrail Server*, and scroll down to the *SHA-256* fingerprint.', 'Its first 20 characters must be the same as the *Phone or Mac* code. Spaces don\'t matter.'],
    wrong: ' Press Remove Downloaded Profile.',
    add: ['Go back and press *Install*.', 'In *Settings*, go to *General*, *About*, *Certificate Trust Settings* and switch on *MeshTrail Server*.'],
    remove: ['Open *Settings*, *General*, *VPN & Device Management*.', 'Press *MeshTrail Server*, then *Remove Profile*.'] },
  mac: { name: 'Mac',
    check: ['Open the downloaded file. The Mac puts it in *Keychain Access*, but doesn\'t trust it yet.', 'Double-click *MeshTrail Server* there and scroll down to the *SHA-256* fingerprint.', 'Its first 20 characters must be the same as the *Phone or Mac* code. Spaces don\'t matter.'],
    wrong: ' Delete it there.',
    add: ['In the same window, open *Trust*.', 'Next to *When using this certificate*, choose *Always Trust*.', 'Close the window and enter your password.'],
    remove: ['Open *Keychain Access* and search for *MeshTrail Server*.', 'Right-click it and press *Delete*.'] },
};

const agent = navigator.userAgent;
let device = /Android/.test(agent) ? 'android' : /iPhone|iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1) ? 'iphone' : /Macintosh/.test(agent) ? 'mac' : 'windows';
const OTHER = /Linux|CrOS/.test(agent) && device === 'windows';
let secure = null;

const secureHost = () => secure.addresses.includes(location.hostname) ? location.hostname : secure.addresses[0];
const securePage = () => 'https://' + secureHost() + (secure.port === 443 ? '' : ':' + secure.port) + '/admin.html';

function draw() {
  const d = DEVICES[device], ready = secure?.ready === true;
  byId('which').replaceChildren(...Object.entries(DEVICES).map(([key, { name }]) => {
    const button = el('button', { type: 'button', className: 'btn sm', onclick: () => { device = key; draw(); byId('which').querySelector('[aria-pressed=true]').focus(); } }, name);
    button.setAttribute('aria-pressed', String(key === device));
    return button;
  }));
  const step = (title, ...inside) => el('li', {}, el('div', {}, el('h2', {}, title), ...inside));
  // An iPhone offers to install it only when it is opened and not saved as a file.
  const get = el('a', { className: 'btn pri', id: 'get' }, 'Download');
  if (ready) get.href = '/api/web/v1/certificate'; else get.setAttribute('aria-disabled', 'true');
  if (device !== 'iphone') get.download = 'meshtrail-server.crt';
  const open = el('a', { className: 'btn pri', id: 'open' }, 'Open the secure page');
  if (ready) open.href = securePage(); else open.setAttribute('aria-disabled', 'true');
  const check = step("Check that it's from your server", el('p', { className: 'mut' }, 'This page isn\'t encrypted, so somebody on this Wi-Fi could swap the file. ' + CODE), el('details', {}, el('summary', {}, 'No screen on the server?'), el('p', {}, NO_SCREEN)), list('how', d.check), el('p', { className: 'warn' }, WRONG + d.wrong));
  const add = step('Add it to this device', list('how', d.add));
  byId('steps').replaceChildren(
    step("Download the server's certificate", el('p', { className: 'mut' }, 'With it, this device knows your server and can encrypt what it sends.'), get),
    ...(d.addFirst ? [add, check] : [check, add]),
    step('Open the secure page', el('p', { className: 'mut' }, 'If the browser still warns you, a step isn\'t finished. Go back instead of clicking past the warning.'), open));
  byId('remove').replaceChildren(...d.remove.map(line => el('li', {}, ...text(line))));
}

async function read() {
  try {
    const response = await fetch('/api/web/v1/secure', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(8000) });
    secure = response.ok ? await response.json() : null;
  } catch { secure = null; }
  byId('ready').textContent = OTHER ? 'There are no steps for this kind of device here. The installation guide has them.' : !secure ? 'The server did not answer. Trying again.' : !secure.ready ? "The server's encrypted pages aren't ready yet. Trying again." : '';
  draw();
  if (!secure?.ready) setTimeout(read, 5000);
}
draw();
void read();
