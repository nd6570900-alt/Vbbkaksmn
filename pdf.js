// Small PDF writer: one page in memory at a time, optional AES-256 password lock.
const A4 = [595.28, 841.89];

const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const n = (v) => Number(v.toFixed(3));
function join(...parts) {
  const out = new Uint8Array(parts.reduce((t, p) => t + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// PDF 2.0 password hash (revision 6).
function hash(c, pw, salt, udata) {
  let k = c.sha256(join(pw, salt, udata));
  for (let round = 1; ; round++) {
    const unit = join(pw, k, udata);
    const many = new Uint8Array(unit.length * 64);
    for (let i = 0; i < 64; i++) many.set(unit, i * unit.length);
    const e = c.aesCbc(k.slice(0, 16), k.slice(16, 32), many, false);
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += e[i];
    k = [c.sha256, c.sha384, c.sha512][sum % 3](e);
    if (round >= 64 && e[e.length - 1] <= round - 32) return k.slice(0, 32);
  }
}

function lock(c, password) {
  const pw = ascii(password).slice(0, 127);
  const key = c.random(32);
  const zero = new Uint8Array(16);
  const none = new Uint8Array(0);
  const entry = (udata) => {
    const check = c.random(8);
    const keySalt = c.random(8);
    return [
      join(hash(c, pw, check, udata), check, keySalt),
      c.aesCbc(hash(c, pw, keySalt, udata), zero, key, false),
    ];
  };
  const [u, ue] = entry(none);
  const [o, oe] = entry(u);
  const perms = c.aesCbc(key, zero, join(
    Uint8Array.of(0xfc, 255, 255, 255, 255, 255, 255, 255), ascii('Tadb'), c.random(4)), false);
  return {
    dict: `<< /Filter /Standard /V 5 /R 6 /Length 256 /P -4 /StmF /StdCF /StrF /StdCF
/CF << /StdCF << /CFM /AESV3 /Length 32 /AuthEvent /DocOpen >> >>
/U <${hex(u)}> /UE <${hex(ue)}> /O <${hex(o)}> /OE <${hex(oe)}> /Perms <${hex(perms)}> >>`,
    encrypt: (data) => {
      const iv = c.random(16);
      return join(iv, c.aesCbc(key, iv, data, true));
    },
  };
}

/**
 * sheetCount: number of PDF pages (no limit)
 * getSheet(i): async, returns [{ jpeg, width, height, signed }] (1 or 2 pictures per page)
 * write(bytes): async, receives the file piece by piece
 */
export async function writePdf({
  sheetCount, getSheet, write, crypto, password = '', marginMm = 12,
  watermark = '', opacity = 0.6, bw = false, signature = [],
}) {
  if (!sheetCount) throw new Error('No pages to export');
  const security = password ? lock(crypto, password) : null;
  const offsets = [];
  let position = 0;
  let next = 6; // 1-5 are fixed objects
  const put = async (bytes) => { await write(bytes); position += bytes.length; };
  const object = async (id, body) => {
    offsets[id] = position;
    await put(ascii(`${id} 0 obj\n${body}\nendobj\n`));
  };
  const stream = async (id, dict, data) => {
    const body = security ? security.encrypt(data) : data;
    offsets[id] = position;
    await put(ascii(`${id} 0 obj\n<< ${dict} /Length ${body.length} >>\nstream\n`));
    await put(body);
    await put(ascii('\nendstream\nendobj\n'));
  };

  await put(join(ascii('%PDF-1.7\n%'), Uint8Array.of(0xe2, 0xe3, 0xcf, 0xd3, 10)));
  await object(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  await object(4, `<< /Type /ExtGState /ca ${n(opacity)} >>`);
  await object(5, '<< /Type /ExtGState /BM /Saturation >>');

  const margin = (marginMm * 72) / 25.4;
  const text = watermark.replace(/[^\x20-\x7e]/g, '?');
  const kids = [];

  for (let s = 0; s < sheetCount; s++) {
    const pictures = await getSheet(s);
    const two = pictures.length === 2;
    const wide = !two && pictures[0].width > pictures[0].height;
    const [w, h] = wide ? [A4[1], A4[0]] : A4;
    const boxW = w - 2 * margin;
    const gap = two ? 12 : 0;
    const boxH = (h - 2 * margin - gap) / pictures.length;
    let content = '';
    const names = [];

    for (const [i, p] of pictures.entries()) {
      const id = next++;
      await stream(id, `/Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, p.jpeg);
      names.push(`/I${i} ${id} 0 R`);
      const scale = Math.min(boxW / p.width, boxH / p.height);
      const dw = p.width * scale;
      const dh = p.height * scale;
      const x = margin + (boxW - dw) / 2;
      const y = h - margin - (i + 1) * boxH - i * gap + (boxH - dh) / 2;
      content += `q ${n(dw)} 0 0 ${n(dh)} ${n(x)} ${n(y)} cm /I${i} Do Q\n`;
      if (bw) content += `q /BW gs 0.5 g ${n(x - 0.5)} ${n(y - 0.5)} ${n(dw + 1)} ${n(dh + 1)} re f Q\n`;
      if (p.signed && signature.length) {
        // Signature points are 0..1 inside a 2:1 box, measured from the top left.
        const sw = Math.min(dw * 0.4, 180);
        const sh = sw / 2;
        const left = x + dw - sw - 8;
        const top = y + 8 + sh;
        content += 'q 1.8 w 1 J 1 j 0 0.45 0.25 RG\n';
        for (const line of signature) {
          line.forEach(([px, py], j) => {
            content += `${n(left + px * sw)} ${n(top - py * sh)} ${j ? 'l' : 'm'}\n`;
          });
          content += 'S\n';
        }
        content += 'Q\n';
      }
    }

    if (text) {
      const size = Math.min(60, (w * 0.9) / (text.length * 0.68));
      const half = (text.length * 0.68 * size) / 2;
      const cos = Math.cos(Math.PI / 6);
      const sin = Math.sin(Math.PI / 6);
      const escaped = text.replace(/[\\()]/g, '\\$&');
      content += `q /WM gs 0.25 g BT /F1 ${n(size)} Tf ${n(cos)} ${n(sin)} ${n(-sin)} ${n(cos)} ${n(w / 2 - half * cos)} ${n(h / 2 - half * sin)} Tm (${escaped}) Tj ET Q\n`;
    }

    const contentId = next++;
    await stream(contentId, '', ascii(content));
    const pageId = next++;
    await object(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(w)} ${n(h)}] /Contents ${contentId} 0 R
/Resources << /XObject << ${names.join(' ')} >> /Font << /F1 3 0 R >> /ExtGState << /WM 4 0 R /BW 5 0 R >> >> >>`);
    kids.push(`${pageId} 0 R`);
  }

  await object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  await object(2, `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(' ')}] >>`);
  let trailer = '';
  if (security) {
    const encryptId = next++;
    await object(encryptId, security.dict);
    const fileId = hex(crypto.random(16));
    trailer = ` /Encrypt ${encryptId} 0 R /ID [<${fileId}> <${fileId}>]`;
  }
  const xref = position;
  let table = `xref\n0 ${next}\n0000000000 65535 f \n`;
  for (let id = 1; id < next; id++) table += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  await put(ascii(`${table}trailer\n<< /Size ${next} /Root 1 0 R${trailer} >>\nstartxref\n${xref}\n%%EOF\n`));
}
