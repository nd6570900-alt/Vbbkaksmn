import { PDFDocument } from 'pdf-lib';

export const A4 = [595.28, 841.89];
const MARGIN = 24;

/**
 * images: [{ bytes: Uint8Array, type: 'png' | 'jpg' }]
 * pageSize: 'a4' (image centred on A4) or 'fit' (page matches the image)
 */
export async function buildPdf(images, pageSize = 'a4', onPage) {
  if (!images.length) throw new Error('No images selected');
  const doc = await PDFDocument.create();

  for (const [index, { bytes, type }] of images.entries()) {
    // Pause between pages so the screen can redraw the progress bar.
    await new Promise((resolve) => setTimeout(resolve, 0));
    onPage?.(index);
    const img = type === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);

    if (pageSize === 'fit') {
      const page = doc.addPage([img.width, img.height]);
      page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
      continue;
    }

    // Turn the page sideways for wide images.
    const [w, h] = img.width > img.height ? [A4[1], A4[0]] : A4;
    const page = doc.addPage([w, h]);
    const scale = Math.min((w - 2 * MARGIN) / img.width, (h - 2 * MARGIN) / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    page.drawImage(img, { x: (w - dw) / 2, y: (h - dh) / 2, width: dw, height: dh });
  }
  return doc.save();
}
