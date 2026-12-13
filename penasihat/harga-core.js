'use strict';

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BeShareHarga = factory();
})(globalThis, () => {
  const normalize = value => String(value).trim();
  const read = value => {
    const match = /^(?:RM\s*)?((?:\d{1,3}(?:,\d{3})+|\d{1,7}))(?:\.(\d{1,2}))?$/i.exec(normalize(value));
    if (!match) return null;
    const cents = Number(match[1].replaceAll(',', '')) * 100 + Number((match[2] || '').padEnd(2, '0'));
    return cents <= 999999999 ? cents : null;
  };
  const format = (value, orig = '') => {
    const digits = Math.floor(value / 100).toString();
    const prefix = /^RM\s*/i.exec(normalize(orig))?.[0] || '';
    const whole = orig.includes(',') ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : digits;
    return prefix + whole + '.' + String(value % 100).padStart(2, '0');
  };
  function change(value, amount, minus) {
    const before = read(value);
    const delta = read(amount);
    if (before === null || delta === null || delta < 1) return null;
    const final = before + (minus ? -delta : delta);
    return final < 0 || final > 999999999 ? null : format(final, value);
  }
  const ink = (pix, pos) => pix[pos + 3] > 0 && Math.max(pix[pos], pix[pos + 1], pix[pos + 2]) < 132;
  function grid(data) {
    const {width:w, height:h, data:p} = data;
    const margin = Math.max(2, Math.floor(w * .06));
    const bands = [];
    for (let y = 0; y < h; y++) {
      let dark = 0;
      for (let x = margin; x < w - margin; x++) {
        const n = (y * w + x) * 4;
        if (Math.max(p[n],p[n+1],p[n+2]) < 176 && p[n+3] > 0) dark++;
      }
      if (dark < (w - 2 * margin) * .75) continue;
      if (bands.length && y <= bands.at(-1)[1] + 1) bands.at(-1)[1] = y;
      else bands.push([y,y]);
    }
    if (bands.length < 2 || bands.length > 121) return [];
    // A missing printed rule is reconstructable only in a mostly uniform table.
    const intervals = bands.slice(1).map((band,i) => band[0]-bands[i][0]).sort((a,b)=>a-b);
    const pitch = intervals[Math.floor(intervals.length/2)];
    if (intervals.length >= 8 && pitch >= 12 && intervals.filter(gap => Math.abs(gap-pitch) <= pitch*.14).length/intervals.length >= .72) {
      for (let i=bands.length-1;i>0;i--) {
        const span = bands[i][0]-bands[i-1][0];
        const parts = Math.round(span/pitch);
        if (parts < 2 || parts > 3 || Math.abs(span/parts-pitch) > pitch*.12) continue;
        for (let k=parts-1;k>=1;k--) {
          const y = Math.round(bands[i-1][0]+span*k/parts);
          bands.splice(i,0,[y,y]);
        }
      }
    }
    const rows = [];
    for (let i = 0; i < bands.length - 1; i++) {
      const top = bands[i][1] + 1, bottom = bands[i + 1][0];
      if (bottom - top < 9) return [];
      let left = w, right = 0, y1 = h, y2 = 0, count = 0;
      for (let y = top; y < bottom; y++) {
        let dark = 0;
        for (let x = 0; x < w; x++) if (ink(p, (y * w + x) * 4)) dark++;
        if (!dark) continue;
        for (let x = 0; x < w; x++) {
          if (!ink(p, (y * w + x) * 4)) continue;
          if (x < margin || x >= w - margin) {
            let vertical = 0;
            for (let yy = top; yy < bottom; yy++) if (ink(p,(yy * w + x) * 4)) vertical++;
            if (vertical > (bottom - top) * .76) continue;
          }
          left = Math.min(left,x); right = Math.max(right,x + 1);
          y1 = Math.min(y1,y); y2 = Math.max(y2,y + 1); count++;
        }
      }
      rows.push({top,bottom,left,right,y1,y2,blank:count < 4});
    }
    return rows;
  }
  return { read, format, change, grid, ink };
});
