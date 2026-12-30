// A made-up topographic map, drawn in the browser so it needs no internet.
// Terrain colours come from each design's CSS (--m-lo, --m-hi, --m-water ...).
const W = 1600, H = 1000, SHORE = 150;
const STREAM = [[1330, 60], [1080, 210], [960, 380], [870, 470], [700, 640], [590, 700], [470, 690]];
const HILLS = [
  [1210, 250, 430, 170, 130], [1400, 470, 280, 150, 170], [230, 170, 300, 190, 150], [720, 100, 210, 170, 110],
  [1290, 880, 240, 190, 120], [60, 560, 180, 130, 220], [780, 930, 120, 200, 90], [400, 680, -290, 130, 120], [560, 330, 90, 120, 90],
];
function segDist(px, py) {
  let best = 1e9;
  for (let i = 0; i < STREAM.length - 1; i++) {
    const [ax, ay] = STREAM[i], [bx, by] = STREAM[i + 1], dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
    const d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
    if (d < best) best = d;
  }
  return best;
}
function height(x, y) {
  let h = 285;
  for (const [cx, cy, a, sx, sy] of HILLS) h += a * Math.exp(-((x - cx) ** 2 / (2 * sx * sx) + (y - cy) ** 2 / (2 * sy * sy)));
  h += 13 * Math.sin(x / 61 + y / 140) * Math.cos(y / 47 - x / 170) + 6 * Math.sin(x / 23 + 1) * Math.sin(y / 27);
  return h - 42 * Math.exp(-segDist(x, y) / 2600);
}

const STEP = 4, GW = W / STEP + 1, GH = H / STEP + 1;
let GRID = null;
function grid() {
  if (GRID) return GRID;
  GRID = new Float32Array(GW * GH);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) GRID[j * GW + i] = height(i * STEP, j * STEP);
  return GRID;
}
function contour(level) {
  const g = grid(), n = 2, s = STEP * n; let d = '';
  for (let j = 0; j + n < GH; j += n) for (let i = 0; i + n < GW; i += n) {
    const a = g[j * GW + i] - level, b = g[j * GW + i + n] - level, c = g[(j + n) * GW + i + n] - level, e = g[(j + n) * GW + i] - level;
    const k = (a > 0) | (b > 0) << 1 | (c > 0) << 2 | (e > 0) << 3;
    if (!k || k === 15) continue;
    const x = i * STEP, y = j * STEP, p = [];
    if ((a > 0) !== (b > 0)) p.push([x + s * a / (a - b), y]);
    if ((b > 0) !== (c > 0)) p.push([x + s, y + s * b / (b - c)]);
    if ((c > 0) !== (e > 0)) p.push([x + s * e / (e - c), y + s]);
    if ((e > 0) !== (a > 0)) p.push([x, y + s * a / (a - e)]);
    for (let q = 0; q + 1 < p.length; q += 2) d += `M${p[q][0].toFixed(1)} ${p[q][1].toFixed(1)}L${p[q + 1][0].toFixed(1)} ${p[q + 1][1].toFixed(1)}`;
  }
  return d;
}
const hex = s => { s = s.trim().slice(1); return [0, 2, 4].map(i => parseInt(s.substr(i, 2), 16)); };
let TERRAIN = null;
function terrain() {
  if (TERRAIN) return TERRAIN;
  const css = getComputedStyle(document.body), v = n => css.getPropertyValue(n);
  const lo = hex(v('--m-lo')), hi = hex(v('--m-hi')), wa = hex(v('--m-water')), shade = parseFloat(v('--m-shade') || 1);
  const g = grid(), c = document.createElement('canvas'); c.width = GW; c.height = GH;
  const x = c.getContext('2d'), im = x.createImageData(GW, GH);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    const k = j * GW + i, h = g[k];
    const dx = g[j * GW + Math.min(GW - 1, i + 1)] - g[j * GW + Math.max(0, i - 1)], dy = g[Math.min(GH - 1, j + 1) * GW + i] - g[Math.max(0, j - 1) * GW + i];
    const t = Math.max(0, Math.min(1, (h - 200) / 480)), s = Math.max(-26, Math.min(26, (dx + dy) * 1.5)) * shade;
    for (let q = 0; q < 3; q++) { const b = Math.max(0, Math.min(1, (h - SHORE) / 5 + .5)); im.data[k * 4 + q] = wa[q] * (1 - b) + (lo[q] + (hi[q] - lo[q]) * t + s) * b; }
    im.data[k * 4 + 3] = 255;
  }
  x.putImageData(im, 0, 0);
  let minor = '', index = '';
  for (let l = 175; l < 760; l += 25) l % 100 ? minor += contour(l) : index += contour(l);
  const stream = 'M1330 60C1240 120 1140 150 1080 210S1000 330 960 380 900 440 870 470 770 590 700 640 640 690 590 700L556 706';
  return TERRAIN = `<image href="${c.toDataURL()}" width="${W + STEP}" height="${H + STEP}" preserveAspectRatio="none"/>
    <path class="m-minor" d="${minor}"/><path class="m-index" d="${index}"/>
    <path class="m-shore" d="${contour(SHORE)}"/><path class="m-stream" d="${stream}"/>
    <path class="m-road" d="M860 1000C850 900 790 820 810 740S790 620 800 560"/>
    <path class="m-trail" d="M800 560C850 500 880 460 910 440S980 420 1004 398 1060 350 1092 322 1190 290 1230 262"/>
    <path class="m-trail" d="M910 440C930 390 920 340 948 300S900 180 860 120"/>
    <path class="m-trail" d="M1004 398C1060 420 1100 440 1130 432S1260 470 1330 560"/>
    <path class="m-trail" d="M800 560C740 590 640 580 566 604S560 700 552 768 600 830 660 846 780 800 806 760"/>
    <path class="m-trail" d="M566 604C520 540 460 520 398 512S260 600 250 720"/>
    <path class="m-trail" d="M806 720C880 700 900 740 930 740S1010 810 1060 770 1080 640 1000 650 860 640 820 640"/>`;
}
const PLACES = [[1212, 214, 'Cedar Summit', '712 m'], [386, 690, 'Mirror Lake', '', 1], [236, 150, 'West Knob', '581 m'], [1420, 450, 'The Saddle', ''], [700, 78, 'Pine Rise', '493 m'], [1270, 900, 'South Bluff', '']];

const MAPS = new Set();
class TMap {
  constructor(el, o = {}) {
    this.el = el; this.o = Object.assign({ l: 40, t: 40, r: 40, b: 40, only: 0, zoom: true }, o);
    el.classList.add('tmap');
    el.innerHTML = `<svg aria-hidden="true"><g>${terrain()}<polygon class="m-area" points="${AREA_B.join(' ')}"/><g class="m-tracks"></g></g></svg><div class="m-pts"></div>
      ${this.o.zoom ? `<div class="m-zoom"><button aria-label="Zoom in">${icon('plus')}</button><button aria-label="Zoom out">${icon('minus')}</button><button aria-label="Show everyone">${icon('fit')}</button></div>` : ''}<div class="m-scale"><i></i><span></span></div>`;
    this.g = el.querySelector('svg>g'); this.pts = el.querySelector('.m-pts');
    if (this.o.zoom) { const b = el.querySelectorAll('.m-zoom button'); b[0].onclick = () => this.by(1.4); b[1].onclick = () => this.by(1 / 1.4); b[2].onclick = () => { this.fit(); this.place(); }; }
    let d = null;
    el.addEventListener('pointerdown', e => { if (e.target.closest('button,.m-zoom')) return; d = [e.clientX, e.clientY]; el.setPointerCapture(e.pointerId); el.classList.add('drag'); });
    el.addEventListener('pointermove', e => { if (!d) return; this.tx += e.clientX - d[0]; this.ty += e.clientY - d[1]; d = [e.clientX, e.clientY]; this.place(); });
    const up = () => { d = null; el.classList.remove('drag'); };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', e => { e.preventDefault(); const r = el.getBoundingClientRect(); this.by(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
    this.ro = new ResizeObserver(() => { const z = el.clientWidth + 'x' + el.clientHeight; if (!el.clientWidth || z === this.size) return; this.size = z; this.fit(); this.place(); const p = this.shown().find(p => p.id === S.sel); if (p) this.focus(p); }); this.ro.observe(el);
    this.size = el.clientWidth + 'x' + el.clientHeight; MAPS.add(this); this.refresh(); this.fit(); this.place();
  }
  shown() { return PEOPLE.filter(p => !p.hidden && !S.off.has(p.g) && (!this.o.only || p.g === this.o.only) && !(S.pub && !GROUPS[p.g - 1].pub)); }
  refresh() {
    const t = this.shown();
    this.pts.innerHTML = PLACES.map(([x, y, n, e, w]) => `<div class="m-place${w ? ' water' : ''}" data-x="${x}" data-y="${y}">${n}${e ? `<small>${e}</small>` : ''}</div>`).join('')
      + (this.o.only ? '' : NOTES.map(n => `<button class="m-note ${n.kind}" data-x="${n.x}" data-y="${n.y}" title="${n.by}, ${n.at}" data-do="${n.text}, added by ${n.by} at ${n.at}">${icon(n.kind === 'done' ? 'check' : 'warn')}<span>${n.text}</span></button>`).join(''))
      + `<div class="m-base" data-x="${BASE.x}" data-y="${BASE.y}">${icon('antenna')}<span>Server</span></div>`
      + t.map(p => `<button class="mk${p.ago > 15 ? ' late' : ''}${p.tracker ? ' trk' : ''}${S.sel === p.id ? ' on' : ''}" style="--c:var(--g${p.g})" data-person="${p.id}" data-x="${p.x}" data-y="${p.y}" aria-label="${p.name}, ${GROUPS[p.g - 1].name}"><b>${initials(p)}</b><span>${p.name.split(' ')[0]}${p.ago > 15 ? `<small>${p.ago} min ago</small>` : ''}</span></button>`).join('');
    this.g.querySelector('.m-tracks').innerHTML = S.track === 'live' ? '' : t.map((p, i) => {
      const f = S.track === 'hour' ? .55 : 0, ax = BASE.x + (p.x - BASE.x) * f, ay = BASE.y + (p.y - BASE.y) * f, w = (i % 2 ? 1 : -1) * 40 * (1 - f);
      return `<path style="stroke:var(--g${p.g})" d="M${ax} ${ay}Q${(ax * 2 + p.x) / 3 + w} ${(ay * 2 + p.y) / 3 + w} ${(ax + p.x) / 2} ${(ay + p.y) / 2}T${p.x} ${p.y}"/>`;
    }).join('');
    this.place();
  }
  fit() {
    const q = this.shown().concat(BASE), o = this.o, w = this.el.clientWidth || 800, h = this.el.clientHeight || 600;
    const x0 = Math.min(...q.map(p => p.x)), x1 = Math.max(...q.map(p => p.x)), y0 = Math.min(...q.map(p => p.y)), y1 = Math.max(...q.map(p => p.y));
    const aw = Math.max(120, w - o.l - o.r), ah = Math.max(120, h - o.t - o.b);
    this.k = Math.min(aw / (x1 - x0 + 90), ah / (y1 - y0 + 90), 2.2); this.k = Math.max(this.k, w / W, h / H);
    this.tx = o.l + aw / 2 - (x0 + x1) / 2 * this.k; this.ty = o.t + ah / 2 - (y0 + y1) / 2 * this.k;
  }
  by(f, x = this.el.clientWidth / 2, y = this.el.clientHeight / 2) {
    const k = Math.min(4, this.k * f); f = k / this.k; this.k = k; this.tx = x - (x - this.tx) * f; this.ty = y - (y - this.ty) * f; this.place();
  }
  focus(p) {
    const o = this.o, w = this.el.clientWidth, h = this.el.clientHeight; this.k = Math.max(this.k, 1.25);
    this.tx = o.l + (w - o.l - o.r) / 2 - p.x * this.k; this.ty = o.t + (h - o.t - o.b) / 2 - p.y * this.k; this.place();
  }
  place() {
    if (this.k === undefined) return;
    const w = this.el.clientWidth, h = this.el.clientHeight, m = Math.max(w / W, h / H);
    if (this.k < m) { this.k = m; }
    this.tx = Math.min(0, Math.max(w - W * this.k, this.tx)); this.ty = Math.min(0, Math.max(h - H * this.k, this.ty));
    this.g.setAttribute('transform', `translate(${this.tx} ${this.ty}) scale(${this.k})`);
    for (const e of this.pts.children) e.style.transform = `translate(${e.dataset.x * this.k + this.tx}px,${e.dataset.y * this.k + this.ty}px)`;
    const mi = S.unit === 'mi', u = mi ? 1609.34 : 1000, per = this.k / M_PER_UNIT;
    const n = [2, 1, .5, .25, .1].find(n => n * u * per < 150) || .1;
    this.el.querySelector('.m-scale i').style.width = n * u * per + 'px'; this.el.querySelector('.m-scale span').textContent = `${n} ${mi ? 'mi' : 'km'}`;
  }
  kill() { this.ro.disconnect(); MAPS.delete(this); }
}
