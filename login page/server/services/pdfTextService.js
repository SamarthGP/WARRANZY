import zlib from 'node:zlib';

function decodePdfLiteral(str) {
  return str
    .replace(/\\([0-7]{1,3})/g, (_, oct) =>
      String.fromCharCode(parseInt(oct, 8))
    )
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\\t/g, ' ')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function decodePdfHex(hex) {
  const cleaned = hex.replace(/\s+/g, '');
  if (cleaned.length < 2) return '';
  const padded = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;
  const buf = Buffer.from(padded, 'hex');
  // Handle UTF-16BE BOM if present
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < buf.length; i += 2) {
      out += String.fromCharCode((buf[i] << 8) | buf[i + 1]);
    }
    return out;
  }
  return buf.toString('latin1');
}

function extractTextOperators(content) {
  const chunks = [];
  // Match "(text) Tj", "<hex> Tj", and "[(text1) -20 (text2)] TJ" operators
  const tjRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj|<([0-9A-Fa-f\s]+)>\s*Tj/g;
  let match;
  while ((match = tjRegex.exec(content)) !== null) {
    if (match[1] !== undefined) {
      chunks.push(decodePdfLiteral(match[1]));
    } else if (match[2] !== undefined) {
      chunks.push(decodePdfHex(match[2]));
    }
  }

  const tjArrayRegex = /\[([^\]]*)\]\s*TJ/g;
  while ((match = tjArrayRegex.exec(content)) !== null) {
    const inner = match[1];
    const partRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)|<([0-9A-Fa-f\s]+)>|(-?\d+(?:\.\d+)?)/g;
    let part;
    const lineParts = [];
    while ((part = partRegex.exec(inner)) !== null) {
      if (part[1] !== undefined) {
        lineParts.push(decodePdfLiteral(part[1]));
      } else if (part[2] !== undefined) {
        lineParts.push(decodePdfHex(part[2]));
      } else if (part[3] !== undefined && Number(part[3]) <= -150) {
        if (lineParts.length > 0 && !String(lineParts[lineParts.length - 1]).endsWith(' ')) {
          lineParts.push(' ');
        }
      }
    }
    if (lineParts.length > 0) {
      chunks.push(lineParts.join(''));
    }
  }

  return chunks.join('\n');
}

function inflatePdfStream(rawStream) {
  try {
    return zlib.inflateSync(rawStream).toString('latin1');
  } catch {
    try {
      return zlib.inflateRawSync(rawStream).toString('latin1');
    } catch {
      return rawStream.toString('latin1');
    }
  }
}

/**
 * Extract PNG uncompressed/compressed tEXt or iTXt text chunks if an image carries embedded OCR/metadata.
 */
export function extractEmbeddedImageText(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return '';
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!buffer.subarray(0, 8).equals(pngSig)) return '';

  const texts = [];
  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > buffer.length) break;

    if (type === 'tEXt') {
      const raw = buffer.subarray(dataStart, dataEnd).toString('utf8');
      const sep = raw.indexOf('\0');
      if (sep !== -1) texts.push(raw.slice(sep + 1));
    } else if (type === 'zTXt') {
      const chunk = buffer.subarray(dataStart, dataEnd);
      const sep = chunk.indexOf(0);
      if (sep !== -1 && chunk.length > sep + 2) {
        try {
          const val = zlib.inflateSync(chunk.subarray(sep + 2)).toString('utf8');
          texts.push(val);
        } catch {
          // Ignore malformed zTXt chunk
        }
      }
    }
    offset = dataEnd + 4; // skip CRC
  }
  return texts.join('\n').trim();
}

/**
 * Lightweight zero-dependency PDF text extractor supporting uncompressed
 * and FlateDecode-compressed PDF text streams for attached invoice receipts.
 */
export function extractTextFromPdfBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return '';
  }

  const headerProbe = buffer.subarray(0, 1024).toString('latin1');
  if (!headerProbe.includes('%PDF-')) {
    return '';
  }

  const latin = buffer.toString('latin1');
  const collected = [];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\n?endstream/g;
  let match;

  while ((match = streamRegex.exec(latin)) !== null) {
    const rawStream = Buffer.from(match[1], 'latin1');
    const textStream = inflatePdfStream(rawStream);
    const extracted = extractTextOperators(textStream);
    if (extracted) {
      collected.push(extracted);
    }
  }

  // Fallback scan on full PDF body if streams used inline Tj without standard delimiters
  if (collected.length === 0) {
    const fallback = extractTextOperators(latin);
    if (fallback) collected.push(fallback);
  }

  return collected
    .join('\n')
    .split(/\r?\n/)
    .map((line) => line.replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}
