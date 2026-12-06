import { defaultDatePrefix, type LeftoverLabel } from '../../contracts/print.ts';
import { check } from './problem.ts';

const windows1252 = new Map(Array.from({ length: 256 }, (_, byte) => [String.fromCharCode(byte), byte]));
const windows1252Extensions = '€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ';
for (const [index, value] of [...windows1252Extensions].entries()) {
  windows1252.delete(String.fromCharCode(0x80 + index));
  if (value !== '\0') windows1252.set(value, 0x80 + index);
}

function linesFor(text: string, width: number): string[] {
  const words = text.match(/[^ ]+-\b|[^ ]+| /g) ?? [];
  const lines = [];
  let line = '';
  for (let word of words) {
    if (line && line.length + word.length > width && word.length <= width) {
      lines.push(line.trimEnd());
      line = '';
    }
    if (!line && word === ' ') continue;
    while (line.length + word.length > width) {
      const fit = width - line.length;
      lines.push((line + word.slice(0, fit)).trimEnd());
      word = word.slice(fit);
      line = '';
    }
    line += word;
  }
  if (line) lines.push(line.trimEnd());
  return lines;
}

export function localIsoDate(date = new Date()): string {
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-');
}

function draw(text: string, size: number, y: number): string {
  const bytes = Array.from(text, (character) => {
    const byte = windows1252.get(character);
    check(byte !== undefined, 400, 'This template supports Western European text');
    return byte;
  });
  return `BT /F1 ${size} Tf 7 ${y} Td <${Buffer.from(bytes).toString('hex')}> Tj ET\n`;
}

export function renderLabel(payload: LeftoverLabel, today = localIsoDate()): Buffer {
  const title = payload.labelText.trim().replace(/\s+/g, ' ');
  const caption = `${payload.dateDescriptor?.trim() || defaultDatePrefix} ${payload.date ?? today}`;
  let stream: string | undefined;
  // Courier has a fixed advance of 0.6 times the font size.
  for (const size of [14, 12, 10]) {
    const lines = linesFor(title, Math.floor(139 / (0.6 * size)));
    if (lines.length * (size + 1) <= 47) {
      stream = lines.map((line, index) => draw(line, size, 55 - index * (size + 1))).join('');
      break;
    }
  }
  check(stream !== undefined, 400, 'Shorten the label text to fit the roll');
  stream += draw(caption, Number(Math.min(9, 138 / (0.6 * caption.length)).toFixed(2)), 7);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 153 72] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  return Buffer.from(pdf + `xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}
