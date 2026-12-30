/* Carries the EXIF block (camera, lens, date, exposure) from the original JPEG to the exported one. */
(() => {
'use strict';
// Returns the APP1 Exif segment with orientation set to "normal", because pixels are exported upright.
async function read(file) {
  try {
    const d = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
    if (d[0] !== 0xFF || d[1] !== 0xD8) return null;
    for (let i = 2; i + 4 < d.length && d[i] === 0xFF && d[i + 1] !== 0xDA;) {
      const len = d[i + 2] << 8 | d[i + 3], end = i + 2 + len;
      if (d[i + 1] === 0xE1 && String.fromCharCode(...d.subarray(i + 4, i + 8)) === 'Exif' && end <= d.length) {
        const seg = d.slice(i, end), v = new DataView(seg.buffer), t = 10, le = v.getUint16(t) === 0x4949;
        const ifd = t + v.getUint32(t + 4, le), n = v.getUint16(ifd, le);
        for (let k = 0; k < n; k++) {
          const e = ifd + 2 + k * 12;
          if (v.getUint16(e, le) === 0x0112) v.setUint16(e + 8, 1, le);
        }
        // Drop the link to IFD1: its embedded thumbnail still shows the ungraded photo.
        v.setUint32(ifd + 2 + n * 12, 0, le);
        return seg;
      }
      i = end;
    }
  } catch { /* unreadable metadata is never a reason to fail */ }
  return null;
}
async function attach(jpeg, seg) {
  if (!seg) return jpeg;
  return new Blob([jpeg.slice(0, 2), seg, jpeg.slice(2)], { type: 'image/jpeg' });
}
globalThis.Exif = { read, attach };
})();
