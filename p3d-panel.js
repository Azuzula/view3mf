/*!
 * p3d-panel.js — volitelný panel s paletou
 *
 * Čistě pohodlí. Kdo má vlastní vzhled, tenhle soubor nepotřebuje a volá
 * viewer.setColor() přímo.
 *
 *   const panel = new P3D.Panel(document.querySelector('#paleta'), viewer, {
 *     gloss: true,           // ukázat posuvník lesku
 *     onChange(i, hex) {}    // vlastní reakce
 *   });
 *   panel.update();          // po viewer.setModel()
 *
 * Licence: MIT
 */
(function (root) {
'use strict';

const CSS = `
.p3dp{font:400 13px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif;color:inherit}
.p3dp-row{position:relative;display:grid;grid-template-columns:9px 1fr auto;gap:12px;
  align-items:center;padding:8px 8px 8px 0;border-radius:2px;cursor:pointer;
  transition:background .12s}
.p3dp-row:hover{background:rgba(127,127,127,.12)}
.p3dp-row.p3dp-unused{opacity:.42}
/* Proužek JE ten color input. Díky tomu se nativní picker otevře přímo
   u něj a stránka neposkočí na skrytý prvek někde v rohu dokumentu. */
.p3dp-chip{width:9px;align-self:stretch;min-height:30px;padding:0;border:0;
  border-radius:1px;background:transparent;cursor:pointer;
  -webkit-appearance:none;-moz-appearance:none;appearance:none;
  box-shadow:inset 0 0 0 1px rgba(127,127,127,.5)}
.p3dp-chip::-webkit-color-swatch-wrapper{padding:0}
.p3dp-chip::-webkit-color-swatch{border:0;border-radius:1px}
.p3dp-chip::-moz-color-swatch{border:0;border-radius:1px}
.p3dp-chip:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.p3dp-row.p3dp-virt .p3dp-chip{box-shadow:inset 0 0 0 1px rgba(127,127,127,.5),inset 0 0 0 3px rgba(0,0,0,.35)}
.p3dp-name{font-size:13px}
.p3dp-tag{font:400 9.5px/1 ui-monospace,monospace;letter-spacing:.06em;text-transform:uppercase;
  opacity:.6;border:1px solid currentColor;border-radius:2px;padding:2px 4px;margin-left:7px;vertical-align:1px}
.p3dp-hex,.p3dp-cnt{font:400 11.5px/1.4 ui-monospace,'SF Mono',Menlo,monospace;opacity:.62}
.p3dp-mix{display:block;font:400 10.5px/1.4 ui-monospace,monospace;opacity:.45;margin-top:2px}
.p3dp-cnt{text-align:right}
.p3dp-bar{display:flex;height:5px;border-radius:3px;overflow:hidden;margin-top:12px;
  background:rgba(127,127,127,.2)}
.p3dp-bar div{height:100%}
.p3dp-gloss{display:flex;align-items:center;gap:9px;margin-top:14px;font-size:12px;opacity:.8}
.p3dp-gloss input{flex:1}
.p3dp-acts{display:flex;gap:8px;margin-top:14px}
.p3dp-acts button{flex:1;font:inherit;font-size:12.5px;padding:8px 10px;border-radius:2px;
  cursor:pointer;background:rgba(127,127,127,.14);color:inherit;
  border:1px solid rgba(127,127,127,.35);transition:background .12s,border-color .12s}
.p3dp-acts button:hover{background:rgba(127,127,127,.26);border-color:rgba(127,127,127,.6)}
@media (prefers-reduced-motion:reduce){.p3dp *{transition:none!important}}
`;

let cssDone = false;
function injectCSS() {
  if (cssDone || typeof document === 'undefined') return;
  cssDone = true;
  const s = document.createElement('style');
  s.textContent = CSS;
  document.head.appendChild(s);
}

function hsl(h, s, l) {
  s /= 100; l /= 100;
  const k = n => (n + h/30) % 12;
  const a = s * Math.min(l, 1-l);
  const f = n => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n)-3, Math.min(9-k(n), 1)))));
  return '#' + [f(0),f(8),f(4)].map(v => v.toString(16).padStart(2,'0')).join('').toUpperCase();
}

class Panel {
  constructor(container, viewer, options) {
    if (typeof container === 'string') container = document.querySelector(container);
    if (!container) throw new Error('Panel: chybí kontejner.');
    injectCSS();
    this.el = container;
    this.viewer = viewer;
    this.opt = Object.assign({
      gloss: false,
      actions: true,
      labels: { random: 'Náhodná paleta', reset: 'Původní', gloss: 'Lesk' },
      onChange: null,
    }, options || {});
    this.original = null;
    this.el.classList.add('p3dp');
    this.update();
  }

  update() {
    const v = this.viewer, m = v.model;
    this.el.textContent = '';
    if (!m) return this;
    if (!this.original) this.original = v.palette.slice();

    const counts = new Array(v.palette.length).fill(0);
    for (const e of m.faceExtruder) if (counts[e-1] !== undefined) counts[e-1]++;
    const meta = m.paletteMeta || v.palette.map(() => ({}));

    const list = document.createElement('div');
    v.palette.forEach((hex, i) => {
      const mi = meta[i] || {};
      const used = counts[i] > 0;
      const row = document.createElement('div');
      row.className = 'p3dp-row' + (used ? '' : ' p3dp-unused') + (mi.virtual ? ' p3dp-virt' : '');

      const chip = document.createElement('input');
      chip.type = 'color'; chip.className = 'p3dp-chip'; chip.value = hex;
      chip.title = 'Změnit barvu';

      const mid = document.createElement('span');
      const name = document.createElement('span');
      name.className = 'p3dp-name';
      name.textContent = mi.label || ('Extruder ' + (i+1));
      if (mi.virtual) {
        const t = document.createElement('span');
        t.className = 'p3dp-tag'; t.textContent = 'mix';
        name.appendChild(t);
      }
      const hexEl = document.createElement('span');
      hexEl.className = 'p3dp-hex'; hexEl.textContent = hex;
      mid.append(name, document.createElement('br'), hexEl);
      if (mi.mix) {
        const mx = document.createElement('span');
        mx.className = 'p3dp-mix'; mx.textContent = mi.mix;
        mid.appendChild(mx);
      }

      const cnt = document.createElement('span');
      cnt.className = 'p3dp-cnt';
      cnt.textContent = used ? counts[i].toLocaleString('cs') : '—';

      chip.addEventListener('input', ev => {
        const val = ev.target.value.toUpperCase();
        v.setColor(i, val);
        hexEl.textContent = val;
        this._bar(counts);
        if (this.opt.onChange) this.opt.onChange(i, val);
      });
      // kliknutí kamkoliv na řádek otevře picker u proužku
      row.addEventListener('click', ev => { if (ev.target !== chip) chip.click(); });

      row.append(chip, mid, cnt);
      list.appendChild(row);
    });
    this.el.appendChild(list);

    this.barEl = document.createElement('div');
    this.barEl.className = 'p3dp-bar';
    this.el.appendChild(this.barEl);
    this._bar(counts);

    if (this.opt.gloss) {
      const wrap = document.createElement('div');
      wrap.className = 'p3dp-gloss';
      const lab = document.createElement('span');
      lab.textContent = this.opt.labels.gloss;
      const sl = document.createElement('input');
      sl.type = 'range'; sl.min = 0; sl.max = 100;
      sl.value = Math.round((v.opt.material.gloss || 0) * 100);
      sl.addEventListener('input', () => v.setMaterial(null, { gloss: sl.value/100 }));
      wrap.append(lab, sl);
      this.el.appendChild(wrap);
    }

    if (this.opt.actions) {
      const acts = document.createElement('div');
      acts.className = 'p3dp-acts';
      const mk = (text, fn) => {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = text;
        b.addEventListener('click', fn);
        return b;
      };
      acts.append(
        mk(this.opt.labels.random, () => {
          const h0 = Math.random()*360, n = v.palette.length;
          v.setPalette(v.palette.map((_, i) =>
            hsl((h0 + i*(360/Math.max(3,n)) + Math.random()*18) % 360,
                55 + Math.random()*30, 42 + Math.random()*26)));
          this.update();
        }),
        mk(this.opt.labels.reset, () => { v.setPalette(this.original.slice()); this.update(); })
      );
      this.el.appendChild(acts);
    }
    return this;
  }

  _bar(counts) {
    if (!this.barEl) return;
    const total = counts.reduce((a,b) => a+b, 0) || 1;
    this.barEl.textContent = '';
    counts.forEach((c, i) => {
      if (!c) return;
      const d = document.createElement('div');
      d.style.width = (c/total*100) + '%';
      d.style.background = this.viewer.palette[i];
      this.barEl.appendChild(d);
    });
  }

  /** Zapomene uloženou původní paletu (po načtení jiného modelu). */
  resetOriginal() { this.original = null; return this; }
}

const api = { Panel };
root.P3D = Object.assign(root.P3D || {}, api);
if (typeof module !== 'undefined' && module.exports) module.exports = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
