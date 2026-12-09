/*!
 * view3mf-parser.js — čtení 3D modelů s barvami, bez závislostí
 *
 * Umí:
 *   3MF z PrusaSliceru včetně malování štětcem (MmPaintingVersion 1 a 2),
 *        virtuálních extruderů z full_spectrum.json a rozsahů volumes
 *   STL  binární i textové, včetně barev v atributu (Magics/SolidWorks)
 *   OBJ  s materiály z MTL, i bez nich
 *   ZIP  obsahující kterýkoliv z nich
 *
 * Použití:
 *   const model = await View3mf.parse(fileOrBuffer, { name, onStep });
 *
 * Vrací:
 *   {
 *     positions:    Float32Array,  9 čísel na trojúhelník
 *     faceExtruder: Int32Array,    index do palety, 1-based
 *     palette:      ['#RRGGBB', …]
 *     paletteMeta:  [{ label?, virtual?, mix? }, …]
 *     stats:        { format, total, rendered, extruders, … }
 *     bbox:         { min:[x,y,z], max:[x,y,z], size:[x,y,z] }
 *   }
 *
 * Licence: MIT
 */
(function (root) {
'use strict';

  async function readZip(buf){
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    let eocd = -1;
    const stop = Math.max(0, u8.length - 65558);
    for(let i = u8.length - 22; i >= stop; i--){
      if(dv.getUint32(i, true) === 0x06054b50){ eocd = i; break; }
    }
    if(eocd < 0) throw new Error('Tohle není ZIP archiv. 3MF projekt z PrusaSliceru je ZIP — zkontroluj, že to není STL nebo G-code.');

    const count = dv.getUint16(eocd + 10, true);
    let ptr = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const files = {};

    for(let i = 0; i < count; i++){
      if(dv.getUint32(ptr, true) !== 0x02014b50) throw new Error('Poškozený adresář archivu.');
      const method   = dv.getUint16(ptr + 10, true);
      const compSize = dv.getUint32(ptr + 20, true);
      const nameLen  = dv.getUint16(ptr + 28, true);
      const extraLen = dv.getUint16(ptr + 30, true);
      const cmtLen   = dv.getUint16(ptr + 32, true);
      const localOff = dv.getUint32(ptr + 42, true);
      const name     = dec.decode(u8.subarray(ptr + 46, ptr + 46 + nameLen));

      const lNameLen  = dv.getUint16(localOff + 26, true);
      const lExtraLen = dv.getUint16(localOff + 28, true);
      const dataOff   = localOff + 30 + lNameLen + lExtraLen;
      const raw = u8.subarray(dataOff, dataOff + compSize);

      if(method === 0){
        files[name] = raw;
      } else if(method === 8){
        const ds = new DecompressionStream('deflate-raw');
        const ab = await new Response(new Blob([raw]).stream().pipeThrough(ds)).arrayBuffer();
        files[name] = new Uint8Array(ab);
      } else {
        throw new Error('Nepodporovaná komprese v archivu (metoda ' + method + ').');
      }
      ptr += 46 + nameLen + extraLen + cmtLen;
    }
    return files;
  }

  /* ================================================================
     2. Dekodér slic3rpe:mmu_segmentation
     Hex je číslo (poslední znak = nejnižší nibble), bity se čtou LSB-first.
       bity 0–1  počet dělených stran (00 = neděleno)
       bity 2–3  extruder, ale 11 je escape
       escape    další 4 bity, extruder = 3 + extra
     Ověřeno na PrusaSlicer 2.9.6, MmPaintingVersion 1 i 2.

     Hloubka stromu nemá v PrusaSliceru pevný strop — záleží na velikosti
     trojúhelníku a jemnosti štětce (u malého Benchyho běžně 10 úrovní).
     Strom se proto musí přečíst celý: kdyby se podstrom přeskočil, zbytek
     bitů by se četl posunutě a barvy i dělení by byly nesmysl.
     MAX_DEPTH je jen pojistka proti poškozeným datům.
     ================================================================ */
  const MAX_DEPTH = 48;

  /* hex znak -> hodnota, neplatný znak = 0 (stejně jako dřív NaN & 1) */
  const HEXVAL = new Uint8Array(128);
  for(let i = 0; i < 10; i++) HEXVAL[48 + i] = i;
  for(let i = 0; i < 6; i++){ HEXVAL[65 + i] = 10 + i; HEXVAL[97 + i] = 10 + i; }

  /** Čte bity přímo z řetězce, bez mezipolí. Bit p leží v nibblu
      (p >> 2) počítáno od konce řetězce, na pozici p & 3. */
  function bitReader(hex){
    const L = hex.length;
    let p = 0;
    return {
      // chybějící bity za koncem kódu se čtou jako nuly (zkrácené úvodní nuly)
      read(k){
        let v = 0;
        for(let i = 0; i < k; i++, p++){
          const ci = L - 1 - (p >> 2);
          if(ci < 0) continue;
          const c = hex.charCodeAt(ci);
          v |= (((c < 128 ? HEXVAL[c] : 0) >> (p & 3)) & 1) << i;
        }
        return v;
      },
    };
  }

  function decodeNode(r, depth){
    const split = r.read(2);
    if(split === 0){
      let s = r.read(2);
      if(s === 3){
        // MmPaintingVersion 1: 4 bity, extruder = 3 + e  (max 16)
        // MmPaintingVersion 2: e == 14 je druhý escape, 8 dalších bitů (až 272)
        // Verze 1 hodnotu 14 nikdy nezapsala, takže pravidlo platí pro obě.
        const e = r.read(4);
        s = e === 14 ? 17 + r.read(8) : 3 + e;
      }
      return { state:s };
    }
    if(depth >= MAX_DEPTH) throw new Error('příliš hluboký strom');
    const specialSide = r.read(2);
    const children = [];
    for(let i=0;i<split+1;i++) children.push(decodeNode(r, depth+1));
    return { split, specialSide, children };
  }

  function decodeSegmentation(hex){
    if(!hex) return { state:0 };
    // Poškozený (nesmyslně hluboký) kód se nekreslí napůl rozjetý —
    // celý trojúhelník dostane výchozí barvu svého dílu.
    try { return decodeNode(bitReader(hex.trim()), 0); }
    catch(e){ return { state:0, bad:true }; }
  }

  function hasSplit(node){ return node.state === undefined; }

  function countLeaves(node){
    if(node.state !== undefined) return 1;
    return node.children.reduce((a,c) => a + countLeaves(c), 0);
  }
  function statesOf(node, set){
    set = set || new Set();
    if(node.state !== undefined) set.add(node.state);
    else node.children.forEach(c => statesOf(c, set));
    return set;
  }

  const mid = (a,b) => [(a[0]+b[0])/2, (a[1]+b[1])/2, (a[2]+b[2])/2];

  /**
   * Rozdělení trojúhelníku na potomky — přesně podle TriangleSelector::perform_split()
   * z PrusaSliceru (version_2.9.0, src/libslic3r/TriangleSelector.cpp).
   *
   * Vrcholy se nejdřív přerotují tak, aby special_side byla první:
   *   a = v[s], b = v[s+1], c = v[s+2]
   * Pozor: serialize() ukládá děti POZPÁTKU ("for compatibility with PrusaSlicer 2.3.1"),
   * takže pole níž je obrácené oproti pořadí, ve kterém je zdroják vytváří.
   */
  function children(tri, split, special){
    const s = special % 3;
    const a = tri[s], b = tri[(s+1)%3], c = tri[(s+2)%3];

    if(split === 3){
      const mab = mid(a,b), mbc = mid(b,c), mca = mid(c,a);
      return [[mab,mbc,mca], [mbc,c,mca], [mab,b,mbc], [a,mab,mca]];
    }
    if(split === 2){
      // dělí se strany s a s-1, strana mezi b a c zůstává celá
      const mab = mid(a,b), mca = mid(a,c);
      return [[b,c,mca], [mab,b,mca], [a,mab,mca]];
    }
    // split === 1 : dělí se strana s+1, tedy mezi b a c
    const mbc = mid(b,c);
    return [[mbc,c,a], [a,b,mbc]];
  }

  /** Vrátí listy stromu jako trojice bodů + stav. */
  function tessellate(node, tri, out, depth){
    if(node.state !== undefined){ out.push({ tri, state:node.state }); return; }
    // hloubku už hlídá dekodér, tady se nic neusekává
    const kids = children(tri, node.split, node.specialSide);
    node.children.forEach((ch, i) => {
      if(kids[i]) tessellate(ch, kids[i], out, depth + 1);
    });
  }

  /* ================================================================
     3. Parser 3MF
     ================================================================ */
  function parseIni(text){
    // PrusaSlicer píše config ve stylu G-code komentářů: "; klic = hodnota"
    const out = {};
    for(let line of text.split('\n')){
      line = line.replace(/^\s*[;#]\s?/, '');
      const i = line.indexOf(' = ');
      if(i > 0) out[line.slice(0,i).trim()] = line.slice(i+3).trim();
    }
    return out;
  }

  function buildPalette(cfg){
    const ext = (cfg.extruder_colour || '').split(';');
    const fil = (cfg.filament_colour || '').split(';');
    const n = Math.max(ext.length, fil.length);
    const out = [];
    for(let i=0;i<n;i++){
      let c = (ext[i]||'').trim() || (fil[i]||'').trim() || '#CCCCCC';
      if(!/^#[0-9a-f]{6}$/i.test(c)) c = '#CCCCCC';
      out.push(c.toUpperCase());
    }
    return out.length ? out : ['#CCCCCC'];
  }

  /* Slic3r_PE_model.config nejde přes DOMParser: PrusaSlicer do něj píše prvky
     s prefixem slic3rpe: (<slic3rpe:text> u embossovaného textu), ale nikdy
     nedeklaruje xmlns:slic3rpe. To je podle XML normy chyba a prohlížeč soubor
     odmítne. Čte se proto ručně, stejně jako model.                        */
  function metaVal(s, key){
    const i = s.indexOf('key="' + key + '"');
    if(i < 0) return null;
    const j = s.indexOf('value="', i);
    if(j < 0) return null;
    const a = j + 7;
    return s.slice(a, s.indexOf('"', a));
  }

  /** objectId -> [{first, last, extruder}] */
  function parseModelConfig(text){
    const out = new Map();
    const starts = [];
    let p = 0;
    while(true){ const i = text.indexOf('<object ', p); if(i < 0) break; starts.push(i); p = i + 1; }

    for(let k = 0; k < starts.length; k++){
      const block = text.slice(starts[k], k + 1 < starts.length ? starts[k+1] : text.length);
      const id = attrStr(block, 0, block.indexOf('>'), 'id="');

      // <volume> se nevnořují, takže stačí rozdělit
      const parts = block.split('<volume ');
      const objEx = parseInt(metaVal(parts[0], 'extruder') ?? '0', 10) || 0;

      const list = [];
      for(let i = 1; i < parts.length; i++){
        const v = parts[i];
        const head = v.indexOf('>');
        const volEx = parseInt(metaVal(v, 'extruder') ?? '0', 10) || 0;
        list.push({
          first: parseInt(attrStr(v, 0, head, 'firstid="') ?? '0', 10) || 0,
          last:  parseInt(attrStr(v, 0, head, 'lastid="')  ?? '0', 10) || 0,
          // 0 znamená "výchozí": spadne se na objekt a pak na první extruder
          extruder: volEx || objEx || 1,
        });
      }
      if(id) out.set(id, list);
    }
    return out;
  }

  /* --- rychlé čtení atributů bez XML parseru ---------------------------
     3dmodel.model bývá u hustých sítí i přes 100 MB. DOMParser na tom
     spadne nebo běží celé minuty, tak se text prochází přímo přes
     indexOf. Malé configy jdou pořád přes DOMParser.               */
  function attrStr(s, from, to, name){
    const i = s.indexOf(name, from);
    if(i < 0 || i > to) return null;
    const a = i + name.length;
    return s.slice(a, s.indexOf('"', a));
  }

  /** Typované pole rostoucí zdvojnásobením (výchozí Float32). */
  function growable(cap, Type){
    Type = Type || Float32Array;
    return { a:new Type(cap), n:0,
      room(k){ if(this.n + k <= this.a.length) return;
        let c = this.a.length; while(this.n + k > c) c *= 2;
        const b = new Type(c); b.set(this.a.subarray(0, this.n)); this.a = b; },
      out(){ return this.a.subarray(0, this.n); } };
  }

  /** Celé nezáporné číslo hned za `name` uvnitř krátkého tagu, jinak -1. */
  function tagInt(tag, name){
    const i = tag.indexOf(name);
    if(i < 0) return -1;
    let p = i + name.length, v = 0, any = false;
    for(;;){
      const c = tag.charCodeAt(p++);
      if(c < 48 || c > 57) break;
      v = v*10 + (c - 48); any = true;
    }
    return any ? v : -1;
  }
  /** Desetinné číslo za `name` uvnitř krátkého tagu (parseFloat skončí na uvozovce).
      Chybějící atribut = 0, stejně jako dřív (null se v násobení chová jako 0). */
  function tagNum(tag, name){
    const i = tag.indexOf(name);
    return i < 0 ? 0 : parseFloat(tag.slice(i + name.length, i + name.length + 64));
  }

  /* ================================================================
     3b. Další formáty: STL, OBJ (+MTL)
     ================================================================ */

  const DEFAULT_HEX = '#B9BCB6';

  /** Rozliší barvy pro skupiny, které vlastní barvu nemají. */
  function autoHex(i, n){
    const h = (i * (360 / Math.max(3, n)) + 25) % 360;
    const s = 0.52, l = 0.56;
    const k = x => (x + h/30) % 12;
    const a = s * Math.min(l, 1-l);
    const f = x => Math.round(255 * (l - a * Math.max(-1, Math.min(k(x)-3, Math.min(9-k(x), 1)))));
    return '#' + [f(0),f(8),f(4)].map(v => v.toString(16).padStart(2,'0')).join('').toUpperCase();
  }

  function isBinarySTL(u8){
    if(u8.length < 84) return false;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    return 84 + dv.getUint32(80, true) * 50 === u8.length;
  }

  function parseSTLBinary(u8){
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const n = dv.getUint32(80, true);
    const positions = new Float32Array(n * 9);
    const attrs = new Uint16Array(n);
    for(let i = 0; i < n; i++){
      const o = 84 + i*50;
      for(let k = 0; k < 9; k++) positions[i*9+k] = dv.getFloat32(o + 12 + k*4, true);
      attrs[i] = dv.getUint16(o + 48, true);
    }

    // Některé programy (Magics, SolidWorks) ukládají barvu do atributu:
    // nejvyšší bit = platná, zbytek 3×5 bitů RGB.
    let coloured = 0;
    for(let i = 0; i < n; i++) if(attrs[i] & 0x8000) coloured++;

    let palette = [DEFAULT_HEX], faceExtruder = new Int32Array(n).fill(1);
    if(coloured > n * 0.5){
      const map = new Map();
      const fe = new Int32Array(n);
      for(let i = 0; i < n; i++){
        const a = attrs[i];
        let hex = DEFAULT_HEX;
        if(a & 0x8000){
          const r = Math.round(((a >> 10) & 31) * 255 / 31);
          const g = Math.round(((a >>  5) & 31) * 255 / 31);
          const bl = Math.round((a & 31) * 255 / 31);
          hex = '#' + [r,g,bl].map(v => v.toString(16).padStart(2,'0')).join('').toUpperCase();
        }
        if(!map.has(hex)) map.set(hex, map.size + 1);
        fe[i] = map.get(hex);
      }
      if(map.size <= 48){ palette = [...map.keys()]; faceExtruder = fe; }
    }

    return { positions, faceExtruder, palette,
             paletteMeta: palette.map((_,i) => ({ label: palette.length > 1 ? 'Barva ' + (i+1) : 'Model' })),
             stats:{ format:'STL', total:n, rendered:n, extruders:palette.length } };
  }

  function parseSTLAscii(text){
    const pts = [];
    const re = /vertex\s+(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)/g;
    let m;
    while((m = re.exec(text))) pts.push(+m[1], +m[2], +m[3]);
    const n = Math.floor(pts.length / 9);
    const positions = Float32Array.from(pts.slice(0, n*9));
    return { positions, faceExtruder: new Int32Array(n).fill(1),
             palette:[DEFAULT_HEX], paletteMeta:[{ label:'Model' }],
             stats:{ format:'STL', total:n, rendered:n, extruders:1 } };
  }

  /** newmtl -> barva z Kd */
  function parseMTL(text){
    const out = new Map();
    let cur = null;
    for(const raw of text.split('\n')){
      const line = raw.trim();
      if(line.startsWith('newmtl')){ cur = line.slice(6).trim(); out.set(cur, null); }
      else if(cur && /^Kd\s/.test(line)){
        const [r,g,b] = line.slice(2).trim().split(/\s+/).map(Number);
        if([r,g,b].every(v => isFinite(v))){
          const to = v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2,'0');
          out.set(cur, ('#' + to(r) + to(g) + to(b)).toUpperCase());
        }
      }
    }
    return out;
  }

  function parseOBJ(text, mtlText){
    const mtl = mtlText ? parseMTL(mtlText) : new Map();
    const V = [];
    const pos = growable(1 << 16);
    const fe = [];
    const matIdx = new Map();   // jméno -> index do palety (0-based)
    const matName = [];
    let cur = -1;

    const idx = tok => {
      const i = parseInt(tok, 10);
      return i < 0 ? V.length/3 + i : i - 1;
    };

    for(const raw of text.split('\n')){
      const line = raw.trim();
      if(line.length < 2 || line[0] === '#') continue;

      if(line[0] === 'v' && line[1] === ' '){
        const a = line.slice(2).trim().split(/\s+/);
        V.push(+a[0], +a[1], +a[2]);
      }
      else if(line[0] === 'f' && line[1] === ' '){
        const toks = line.slice(2).trim().split(/\s+/).map(t => idx(t.split('/')[0]));
        if(cur < 0){ cur = 0; matIdx.set('(bez materiálu)', 0); matName.push('(bez materiálu)'); }
        // polygon -> vějíř
        for(let k = 1; k + 1 < toks.length; k++){
          const tri = [toks[0], toks[k], toks[k+1]];
          if(tri.some(i => i < 0 || i*3+2 >= V.length)) continue;
          pos.room(9);
          for(const vi of tri){
            pos.a[pos.n++] = V[vi*3];
            pos.a[pos.n++] = V[vi*3+1];
            pos.a[pos.n++] = V[vi*3+2];
          }
          fe.push(cur + 1);
        }
      }
      else if(line.startsWith('usemtl')){
        const name = line.slice(6).trim() || '(bez materiálu)';
        if(!matIdx.has(name)){ matIdx.set(name, matName.length); matName.push(name); }
        cur = matIdx.get(name);
      }
    }

    if(!matName.length){ matName.push('Model'); }
    const palette = matName.map((nm, i) => mtl.get(nm) || (matName.length > 1 ? autoHex(i, matName.length) : DEFAULT_HEX));
    const paletteMeta = matName.map(nm => ({ label: nm, mix: mtlText ? null : 'barva odhadnuta' }));

    return { positions: pos.out().slice(), faceExtruder: Int32Array.from(fe),
             palette, paletteMeta,
             stats:{ format: mtlText ? 'OBJ + MTL' : 'OBJ', total: fe.length,
                     rendered: fe.length, extruders: palette.length } };
  }

  /* ================================================================
     3c. Rozcestník podle obsahu souboru
     ================================================================ */
  async function parseAny(arrayBuffer, fileName, onStep){
    const step = async m => { if(onStep){ onStep(m); await new Promise(r => setTimeout(r, 0)); } };
    const u8 = new Uint8Array(arrayBuffer);
    const name = (fileName || '').toLowerCase();
    const dec = new TextDecoder();

    const finish = m => ({ codeTally:new Map(), paletteMeta:m.palette.map(()=>({})), ...m });

    if(/\.(step|stp|iges|igs)$/.test(name))
      throw new Error('STEP a IGES jsou plošné popisy, ne síť trojúhelníků. Načti je do PrusaSliceru a ulož jako 3MF nebo STL.');

    // ZIP?
    if(u8[0] === 0x50 && u8[1] === 0x4B && u8[2] === 0x03 && u8[3] === 0x04){
      await step('rozbaluji archiv');
      const files = await readZip(arrayBuffer);
      const keys = Object.keys(files);

      if(keys.some(k => /3dmodel\.model$/i.test(k))) return parse3MF(files, onStep);

      const objKey = keys.find(k => /\.obj$/i.test(k));
      if(objKey){
        await step('čtu OBJ');
        const mtlKey = keys.find(k => /\.mtl$/i.test(k));
        return finish(parseOBJ(dec.decode(files[objKey]), mtlKey ? dec.decode(files[mtlKey]) : null));
      }
      const stlKey = keys.find(k => /\.stl$/i.test(k));
      if(stlKey){
        await step('čtu STL');
        const b = files[stlKey];
        return finish(isBinarySTL(b) ? parseSTLBinary(b) : parseSTLAscii(dec.decode(b)));
      }
      if(keys.some(k => /\.(step|stp)$/i.test(k)))
        throw new Error('V archivu je STEP. Ten je plošný popis, ne síť trojúhelníků — načti ho do PrusaSliceru a ulož jako 3MF nebo STL.');
      throw new Error('V archivu není 3MF, OBJ ani STL.');
    }

    if(isBinarySTL(u8)){ await step('čtu STL'); return finish(parseSTLBinary(u8)); }

    const head = dec.decode(u8.subarray(0, 2048));
    if(/^\s*solid/i.test(head) && /facet|vertex/i.test(head)){
      await step('čtu STL');
      return finish(parseSTLAscii(dec.decode(u8)));
    }
    if(/\.obj$/.test(name) || /^\s*(v|vn|vt|f|o|g|mtllib)\s/m.test(head)){
      await step('čtu OBJ');
      return finish(parseOBJ(dec.decode(u8), null));
    }
    if(/^ISO-10303/.test(head))
      throw new Error('STEP je plošný popis, ne síť trojúhelníků. Načti ho do PrusaSliceru a ulož jako 3MF nebo STL.');

    throw new Error('Neznámý formát. Umím 3MF, STL, OBJ a ZIP s OBJ+MTL.');
  }

  /** Prusa_Slicer_full_spectrum.json — fyzické i virtuální (míchané) extrudery. */
  function buildSpectrum(jsonText, fallback){
    const d = JSON.parse(jsonText);
    const byId = new Map();
    for(const e of d.physical_extruders || []) byId.set(e.id, { hex:e.color, virtual:false });
    for(const e of d.virtual_extruders || []) byId.set(e.id, { hex:e.color, virtual:true,
      mix:(e.components || []).map(c => Math.round(c.ratio*100) + ' % E' + c.extruder).join(' + ') });
    if(!byId.size) return null;

    const max = Math.max(...byId.keys());
    const pal = [], meta = [];
    for(let i = 1; i <= max; i++){
      const e = byId.get(i) || {};
      let h = (e.hex || '').trim();
      if(!/^#[0-9a-f]{6}$/i.test(h)) h = fallback[i-1] || '#CCCCCC';
      pal.push(h.toUpperCase());
      meta.push({ virtual:!!e.virtual, mix:e.mix || null });
    }
    return { pal, meta };
  }

  async function parse3MF(files, onStep){
    const step = async m => { if(onStep){ onStep(m); await new Promise(r => setTimeout(r, 0)); } };
    const dec = new TextDecoder();

    const modelKey = Object.keys(files).find(k => /3dmodel\.model$/i.test(k));
    if(!modelKey) throw new Error('V archivu chybí 3D/3dmodel.model — nevypadá to na 3MF.');

    const cfg = files['Metadata/Slic3r_PE.config']
      ? parseIni(dec.decode(files['Metadata/Slic3r_PE.config'])) : {};
    let palette = buildPalette(cfg);
    let paletteMeta = palette.map(() => ({ virtual:false, mix:null }));

    const fsKey = Object.keys(files).find(k => /full_spectrum\.json$/i.test(k));
    if(fsKey){
      try{
        const r = buildSpectrum(dec.decode(files[fsKey]), palette);
        if(r){ palette = r.pal; paletteMeta = r.meta; }
      }catch(e){ console.warn('full_spectrum.json se nepodařilo přečíst:', e); }
    }

    await step('čtu model');
    const text = dec.decode(files[modelKey]);

    // hlavička: jen prvních pár kilobajtů, ne celý soubor
    const head = text.slice(0, 4096);
    const metaOf = name => {
      const i = head.indexOf('name="' + name + '"');
      if(i < 0) return null;
      const a = head.indexOf('>', i) + 1;
      return head.slice(a, head.indexOf('<', a)).trim() || null;
    };
    const paintVersion = metaOf('slic3rpe:MmPaintingVersion');
    const appName = metaOf('Application');

    // rozsahy volumes -> výchozí extruder
    const volRanges = files['Metadata/Slic3r_PE_model.config']
      ? parseModelConfig(dec.decode(files['Metadata/Slic3r_PE_model.config']))
      : new Map();

    // transformace z build items
    const itemT = new Map();
    {
      const bs = text.lastIndexOf('<build');
      let p = bs;
      while(p >= 0){
        const i = text.indexOf('<item ', p);
        if(i < 0) break;
        const e = text.indexOf('>', i);
        const t = attrStr(text, i, e, 'transform="');
        const oid = attrStr(text, i, e, 'objectid="');
        if(t && oid) itemT.set(oid, t.trim().split(/\s+/).map(Number));
        p = e;
      }
    }

    const pos = growable(1 << 18);
    const exs = growable(1 << 16, Int32Array);
    const codeTally = new Map();
    const nodeCache = new Map();   // kód -> dekódovaný strom; kódy se hodně opakují
    let painted = 0, splits = 0, badCodes = 0, total = 0, maxExtruder = 1;

    // Po kolika trojúhelnících pustit prohlížeč nadechnout a ukázat postup.
    const YIELD_EVERY = 1 << 17;

    let op = 0, objIndex = 0;
    while(true){
      const os = text.indexOf('<object ', op);
      if(os < 0) break;
      const oe = text.indexOf('</object>', os);
      const objEnd = oe < 0 ? text.length : oe;
      const headEnd = text.indexOf('>', os);
      const id = attrStr(text, os, headEnd, 'id="');
      const t = itemT.get(id);
      // Zrcadlení (záporný determinant) obrátí směr trojúhelníků. Vrcholy se
      // pak zapisují v opačném pořadí, aby přední strana zůstala venku —
      // na tom závisí vykreslení průhledných barev.
      const flip = !!t && (t[0]*(t[4]*t[8] - t[5]*t[7])
                         - t[1]*(t[3]*t[8] - t[5]*t[6])
                         + t[2]*(t[3]*t[7] - t[4]*t[6])) < 0;
      const ranges = volRanges.get(id) || [];

      await step('objekt ' + (++objIndex) + ': vrcholy');

      /* Vrcholy rovnou do plochého pole (x,y,z,x,y,z…), už transformované.
         Každý atribut se hledá jen uvnitř svého tagu — hledání přes indexOf
         v celém textu by u chybějícího atributu prolezlo zbytek souboru.  */
      const vs = text.indexOf('<vertices>', os);
      const ve = text.indexOf('</vertices>', vs);
      const V = growable(Math.max(1024, ((ve - vs) / 40 | 0) * 3), Float64Array);
      let p = vs;
      while(true){
        const i = text.indexOf('<vertex ', p);
        if(i < 0 || i > ve) break;
        const e = text.indexOf('/>', i);
        const tag = text.slice(i, e);
        const x = tagNum(tag, 'x="'), y = tagNum(tag, 'y="'), z = tagNum(tag, 'z="');
        V.room(3);
        const n = V.n;
        // 3MF používá řádkovou konvenci: 12 čísel = 3×3 po řádcích, pak posun
        if(t){
          V.a[n]   = x*t[0] + y*t[3] + z*t[6] + t[9];
          V.a[n+1] = x*t[1] + y*t[4] + z*t[7] + t[10];
          V.a[n+2] = x*t[2] + y*t[5] + z*t[8] + t[11];
        } else { V.a[n] = x; V.a[n+1] = y; V.a[n+2] = z; }
        V.n += 3;
        p = e;
      }
      const VA = V.a, vCount = V.n / 3;
      const pt = k => [VA[k*3], VA[k*3+1], VA[k*3+2]];

      await step('objekt ' + objIndex + ': trojúhelníky');

      const ts = text.indexOf('<triangles>', ve);
      const te = text.indexOf('</triangles>', ts);
      // odhad počtu trojúhelníků jen pro procenta v onStep
      const estTri = Math.max(1, (te - ts) / 45);
      p = ts;
      let ti = 0;
      while(true){
        const i = text.indexOf('<triangle ', p);
        if(i < 0 || i > te) break;
        const e = text.indexOf('/>', i);
        const tag = text.slice(i, e);
        p = e;
        const idx = ti++;

        if(onStep && (idx & (YIELD_EVERY - 1)) === YIELD_EVERY - 1)
          await step('objekt ' + objIndex + ': trojúhelníky ' +
                     Math.min(99, Math.round(idx / estTri * 100)) + ' %');

        const ia = tagInt(tag, 'v1="'), ib = tagInt(tag, 'v2="'), ic = tagInt(tag, 'v3="');
        if(ia < 0 || ib < 0 || ic < 0 || ia >= vCount || ib >= vCount || ic >= vCount) continue;
        total++;

        let base = 1;
        for(const r of ranges) if(idx >= r.first && idx <= r.last) base = r.extruder;
        // pořadí pro zápis; dělení malování potřebuje původní ia, ib, ic
        const jb = flip ? ic : ib, jc = flip ? ib : ic;

        const ks = tag.indexOf('slic3rpe:mmu_segmentation="');
        let code = null;
        if(ks >= 0){
          const a0 = ks + 27;
          code = tag.slice(a0, tag.indexOf('"', a0));
        }

        if(!code){
          // nejčastější případ: nemalovaný trojúhelník, rovnou do bufferu
          if(base > maxExtruder) maxExtruder = base;
          pos.room(9);
          const n = pos.n, A = pos.a;
          A[n]   = VA[ia*3]; A[n+1] = VA[ia*3+1]; A[n+2] = VA[ia*3+2];
          A[n+3] = VA[jb*3]; A[n+4] = VA[jb*3+1]; A[n+5] = VA[jb*3+2];
          A[n+6] = VA[jc*3]; A[n+7] = VA[jc*3+1]; A[n+8] = VA[jc*3+2];
          pos.n += 9;
          exs.room(1); exs.a[exs.n++] = base;
          continue;
        }

        painted++;
        if(codeTally.size < 400) codeTally.set(code, (codeTally.get(code)||0) + 1);
        let node = nodeCache.get(code);
        if(!node){
          node = decodeSegmentation(code);
          if(nodeCache.size < 100000) nodeCache.set(code, node);
        }
        if(node.bad) badCodes++;

        if(!hasSplit(node)){
          // celý trojúhelník jednou barvou, nic se nedělí
          const ex = node.state === 0 ? base : node.state;
          if(ex > maxExtruder) maxExtruder = ex;
          pos.room(9);
          const n = pos.n, A = pos.a;
          A[n]   = VA[ia*3]; A[n+1] = VA[ia*3+1]; A[n+2] = VA[ia*3+2];
          A[n+3] = VA[jb*3]; A[n+4] = VA[jb*3+1]; A[n+5] = VA[jb*3+2];
          A[n+6] = VA[jc*3]; A[n+7] = VA[jc*3+1]; A[n+8] = VA[jc*3+2];
          pos.n += 9;
          exs.room(1); exs.a[exs.n++] = ex;
          continue;
        }

        splits++;
        const pieces = [];
        tessellate(node, [pt(ia), pt(ib), pt(ic)], pieces, 0);
        pos.room(pieces.length * 9);
        exs.room(pieces.length);
        for(const pc of pieces){
          const ex = pc.state === 0 ? base : pc.state;
          if(ex > maxExtruder) maxExtruder = ex;
          const pa = pc.tri[0];
          const pb = flip ? pc.tri[2] : pc.tri[1], pc2 = flip ? pc.tri[1] : pc.tri[2];
          const n = pos.n;
          pos.a[n]=pa[0];   pos.a[n+1]=pa[1]; pos.a[n+2]=pa[2];
          pos.a[n+3]=pb[0]; pos.a[n+4]=pb[1]; pos.a[n+5]=pb[2];
          pos.a[n+6]=pc2[0];pos.a[n+7]=pc2[1];pos.a[n+8]=pc2[2];
          pos.n += 9;
          exs.a[exs.n++] = ex;
        }
      }
      op = objEnd;
    }

    if(!total) throw new Error('V modelu nejsou žádné trojúhelníky.');
    while(palette.length < maxExtruder){
      palette.push('#CCCCCC');
      paletteMeta.push({ virtual:false, mix:null });
    }

    return {
      positions: pos.out().slice(),
      faceExtruder: exs.out().slice(),
      palette, paletteMeta,
      stats:{ format:'3MF', total, painted, splits, badCodes, paintVersion, appName,
              rendered: exs.n, extruders: palette.length,
              virtual: paletteMeta.filter(x => x.virtual).length },
      codeTally,
    };
  }

/* ---------------------------------------------------------------- *
 * Veřejné rozhraní                                                  *
 * ---------------------------------------------------------------- */

function computeBBox(positions) {
  const P = positions;
  if (!P.length) return { min:[0,0,0], max:[0,0,0], size:[0,0,0] };
  let mnx=Infinity, mny=Infinity, mnz=Infinity, mxx=-Infinity, mxy=-Infinity, mxz=-Infinity;
  for (let i = 0; i < P.length; i += 3) {
    if (P[i]   < mnx) mnx = P[i];   if (P[i]   > mxx) mxx = P[i];
    if (P[i+1] < mny) mny = P[i+1]; if (P[i+1] > mxy) mxy = P[i+1];
    if (P[i+2] < mnz) mnz = P[i+2]; if (P[i+2] > mxz) mxz = P[i+2];
  }
  return { min:[mnx,mny,mnz], max:[mxx,mxy,mxz],
           size:[mxx-mnx, mxy-mny, mxz-mnz] };
}

/**
 * @param {File|Blob|ArrayBuffer|Uint8Array} input
 * @param {{name?:string, onStep?:(msg:string)=>void}} [opts]
 */
async function parse(input, opts) {
  opts = opts || {};
  let name = opts.name || '';
  let buffer;

  if (typeof Blob !== 'undefined' && input instanceof Blob) {
    name = name || input.name || '';
    buffer = await input.arrayBuffer();
  } else if (input instanceof ArrayBuffer) {
    buffer = input;
  } else if (ArrayBuffer.isView(input)) {
    buffer = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
  } else {
    throw new Error('parse() čeká File, Blob, ArrayBuffer nebo TypedArray.');
  }

  const model = await parseAny(buffer, name, opts.onStep);
  if (!model.paletteMeta) model.paletteMeta = model.palette.map(() => ({}));
  while (model.paletteMeta.length < model.palette.length) model.paletteMeta.push({});
  model.bbox = computeBBox(model.positions);
  model.name = name;
  return model;
}

const api = {
  parse,
  computeBBox,
  // dílčí kusy, kdyby je někdo chtěl samostatně
  readZip, parseAny, parseOBJ, parseMTL,
  parseSTLBinary, parseSTLAscii, isBinarySTL,
  decodeSegmentation, tessellate,
  version: '1.2.0',
};

root.View3mf = Object.assign(root.View3mf || {}, api);
if (typeof module !== 'undefined' && module.exports) module.exports = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
