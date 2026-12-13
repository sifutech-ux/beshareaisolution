'use strict';

(() => {
  const el = key => document.getElementById('harga-' + key);
  const dialog = el('dialog');
  const math = globalThis.BeShareHarga;
  if (!dialog || !math || !dialog.showModal) return;
  const source = document.createElement('canvas');
  const surface = el('select');
  const preview = el('output');
  const sourceCtx = source.getContext('2d', {willReadFrequently:true});
  let generation = 0, point = null, region = null, valid = false, scanning = false, scanAbort, activeWorker;
  let cells = [];

  // Only these immutable program/model files are fetched. No pixels leave this page.
  const cdn = 'https://cdn.jsdelivr.net/npm/';
  const lib = cdn + 'tesseract.js@5.1.1/dist/';
  const data = cdn + '@tesseract.js-data/eng@1.0.0/4.0.0_best_int/';
  const resources = [
    [lib + 'tesseract.min.js', 'GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F'],
    [lib + 'worker.min.js', 'zxn+VqofFzXpH99dUb3fa4ywoSBQJPy6/6oEaJHPlblZXr53a0g1Jl6720vgSzB7'],
    [cdn + 'tesseract.js-core@5.1.1/tesseract-core-lstm.wasm.js', 'EKWY5JDwphQoyxhvYU7eaCcyQ0EdV6fZK3L2vzfZcv2ichRdNd6pSnyWPNv6fMuR'],
    [data + 'eng.traineddata.gz', 'JI+fraGAoc5GBGIliuqzHRnP1nJyrukg5ggNSBv/TO+YOVj+6Te6XXQOx7ia10xq'],
  ];
  const report = message => { el('status').textContent = message; };
  function hidePreview() {
    preview.hidden = true;
    el('download').hidden = true;
    valid = false;
  }
  function clearReview() {
    hidePreview();
    el('review').hidden = true;
    cells = [];
    el('rows').replaceChildren();
  }
  function cancelScan() {
    scanAbort?.abort();
    activeWorker?.terminate();
    scanAbort = activeWorker = null;
    scanning = false;
  }
  function redraw() {
    surface.width = source.width; surface.height = source.height;
    const ctx = surface.getContext('2d');
    ctx.drawImage(source,0,0);
    ctx.fillStyle = '#265ffe33'; ctx.strokeStyle = '#2459ff'; ctx.lineWidth = Math.max(2,source.width / 320);
    if (region) {
      ctx.fillRect(region.x,region.y,region.w,region.h);
      ctx.strokeRect(region.x,region.y,region.w,region.h);
    } else if (point) {
      ctx.beginPath(); ctx.arc(point.x,point.y,ctx.lineWidth * 2.5,0,2 * Math.PI); ctx.stroke();
    }
    el('scan').disabled = !region || scanning;
  }

  el('open').addEventListener('click', () => {
    if (document.body.dataset.skrin === 'utama' && !dialog.open) dialog.showModal();
  });
  el('close').addEventListener('click', () => dialog.close());
  new MutationObserver(() => {
    if (document.body.dataset.skrin !== 'utama' && dialog.open) dialog.close();
  }).observe(document.body,{attributes:true,attributeFilter:['data-skrin']});
  dialog.addEventListener('close', () => {
    generation++; cancelScan(); clearReview();
    source.width = source.height = surface.width = surface.height = preview.width = preview.height = 1;
    el('file').value = ''; el('step').hidden = true; report('');
  });
  el('file').addEventListener('change', async event => {
    const file = event.currentTarget.files[0];
    const turn = ++generation; cancelScan(); clearReview();
    point = region = null; el('step').hidden = true;
    source.width = source.height = surface.width = surface.height = 1;
    if (!file) { report(''); return; }
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 8 * 1024 * 1024) {
      report('Pilih JPG, PNG atau WebP sehingga 8 MB.'); return;
    }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image(); img.src = url; await img.decode();
      if (turn !== generation || !dialog.open) return;
      const w = img.naturalWidth, h = img.naturalHeight;
      if (Math.min(w,h) < 64 || w * h > 12000000 || Math.max(w,h) > 4096) {
        report('Gunakan gambar antara 64 dan 4,096 piksel pada setiap sisi, sehingga 12 megapiksel.'); return;
      }
      source.width = w; source.height = h; sourceCtx.drawImage(img,0,0);
      redraw(); el('step').hidden = false; report('Pilih dua penjuru lajur harga pada gambar.');
    } catch { if (turn === generation) report('Gambar ini tak dapat dibuka. Cuba simpan semula sebagai PNG atau JPG.'); }
    finally { URL.revokeObjectURL(url); }
  });
  el('reset').addEventListener('click', () => {
    generation++; cancelScan(); clearReview(); point = region = null;
    redraw(); report('Pilih dua penjuru lajur harga pada gambar.');
  });
  surface.addEventListener('click', event => {
    if (scanning || region) return;
    const r = surface.getBoundingClientRect();
    const p = {x:Math.round((event.clientX-r.left-1)*source.width/(r.width-2)),y:Math.round((event.clientY-r.top-1)*source.height/(r.height-2))};
    p.x = Math.max(0,Math.min(source.width,p.x)); p.y = Math.max(0,Math.min(source.height,p.y));
    if (point) {
      const w = Math.abs(p.x-point.x), h = Math.abs(p.y-point.y);
      if (w >= 28 && h >= 20 && w <= 850) {
        region = {x:Math.min(p.x,point.x),y:Math.min(p.y,point.y),w,h};
        report('Semak kawasan biru, kemudian tekan Baca harga.');
      } else report('Kawasan terlalu kecil atau lebar. Pilih satu lajur sahaja.');
      point = null;
    } else { point = p; report('Sekarang pilih penjuru satu lagi.'); }
    redraw();
  });

  async function ocr(crop, rows, abort, notify) {
    const candidates = rows.filter(r => !r.blank);
    if (!candidates.length) return [];
    const strips = document.createElement('canvas');
    const factor = 2, band = Math.max(...candidates.map(r => (r.bottom-r.top)*factor)) + 12;
    if (band > 220 || band * candidates.length > 14000 || crop.width * factor * band * candidates.length > 14000000) throw new Error('layout');
    strips.width = crop.width * factor; strips.height = band * candidates.length;
    const sctx = strips.getContext('2d');
    sctx.fillStyle = '#fff'; sctx.fillRect(0,0,strips.width,strips.height);
    sctx.fillStyle = '#000';
    candidates.forEach((r,i) => {
      for (let y = r.y1; y < r.y2; y++) for (let x = r.left; x < r.right; x++) {
        if (math.ink(crop.data,(y*crop.width+x)*4))
          sctx.fillRect((x-r.left+4)*factor,i*band+5+(y-r.y1)*factor,factor,factor);
      }
    });
    const assets = await Promise.all(resources.map(async ([url,integrity]) => {
      const response = await fetch(url,{integrity:'sha384-'+integrity,credentials:'omit',signal:abort});
      if (!response.ok) throw new Error('download');
      return response.blob();
    }));
    if (abort.aborted) throw new Error('aborted');
    const urls = assets.map((blob,i) => URL.createObjectURL(new Blob([blob],{type:i===3 ? 'application/gzip':'application/javascript'})));
    const bridge = URL.createObjectURL(new Blob([`
      const fetchFile = self.fetch.bind(self);
      self.fetch = (url, options) => {
        if (String(url).startsWith("data:application/octet-stream;base64,")) return fetchFile(url,options);
        if (String(url) !== ${JSON.stringify(data+'eng.traineddata.gz')}) throw Error("Unexpected OCR request");
        return fetchFile(${JSON.stringify(urls[3])}, options);
      };
      importScripts(${JSON.stringify(urls[1])});
    `],{type:'application/javascript'}));
    let worker;
    const clear = () => { worker?.terminate(); };
    abort.addEventListener('abort',clear,{once:true});
    try {
      const runtime = await import(urls[0]);
      const engine = runtime.default || globalThis.Tesseract;
      if (!engine?.createWorker || abort.aborted) throw new Error('runtime');
      worker = await engine.createWorker('eng',1,{
        workerPath:bridge,workerBlobURL:false,corePath:urls[2]+'#core.js',langPath:data,cacheMethod:'none',
        logger: state => { if (state.status === 'recognizing text') notify('Membaca harga… ' + Math.round(100 * state.progress) + '%'); },
        errorHandler: () => {},
      });
      if (abort.aborted) throw new Error('aborted');
      activeWorker = worker;
      await worker.setParameters({tessedit_pageseg_mode:'6',tessedit_char_whitelist:'RM0123456789., '});
      const {data:result} = await worker.recognize(strips,{}, {text:true,blocks:true});
      const recognized = Array.from({length:candidates.length}, () => []);
      for (const block of result.blocks || []) for (const par of block.paragraphs || []) for (const line of par.lines || []) {
        const idx = Math.floor((line.bbox.y0 + line.bbox.y1) / (2 * band));
        recognized[idx]?.push(line.text.trim());
      }
      return candidates.map((r,i) => [r,recognized[i].join(' ')]);
    } finally {
      clear(); if (activeWorker === worker) activeWorker = null;
      abort.removeEventListener('abort',clear); [bridge,...urls].forEach(url => URL.revokeObjectURL(url));
    }
  }

  el('scan').addEventListener('click', async () => {
    if (scanning || !region) return;
    clearReview();
    const turn = generation;
    const crop = sourceCtx.getImageData(region.x,region.y,region.w,region.h);
    const rows = math.grid(crop);
    if (rows.length === 0) {
      report('Garisan baris tak cukup jelas. Pilih semula lajur, termasuk garisan paling atas dan bawah.');
      return;
    }
    if (rows.every(r => r.blank)) { report('Tiada harga kelihatan dalam lajur ini.'); return; }
    scanning = true; el('scan').disabled = true;
    const controller = new AbortController(); scanAbort = controller;
    report('Menyiapkan pembaca gambar pada peranti ini…');
    let timer;
    let values = [];
    try {
      values = await Promise.race([
        ocr(crop,rows,controller.signal,m => {if (turn === generation) report(m);}),
        new Promise((_,reject) => { timer = setTimeout(() => {controller.abort(); reject(new Error('timeout'));},45000); }),
      ]);
    } catch { /* Manual corrections remain available even when OCR is unavailable. */ }
    finally { clearTimeout(timer); if (turn === generation) cancelScan(); }
    if (turn !== generation || !dialog.open) return;
    const map = new Map(values);
    renderRows(rows,map);
    el('review').hidden = false;
    refreshRows();
    redraw();
    report(values.some(([,v]) => v) ? 'Semak angka sebelum buat pratonton.' : 'Bacaan automatik tak tersedia. Isi harga asal yang kelihatan pada gambar, atau cuba Baca harga semula.');
    el('review').scrollIntoView({block:'start'});
  });
  function make(tag,text) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    return node;
  }
  function renderRows(rows,map) {
    cells = rows.map((row,i) => {
      const tr = make('tr'); tr.append(make('td',String(i+1)));
      const toggle = make('input'); toggle.type = 'checkbox'; toggle.checked = !row.blank; toggle.disabled = row.blank;
      toggle.setAttribute('aria-label','Ubah baris '+(i+1));
      const inp = make('input'); inp.type = 'text'; inp.inputMode = 'decimal'; inp.value = map.get(row) || '';
      inp.maxLength = 15; inp.setAttribute('aria-label','Harga asal baris '+(i+1));
      const t1 = make('td'), t2 = make('td'), next = make('td','—');
      if (row.blank) t2.textContent = 'Kosong'; else t2.append(inp);
      t1.append(toggle); tr.append(t1,t2,next); el('rows').append(tr);
      inp.addEventListener('input',refreshRows); toggle.addEventListener('change',refreshRows);
      return {row,toggle,inp,next};
    });
  }
  function calculations() {
    const amount = el('amount').value, subtract = el('op').value === 'subtract';
    return cells.filter(c => c.toggle.checked).map(c => ({...c,value:math.change(c.inp.value,amount,subtract)}));
  }
  function refreshRows() {
    hidePreview();
    for (const c of cells) { c.next.textContent = '—'; c.inp.removeAttribute('aria-invalid'); }
    for (const c of calculations()) {
      c.next.textContent = c.value ?? 'Semak';
      if (c.value === null) c.inp.setAttribute('aria-invalid','true');
    }
  }
  el('amount').addEventListener('input',refreshRows);
  el('op').addEventListener('change',refreshRows);
  function paint(ctx, {row:r,value}) {
    const x = region.x, y = region.y;
    const px = Math.max(0,r.left-2), right = Math.min(region.w,r.right+1);
    const py = Math.max(r.top,r.y1-2), bottom = Math.min(r.bottom,r.y2+2);
    const size = Math.max(8,Math.round((r.y2-r.y1)*1.29));
    const maxWidth = right - 1;
    ctx.font = 'bold '+size+'px Arial, sans-serif';
    const width = ctx.measureText(value).width;
    if (width > maxWidth * 1.15) throw new Error('fit');
    const left = Math.min(px,Math.max(1,right-Math.ceil(width)-2));
    const sample = sourceCtx.getImageData(x + (px > 3 ? 2 : region.w-1), y+py, 1,bottom-py);
    const reds = [], greens = [], blues = [];
    for (let i=0;i<sample.data.length;i+=4) {
      reds.push(sample.data[i]); greens.push(sample.data[i+1]); blues.push(sample.data[i+2]);
    }
    const med = a => a.sort((a,b)=>a-b)[Math.floor(a.length/2)];
    const rgb = [med(reds),med(greens),med(blues)];
    if (Math.max(...rgb) < 145) throw new Error('background');
    ctx.save(); ctx.beginPath(); ctx.rect(x+left,y+py,right-left,bottom-py); ctx.clip();
    ctx.fillStyle = 'rgb('+rgb.join(',')+')'; ctx.fillRect(x+left,y+py,right-left,bottom-py);
    ctx.fillStyle = '#111'; ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(value,x+right-1,y+r.y2,Math.max(1,right-left-1));
    ctx.restore();
  }
  el('preview-button').addEventListener('click', () => {
    hidePreview();
    const rows = calculations();
    if (!rows.length || rows.some(r => r.value === null)) {
      report('Semak amaun dan semua harga asal yang dipilih. Harga baharu tidak boleh negatif.');
      return;
    }
    preview.width = source.width; preview.height = source.height;
    const ctx = preview.getContext('2d'); ctx.drawImage(source,0,0);
    try { rows.forEach(r => paint(ctx,r)); }
    catch { report('Harga baharu tak muat atau latar terlalu gelap. Pilih semula lajur atau nyahpilih baris yang tak sesuai.'); return; }
    valid = true; preview.hidden = false; el('download').hidden = false;
    report(rows.length + ' harga diubah. Bandingkan pratonton sebelum muat turun.');
    preview.scrollIntoView({block:'start'});
  });
  el('download').addEventListener('click', () => {
    const turn = generation;
    if (!valid) return;
    preview.toBlob(blob => {
      if (!blob || !valid || turn !== generation || !dialog.open) return;
      const link = make('a'); link.href = URL.createObjectURL(blob); link.download = 'senarai-harga-baharu.png';
      link.click(); setTimeout(() => URL.revokeObjectURL(link.href),1000);
    },'image/png');
  });
})();
