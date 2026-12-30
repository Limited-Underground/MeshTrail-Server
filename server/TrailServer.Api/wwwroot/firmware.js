// Server > Install firmware (a trial, docs/INSTALL-FIRMWARE.md): writes MeshTrail firmware to a Heltec V4.2 that is plugged into this computer.
// The browser talks to the board itself, through Espressif's esptool-js. The server only hands out the files.
'use strict';

const ESPTOOL = '/vendor/esptool-js-0.8.1.js', ESPRESSIF = 0x303a, ONLY = 'heltec-v4.2', BOARDS = { [ONLY]: 'V4.2', 'heltec-v4.3': 'V4.3' };
let shelf = null, shelfAt = -1e9, pickedFirmware = null, pickedModel = null, install = null, picking = false, listenMs = 8000;
const installing = () => picking || Boolean(install?.busy);
const firmwareNow = () => shelf?.firmware.find(f => f.id === pickedFirmware) ?? shelf?.firmware[0];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function readShelf() {
  shelfAt = performance.now();
  const during = signedIn;
  try { const now = await call('firmware'); if (during === signedIn) shelf = now; } catch { /* the next look asks again */ }
  if (state) renderFirmware();
}

// ---- the page ----

// A drawing of the back of the board, with only what matters: where the model is printed.
function boardDrawing(model) {
  const make = (tag, attributes, text) => { const node = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v); if (text) node.textContent = text; return node; };
  const svg = make('svg', { viewBox: '0 0 250 112', class: 'fwd', role: 'img', 'aria-label': 'Drawing of the back of the board. It says HTIT-WB32LAF ' + model });
  svg.append(make('rect', { x: 4, y: 14, width: 242, height: 84, rx: 7, class: 'pcb' }), make('rect', { x: 0, y: 42, width: 13, height: 28, rx: 3, class: 'usb' }));
  for (const y of [22, 90]) for (let i = 0; i < 18; i++) svg.append(make('circle', { cx: 28 + i * 12, cy: y, r: 2.6, class: 'pin' }));
  svg.append(make('rect', { x: 32, y: 39, width: 186, height: 34, rx: 4, class: 'ring' }), make('text', { x: 46, y: 61, class: 'print' }, 'HTIT-WB32LAF'), make('text', { x: 164, y: 61, class: 'print model' }, model));
  return svg;
}

function pick(name, value, now, change, ...inside) {
  const input = el('input', { type: 'radio', name, value, checked: value === now, disabled: installing(), data: { key: name + value } });
  input.addEventListener('change', () => { change(value); renderFirmware(); });
  return el('label', { className: 'fwo' + (value === now ? ' chosen' : '') }, input, ...inside);
}

const whyNoUsb = () => navigator.serial ? null
  : !isSecureContext ? ["This page can't reach a USB port from this address.", 'Browsers allow USB only on a secure page. On the computer the board is plugged into, open this page through a localhost address. The server\u2019s installation guide says how.']
    : ["This browser can't reach a USB port.", 'Open this page in Chrome or Edge on a computer. Phones, Safari and Firefox can\u2019t do it.'];

function firmwareWork() {
  if (!install) return null;
  const { busy, text, detail, part, bad, help, answer } = install;
  const meter = busy && !answer && el('div', { className: 'meter' + (part === null ? ' busy' : '') }, el('i'));
  if (meter) {
    if (part !== null) meter.firstChild.style.width = Math.floor(part * 100) + '%';
    for (const [name, value] of [['role', 'progressbar'], ['aria-label', text], ...(part === null ? [] : [['aria-valuemin', '0'], ['aria-valuemax', '100'], ['aria-valuenow', String(Math.floor(part * 100))]])]) meter.setAttribute(name, value);
  }
  return el('div', { className: 'mapw' + (busy ? '' : bad ? ' bad' : ' fine') }, el('p', {}, el('b', {}, text), detail ?? ''), meter || null,
    help?.length ? el('ol', { className: 'fwh' }, ...help.map(line => el('li', {}, line))) : null,
    answer ? el('div', { className: 'row' }, el('button', { type: 'button', className: 'btn', data: { key: 'fw-no' }, on: () => answer(false) }, 'Cancel'), el('button', { type: 'button', className: 'btn pri', data: { key: 'fw-yes' }, on: () => answer(true) }, 'Erase and install')) : null,
    busy && !answer ? el('small', {}, install.changed ? "Keep this page open and the cable plugged in until it's done." : 'Nothing has been changed on the board yet.') : null);
}

function renderFirmware() {
  if (byId('panel-firmware').hidden) return;
  if (!installing() && performance.now() - shelfAt > 20000) { void readShelf(); }
  put('fw-work', firmwareWork());
  if (install?.busy) { put('fw-body'); return; } // only the work, so that nothing else can be pressed meanwhile
  if (!shelf) { put('fw-body', el('p', { className: 'mut' }, 'Looking for firmware on this server\u2026')); return; }
  const now = firmwareNow(), usb = whyNoUsb();
  const damaged = shelf.unusable ? el('p', { className: 'mut' }, shelf.unusable === 1 ? "One more is on the server but isn't complete, so it isn't offered." : shelf.unusable + " more are on the server but aren't complete, so they aren't offered.") : null;
  if (!now) { put('fw-body', el('p', {}, 'There is no firmware on this server yet.'), damaged); return; }
  const wrong = pickedModel === 'unseen' ? "Don't install until you've seen the print. If a case or battery covers it, take that off first. The wrong firmware can leave the radio not working."
    : pickedModel && pickedModel !== now.board ? 'This firmware is not for ' + (BOARDS[pickedModel] ?? 'that board') + '. Its radio part is different, so nothing will be installed.' : null;
  const ready = pickedModel === ONLY && now.board === ONLY && !usb && !installing();
  put('fw-body',
    el('h3', {}, 'Firmware'),
    el('div', { className: 'fws' }, ...shelf.firmware.map(f => pick('firmware-', f.id, now.id, id => { pickedFirmware = id; pickedModel = null; },
      el('span', {}, el('b', {}, f.name), el('small', {}, 'Version ' + f.version + ' (' + f.build + ')' + (f.test ? ', test build' : '') + '. For Heltec ' + (BOARDS[f.board] ?? f.board) + ' only.'))))), damaged,
    el('h3', { id: 'fw-which' }, 'Which board do you have?'),
    el('p', {}, "Turn it over and read the small print on the back. This page can't tell V4.2 and V4.3 apart, so it has to come from you. The drawings show which print to look for, not the whole board."),
    el('div', { className: 'fws two' }, ...Object.entries(BOARDS).map(([id, model]) => pick('model-', id, pickedModel, v => { pickedModel = v; }, el('span', {}, el('b', {}, 'It says ' + model), boardDrawing(model)))),
      pick('model-', 'unseen', pickedModel, v => { pickedModel = v; }, el('span', {}, el('b', {}, "It says something else, or I can't read it")))),
    wrong ? el('p', { className: 'fwn bad', role: 'alert' }, wrong) : null,
    el('h3', {}, 'Plug it in'),
    el('p', {}, 'Into the computer you are looking at, not into the server. Use a USB cable that also carries data, and close other programs that use the board.'),
    el('p', { className: 'fwn' }, el('b', {}, 'A first install erases the board, and this page always does a first install.'), ' Its groups, messages, names and settings are gone afterwards. You are asked once more before anything is erased.'),
    usb ? el('div', { className: 'fwn bad' }, el('b', {}, usb[0]), ' ' + usb[1]) : null,
    el('div', { className: 'row' }, el('button', { type: 'button', className: 'btn pri', disabled: !ready, data: { key: 'fw-go' }, on: () => void installFirmware() }, install && !install.busy ? 'Connect the board again' : 'Connect the board'),
      ready || installing() || wrong || usb ? null : el('small', { className: 'mut' }, 'First choose what the back of your board says.')));
}

// ---- the board ----

const stop = (text, detail, help = []) => Object.assign(new Error(text), { told: { text, detail, help } });
const AGAIN = ['Unplug the board and plug it in again.', 'Hold the PRG button, press RST once, then let go of PRG. The screen stays dark; that is right.', 'Press "Connect the board again" and pick the board in the list.'];

function progress(text, part = null, detail = '') {
  install = { ...install, text, part, detail };
  if (state) renderFirmware();
}

async function fetchParts(firmware) {
  const parts = [];
  for (const [i, part] of firmware.parts.entries()) {
    const response = await fetch('/api/admin/v1/firmware/' + encodeURIComponent(firmware.id) + '/' + i, { cache: 'no-store', credentials: 'same-origin', redirect: 'error', headers: { 'X-MeshTrail-Admin': '1' }, signal: AbortSignal.timeout(60000) }).catch(() => null);
    if (!response?.ok) throw stop("The firmware didn't arrive from the server.", ' Check that this computer still reaches the server, then try again.');
    const data = new Uint8Array(await response.arrayBuffer()), hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(b => b.toString(16).padStart(2, '0')).join('');
    if (data.length !== part.size || hash !== part.sha256) throw stop('The firmware on the server is damaged.', " It doesn't match its checksum, so it wasn't used. Put it on the server again.");
    parts.push({ data, address: part.address });
  }
  return parts;
}

// Two built-in timers can restart this chip in the middle of a write when it is on its own USB port. Espressif's esptool
// (5.3.1, targets/esp32s3.py) turns them off first; esptool-js 0.8.1 does not yet.
async function quietTimers(loader) {
  const lock = 0x600080b0, soft = 0x600080b8, softConfig = 0x600080b4;
  await loader.writeReg(lock, 0x50d83aa1);
  await loader.writeReg(0x60008098, 0);
  await loader.writeReg(lock, 0);
  await loader.writeReg(soft, 0x8f1d312a);
  await loader.writeReg(softConfig, ((await loader.readReg(softConfig)) | 0x80000000) >>> 0);
  await loader.writeReg(soft, 0);
}

// The same signals as the library's own reset, which can't run while the chip is not known.
async function restartBoard(loader, transport) {
  // Or it can stay in install mode, as in the same esptool. A board that no longer answers must not hold up the rest.
  if (loader.chip) await Promise.race([loader.writeReg(0x6000812c, 0, 1).catch(() => {}), pause(500)]);
  transport.flushInput();
  await transport.setDTR(false);
  await transport.setRTS(true);
  await pause(100);
  await transport.setRTS(false);
}

// What the board says while it starts, if its USB port stays open for it.
async function firstWords(transport, firmware) {
  let version;
  for (const end = performance.now() + listenMs; performance.now() < end;) {
    await pause(200);
    const words = new TextDecoder().decode(transport.peek());
    version = words.match(/App version: +(\S+)\s/)?.[1];
    if (/Guru Meditation|abort\(\) was called|assert failed|Backtrace:|Rebooting\.\.\./.test(words) || words.split('ESP-ROM:').length > 2) return { result: 'failing' };
    if (/waiting for download/.test(words)) return { result: 'waiting' };
  }
  return { result: !version ? 'silent' : version.includes(firmware.build) ? 'started' : 'other', version };
}

const RESULTS = {
  started: (f, version) => ({ text: 'Done. The board started with the new firmware.', detail: ' It reports version ' + version + '. Every byte was checked on the board.' }),
  silent: f => ({ text: 'The firmware is on the board, and every byte was checked.', detail: " The board didn't say anything after its restart, so look at its screen.", help: ['Does the screen show MeshTrail, version ' + f.version + '? Then it is done.', 'If the screen stays dark, press the RST button once.'] }),
  waiting: () => ({ text: 'The firmware is on the board, but the board is still waiting in install mode.', detail: ' Press the RST button once, without holding PRG. MeshTrail should start.' }),
  other: (f, version) => ({ bad: true, text: 'The board started, but with another version.', detail: ' It reports ' + version + ' instead of ' + f.build + '. Try again.', help: AGAIN }),
  failing: () => ({ bad: true, text: 'The firmware is on the board, but it stops or restarts by itself.', detail: ' Check once more that the back says V4.2. Then try again, or use the Firmware Loader app.', help: AGAIN }),
};

async function installFirmware() {
  if (installing() || !state) return;
  const firmware = firmwareNow(), model = pickedModel, during = signedIn;
  if (!firmware || model !== ONLY || firmware.board !== ONLY || whyNoUsb()) return;
  let port, changed = false;
  picking = true;
  renderFirmware();
  // This has to come first: browsers show the list of boards only right after a click.
  try { port = await navigator.serial.requestPort({ filters: [{ usbVendorId: ESPRESSIF }] }); }
  catch { install = { busy: false, bad: true, text: 'No board was picked.', detail: ' Nothing was changed.', help: ['Is the board missing from the list? Try another USB cable; some only charge.', ...AGAIN.slice(1)] }; return; }
  finally { picking = false; if (state) renderFirmware(); }
  install = { busy: true, changed: false, text: 'Getting the firmware from the server\u2026', part: null };
  renderFirmware();

  let transport, loader, left;
  const lost = new Promise((_, reject) => { left = event => { if (event.target === port || event.port === port) reject(stop('The connection to the board was lost.', '', AGAIN)); }; });
  lost.catch(() => {});
  navigator.serial.addEventListener('disconnect', left);
  const board = work => { work.catch(() => {}); return Promise.race([work, lost]); };
  try {
    const parts = await fetchParts(firmware);
    const { ESPLoader, Transport, UnexpectedChipIdError, UnexpectedChipMagicError } = await import(ESPTOOL).catch(() => { throw stop("The install program didn't arrive from the server.", ' Reload this page, then try again.'); });
    progress('Connecting to the board\u2026');
    transport = new Transport(port, false);
    loader = new ESPLoader({ transport, baudrate: 115200, romBaudrate: 115200, debugLogging: false, terminal: { clean() {}, write() {}, writeLine() {} } });
    await board(loader.detectChip('default_reset')).catch(error => {
      if (error.told) throw error;
      if (error instanceof DOMException && /open/i.test(error.message)) throw stop('The board is in use by another program.', ' Close the Firmware Loader app, serial monitors and other pages like this one.', ['Then press "Connect the board again".']);
      if (error instanceof UnexpectedChipIdError || error instanceof UnexpectedChipMagicError) throw stop('This is not a Heltec V4.2.', ' Its chip is one this page does not know.');
      throw stop("The board doesn't answer.", '', AGAIN);
    });
    if (loader.chip?.CHIP_NAME !== firmware.chip) throw stop('This is not a Heltec V4.2.', ' Its chip is ' + (loader.chip?.CHIP_NAME ?? 'not known') + ', and this firmware needs ' + firmware.chip + '.');
    const security = await board(loader.getSecurityInfo(false)).catch(error => { throw error.told ? error : stop("The board didn't say if its security is switched on.", ' Without that answer nothing is installed.', AGAIN); });
    if (security.flags !== 0 || security.flashCryptCnt !== 0) throw stop('Security is switched on in this board\u2019s chip.', " This page can't install on a locked board, and trying could make it unusable.");
    if (!loader.detectedRunningStub()) await board(quietTimers(loader));
    await board(loader.chip.postConnect(loader));
    await board(loader.runStub());
    const size = await board(loader.detectFlashSize());
    if (size !== firmware.flashMegabytes + 'MB') throw stop('This is not a Heltec V4.2.', ' It has ' + (size?.replace('MB', ' MB') ?? 'an unknown amount') + ' of storage, and a V4.2 has ' + firmware.flashMegabytes + ' MB.');

    progress('Waiting for your OK\u2026');
    if (!state || during !== signedIn) throw stop('Your sign-in ended.', ' Sign in again, then start over.');
    // Asked on the page, not in the shared question box: that one may be open for something else by now.
    const answered = new Promise(resolve => { install = { ...install, text: 'Erase this board and install?', answer: resolve, detail: ' Everything on this Heltec ' + BOARDS[firmware.board] + ' is erased: its groups, messages, name and settings. Its groups will see it as a new device. Then version ' + firmware.version + ' (' + firmware.build + ') is installed. It takes a few minutes.' }; });
    renderFirmware();
    if (!byId('panel-firmware').hidden) byKey(document, 'fw-no')?.focus();
    const sure = await board(answered);
    install.answer = null;
    if (!sure) throw stop('Cancelled.', '');

    install.changed = changed = true;
    progress('Erasing the board\u2026', null, ' This can take up to two minutes.');
    await board(loader.eraseFlash());
    const all = parts.reduce((sum, p) => sum + p.data.length, 0), before = i => parts.slice(0, i).reduce((sum, p) => sum + p.data.length, 0);
    let shown = -1;
    progress('Installing\u2026', 0);
    // The chip works out a checksum of each part it has stored; writeFlash fails if one differs.
    await board(loader.writeFlash({ fileArray: parts, flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep', eraseAll: false, compress: true, reportProgress: (i, written, total) => {
      const part = (before(i) + Math.min(written, total) / total * parts[i].data.length) / all, percent = Math.floor(part * 100);
      if (percent === shown || !installing()) return;
      shown = percent;
      progress(percent < 100 ? 'Installing\u2026 ' + percent + '%' : 'Checking what was written\u2026', Math.min(part, 1));
    } }));
    progress('Restarting the board\u2026');
    const { result, version } = await board(restartBoard(loader, transport).then(() => firstWords(transport, firmware))).catch(() => ({ result: 'silent' }));
    install = { busy: false, ...RESULTS[result](firmware, version) };
  } catch (error) {
    const told = error.told ?? { text: /MD5/.test(error.message) ? 'What is on the board is not what was sent.' : 'The connection to the board stopped.', detail: '', help: AGAIN };
    // Nothing was written: the board gets its own firmware running again.
    const reached = !changed && Boolean(transport?.baudrate);
    if (reached) await Promise.race([restartBoard(loader, transport).catch(() => {}), pause(3000)]);
    install = { busy: false, bad: told.text !== 'Cancelled.', text: told.text, detail: told.detail + (changed ? ' The board is now empty or only half written, so it won\u2019t start. It isn\u2019t broken: just install again.' : ' Nothing was changed on the board.'), help: changed || told.help === AGAIN ? AGAIN : [...told.help, ...(reached ? ['If its screen stays dark, press the RST button once.'] : [])] };
  } finally {
    navigator.serial.removeEventListener('disconnect', left);
    const closed = !transport || await Promise.race([transport.disconnect().then(() => true, () => false), pause(2000).then(() => false)]);
    if (!closed) await port.close().catch(() => {});
    pickedModel = null; // the next board may be another model
    if (state) renderFirmware();
  }
}

// Signing out ends what the page shows, not a write that is under way: half a write leaves the board empty.
function clearFirmware() {
  shelf = pickedFirmware = pickedModel = null;
  shelfAt = -1e9;
  install?.answer?.(false);
  if (!installing()) install = null;
  for (const box of ['fw-work', 'fw-body']) put(box);
}

function startFirmware() {
  window.addEventListener('beforeunload', event => { if (installing() && install.changed) event.preventDefault(); });
}
