// Minimal single-page PDF writer. It embeds the SAME JPEG bytes that are exported as the .jpg
// (DCTDecode, no re-encoding), so the PDF is pixel-identical to the JPG / preview.
// Page size = poster size (1 px = 0.75 pt), so there is no cropping and the aspect ratio is kept.

const enc = new TextEncoder();

export function jpegToPdf(jpegBytes, pxW, pxH, title = 'Hedayat Price List') {
  const pageW = +(pxW * 0.75).toFixed(2);
  const pageH = +(pxH * 0.75).toFixed(2);
  const chunks = [];
  const offsets = [];
  let length = 0;
  const push = (data) => {
    const bytes = typeof data === 'string' ? enc.encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const beginObj = (n) => { offsets[n] = length; push(`${n} 0 obj\n`); };

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A])); // binary marker comment

  beginObj(1); push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  beginObj(2); push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  beginObj(3);
  push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`);
  beginObj(4);
  push(`<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`);
  push(jpegBytes);
  push('\nendstream\nendobj\n');
  const content = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`;
  beginObj(5); push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
  beginObj(6); push(`<< /Title (${title.replace(/[()\\]/g, '')}) /Producer (Hedayat Price Updater) >>\nendobj\n`);

  const xrefPos = length;
  let xref = `xref\n0 7\n0000000000 65535 f \n`;
  for (let n = 1; n <= 6; n++) xref += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  push(xref);
  push(`trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return new Blob([out], { type: 'application/pdf' });
}
