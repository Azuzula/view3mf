# view3mf

Zobrazení barevných 3D modelů na webu. Bez závislostí, bez buildu, funguje i bez internetu.

Čte 3MF z PrusaSliceru včetně malování štětcem, STL, a OBJ s materiály z MTL.

**[Live demo](https://azuzula.github.io/view3mf/demo.html)**

---

## Rozdělení

Tři soubory, každý použitelný sám o sobě. Načítají se obyčejným `<script>` a
zapisují se do globálního objektu `View3mf`.

| soubor | závisí na | k čemu |
|---|---|---|
| `view3mf-parser.js` | na ničem | soubor dovnitř, trojúhelníky a paleta ven |
| `view3mf-viewer.js` | tvar dat z parseru | vykreslení na canvas, kamera, podložka |
| `view3mf-panel.js` | viewer | hotový panel s paletou, volitelný |

Parser nic neví o vykreslování. Viewer nic neví o souborech ani o UI. Panel je
jen pohodlí — kdo má vlastní vzhled, nepoužije ho a volá `viewer.setColor()`.

### Proč zrovna takhle

Každý web chce jiný kus. Eshop s tiskem potřebuje všechno tři. Stránka s
nábytkem chce parser a viewer, panel ne. Kalkulačka spotřeby filamentu chce
jen parser a nekreslí vůbec nic.

---

## Rychlý start

```html
<canvas id="nahled" style="width:100%;height:420px"></canvas>

<script src="view3mf-parser.js"></script>
<script src="view3mf-viewer.js"></script>
<script>
  const viewer = new View3mf.Viewer('#nahled', { upAxis: 'z' });

  const res = await fetch('model.3mf');
  viewer.setModel(await View3mf.parse(await res.arrayBuffer(), { name: 'model.3mf' }));
</script>
```

---

## `View3mf.parse(input, options)`

`input` je `File`, `Blob`, `ArrayBuffer` nebo `Uint8Array`.
`options.name` pomáhá rozpoznat formát, `options.onStep` dostává hlášky o průběhu.

Vrací:

```js
{
  positions:    Float32Array,   // 9 čísel na trojúhelník
  faceExtruder: Int32Array,     // index do palety, počítáno od 1
  palette:      ['#RRGGBB', …],
  paletteMeta:  [{ label?, virtual?, mix? }, …],
  bbox:         { min, max, size },
  stats:        { format, total, rendered, extruders, … },
}
```

Parser jde použít úplně bez vykreslování:

```js
const m = await View3mf.parse(file);
const plocha = new Map();
for (let i = 0; i < m.faceExtruder.length; i++)
  plocha.set(m.faceExtruder[i], (plocha.get(m.faceExtruder[i]) || 0) + 1);
```

---

## `new View3mf.Viewer(canvas, options)`

`canvas` je element nebo CSS selektor.

### Nastavení

```js
{
  upAxis: 'z',            // 'x' '-x' 'y' '-y' 'z' '-z' — která osa modelu míří nahoru
  sitOnBed: true,         // posadit model na podložku místo vystředění
  background: null,       // null = průhledné pozadí, jinak '#RRGGBB'
  ambient: 0.44,          // základní osvětlení
  material: { gloss: 0.18, opacity: 1 },   // opacity: 1 = plné, 0 = neviditelné
  transparency: { layers: 6 },  // přesně počítané průhledné vrstvy, 0 = jednoduchá metoda

  controls: {
    mode: 'orbit',        // 'orbit' jako slicer | 'turntable' jen svislá osa | 'free' volné
    enabled: true,
    zoom: true,
    theta: -0.9, phi: 1.15,   // výchozí poloha kamery
    distance: 1.45,           // násobek úhlopříčky modelu
  },

  autoRotate: {
    enabled: false,
    speed: 12,            // stupňů za sekundu
    direction: 1,         // 1 nebo -1
    resume: 'continue',   // 'continue' pokračovat odtud | 'home' vrátit domů | 'off'
    delay: 1500,          // ms nečinnosti, než se zase rozjede
  },

  bed: {
    enabled: false,
    shape: 'rect',        // 'rect' | 'circle'
    width: 210, depth: 250,   // mm; u kruhu je width průměr
    grid: 10,             // mm, 0 = bez mřížky
    color: '#C9CCC7', opacity: 0.55,
    lineColor: '#8E938C', lineOpacity: 0.6,
  },
}
```

### Metody

```js
viewer.setModel(model)              // model z View3mf.parse()
viewer.setPalette(['#E8532F', …])   // celá paleta najednou
viewer.setColor(0, '#2B2B2B')       // jedna barva, index od 0
viewer.setMaterial(0, { gloss: .8 })   // index nebo null pro všechny
viewer.setMaterial(2, { opacity: .35 })   // průhlednost jedné barvy (0–1)
viewer.getOpacity()                 // neprůhlednost všech barev
viewer.setOptions({ upAxis: 'y', bed: { enabled: true } })   // slučuje se s tím, co už platí
viewer.resetView()                  // skok do výchozí polohy
viewer.home()                       // plynulý návrat
viewer.fitsOnBed()                  // true / false / null
viewer.render()                     // ruční překreslení
viewer.diagnostics()                // co se povedlo nastavit, do konzole
viewer.dispose()                    // uklidit
```

Přebarvení je okamžité. Do grafiky se posílá jen malá tabulka barev, geometrie
se nedotýká — u modelu s 900 000 trojúhelníky je to pár set bajtů místo 30 MB.
Stejně okamžitá je změna lesku a průhlednosti.

Průhlednost je přesná na každém pixelu (depth peeling): průhledné plochy se
odloupávají po vrstvách od kamery, takže nezáleží na tvaru modelu ani na pořadí
trojúhelníků v souboru. Prvních `transparency.layers` vrstev (výchozí 6) se
skládá přesně, co je ještě dál, se přimíchá najednou. Víc vrstev = přesnější,
ale každá vrstva znamená jedno vykreslení průhledných barev navíc; u slabších
grafik a obřích modelů se dá snížit. Bez WebGL2 nebo s `layers: 0` se použije
jednoduchá rychlá metoda, která u víc stěn za sebou pořadí plete.

---

## `new View3mf.Panel(container, viewer, options)`

```js
const panel = new View3mf.Panel('#paleta', viewer, {
  gloss: true,                       // posuvník lesku
  opacity: true,                     // posuvník průhlednosti (pro všechny barvy)
  actions: true,                     // tlačítka náhodná paleta / původní
  onChange(index, hex) { … },
});
panel.update();          // po každém setModel()
panel.resetOriginal();   // zapomenout paletu předchozího modelu
```

---

## Tři typická použití

### Eshop s 3D tiskem, vlastní paleta

```js
const viewer = new View3mf.Viewer('#nahled', {
  bed: { enabled: true, width: 250, depth: 210, grid: 10 },
  autoRotate: { enabled: true, speed: 8, resume: 'continue' },
});
viewer.setModel(await View3mf.parse(file));

// vlastní vzorník místo panelu
document.querySelectorAll('.barva').forEach(el => {
  el.onclick = () => viewer.setPalette(viewer.palette.map(() => el.dataset.hex));
});

if (!viewer.fitsOnBed()) alert('Model se na podložku nevejde.');
```

### Nábytek, jedna barva, pomalé otáčení

```js
new View3mf.Viewer('#produkt', {
  upAxis: 'y',
  controls: { mode: 'turntable', zoom: false },
  autoRotate: { enabled: true, speed: 6, resume: 'home' },
  material: { gloss: 0.4 },
}).setModel(model);
```

### Jednobarevný náhled bez ovládání

```js
const v = new View3mf.Viewer('#thumb', {
  controls: { enabled: false },
  autoRotate: { enabled: true, speed: 20 },
});
v.setModel(model);
v.setPalette(v.palette.map(() => '#8C9098'));
```

---

## Co knihovna zatím neumí

- **Obrázkové textury z MTL.** Čte se jen základní barva `Kd`.
- **Průhlednost.** Vyžadovala by třídění trojúhelníků při každém otočení.

Odloženo na později: víc modelů na jedné podložce, instance a srovnávání,
ukládání a odesílání obarveného modelu, ovládání světel.

---

## Podpora prohlížečů

Potřebuje WebGL a `DecompressionStream` (kvůli rozbalování 3MF a ZIP):
Chrome 103+, Firefox 113+, Safari 16.4+.

Shader se skládá ve třech variantách a použije se první, kterou grafika
přeloží — takže to běží i na starším hardwaru, jen o něco paměťově náročněji.

## Licence

MIT
