# view3mf

Display colored 3D models on the web. No dependencies, no build step, works offline.

Reads 3MF from PrusaSlicer including brush-painted colors, STL, and OBJ with MTL materials.

**[Live demo](https://azuzula.github.io/view3mf/demo.html)**

---

## Layers

Three files, each usable on its own. Load them with a plain `<script>` tag;
they register themselves on the global `View3mf` object.

| file | depends on | what it does |
|---|---|---|
| `view3mf-parser.js` | nothing | file in, triangles and palette out |
| `view3mf-viewer.js` | the data shape from the parser | renders to a canvas: camera, print bed |
| `view3mf-panel.js` | the viewer | ready-made palette panel, optional |

The parser knows nothing about rendering. The viewer knows nothing about files
or UI. The panel is pure convenience — if you have your own design, skip it
and call `viewer.setColor()` directly.

### Why split it up

Every site wants a different piece. A print shop needs all three. A furniture
site wants the parser and the viewer, not the panel. A filament-usage
calculator wants only the parser and never renders anything at all.

---

## Quick start

```html
<canvas id="preview" style="width:100%;height:420px"></canvas>

<script src="view3mf-parser.js"></script>
<script src="view3mf-viewer.js"></script>
<script>
  const viewer = new View3mf.Viewer('#preview', { upAxis: 'z' });

  const res = await fetch('model.3mf');
  viewer.setModel(await View3mf.parse(await res.arrayBuffer(), { name: 'model.3mf' }));
</script>
```

---

## `View3mf.parse(input, options)`

`input` is a `File`, `Blob`, `ArrayBuffer`, or `Uint8Array`.
`options.name` helps detect the format; `options.onStep` receives progress messages.

Returns:

```js
{
  positions:    Float32Array,   // 9 numbers per triangle
  faceExtruder: Int32Array,     // index into the palette, 1-based
  palette:      ['#RRGGBB', …],
  paletteMeta:  [{ label?, virtual?, mix? }, …],
  bbox:         { min, max, size },
  stats:        { format, total, rendered, extruders, … },
}
```

The parser works fine with no rendering at all:

```js
const m = await View3mf.parse(file);
const area = new Map();
for (let i = 0; i < m.faceExtruder.length; i++)
  area.set(m.faceExtruder[i], (area.get(m.faceExtruder[i]) || 0) + 1);
```

---

## `new View3mf.Viewer(canvas, options)`

`canvas` is an element or a CSS selector.

### Options

```js
{
  upAxis: 'z',            // 'x' '-x' 'y' '-y' 'z' '-z' — which model axis points up
  sitOnBed: true,         // sit the model on the bed instead of centering it
  background: null,       // null = transparent background, otherwise '#RRGGBB'
  ambient: 0.44,          // base lighting
  material: { gloss: 0.18, opacity: 1 },   // opacity: 1 = solid, 0 = invisible
  transparency: { layers: 6 },  // exactly computed transparent layers, 0 = simple method

  controls: {
    mode: 'orbit',        // 'orbit' like a slicer | 'turntable' vertical axis only | 'free'
    enabled: true,
    zoom: true,
    theta: -0.9, phi: 1.15,   // starting camera position
    distance: 1.45,           // multiple of the model's diagonal
  },

  autoRotate: {
    enabled: false,
    speed: 12,            // degrees per second
    direction: 1,          // 1 or -1
    resume: 'continue',   // 'continue' from where it stopped | 'home' snap back first | 'off'
    delay: 1500,           // ms of inactivity before it starts again
  },

  bed: {
    enabled: false,
    shape: 'rect',        // 'rect' | 'circle'
    width: 210, depth: 250,   // mm; for a circle, width is the diameter
    grid: 10,              // mm, 0 = no grid
    color: '#C9CCC7', opacity: 0.55,
    lineColor: '#8E938C', lineOpacity: 0.6,
  },
}
```

### Methods

```js
viewer.setModel(model)              // a model from View3mf.parse()
viewer.setPalette(['#E8532F', …])   // the whole palette at once
viewer.setColor(0, '#2B2B2B')       // a single color, 0-based index
viewer.setMaterial(0, { gloss: .8 })   // index, or null for all colors
viewer.setMaterial(2, { opacity: .35 })   // transparency of one color (0–1)
viewer.getOpacity()                 // opacity of all colors
viewer.setOptions({ upAxis: 'y', bed: { enabled: true } })   // merges into current options
viewer.resetView()                  // jump to the default view
viewer.home()                       // smooth return to the default view
viewer.fitsOnBed()                  // true / false / null
viewer.render()                     // force a redraw
viewer.diagnostics()                // logs what actually got set up, to the console
viewer.dispose()                    // clean up
```

Recoloring is instant. Only a small color lookup table is sent to the GPU;
the geometry itself is never touched — for a 900,000-triangle model that's a
few hundred bytes instead of 30 MB.
Changing gloss and transparency is just as instant.

Transparency is exact per pixel (depth peeling): transparent surfaces are
peeled off layer by layer from the camera, so neither the model's shape nor
the triangle order in the file matters. The first `transparency.layers` layers
(default 6) are composited exactly; anything further back is blended in at
once. More layers = more accurate, but each layer is one extra draw of the
transparent colors — lower it for weak GPUs and huge models. Without WebGL2,
or with `layers: 0`, a simple fast method is used that gets the order wrong
when several walls overlap.

---

## `new View3mf.Panel(container, viewer, options)`

```js
const panel = new View3mf.Panel('#palette', viewer, {
  gloss: true,                       // show a gloss slider
  opacity: true,                     // show a transparency slider (all colors)
  actions: true,                     // "random palette" / "reset" buttons
  onChange(index, hex) { … },
});
panel.update();          // call after every setModel()
panel.resetOriginal();   // forget the previous model's original palette
```

---

## Three typical uses

### Print shop, custom palette

```js
const viewer = new View3mf.Viewer('#preview', {
  bed: { enabled: true, width: 250, depth: 210, grid: 10 },
  autoRotate: { enabled: true, speed: 8, resume: 'continue' },
});
viewer.setModel(await View3mf.parse(file));

// your own color swatches instead of the panel
document.querySelectorAll('.color-swatch').forEach(el => {
  el.onclick = () => viewer.setPalette(viewer.palette.map(() => el.dataset.hex));
});

if (!viewer.fitsOnBed()) alert('The model does not fit on the bed.');
```

### Furniture, single color, slow turntable

```js
new View3mf.Viewer('#product', {
  upAxis: 'y',
  controls: { mode: 'turntable', zoom: false },
  autoRotate: { enabled: true, speed: 6, resume: 'home' },
  material: { gloss: 0.4 },
}).setModel(model);
```

### Single-color thumbnail, no controls

```js
const v = new View3mf.Viewer('#thumb', {
  controls: { enabled: false },
  autoRotate: { enabled: true, speed: 20 },
});
v.setModel(model);
v.setPalette(v.palette.map(() => '#8C9098'));
```

---

## What the library doesn't do (yet)

By design, to keep it small and dependency-free:

- **Image textures from MTL.** Only the base `Kd` color is read.
- **Transparency.** Would require sorting triangles on every rotation.

Deferred to a later version: multiple models on one bed, instancing and
arrangement, saving and emailing a recolored model, light control.

---

## Browser support

Needs WebGL and `DecompressionStream` (for unzipping 3MF and ZIP archives):
Chrome 103+, Firefox 113+, Safari 16.4+.

The shader is compiled in three variants, and the first one the GPU accepts
is used — so it also runs on older hardware, just a bit less memory-efficiently.

## License

MIT
