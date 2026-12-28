/* =========================================================
   ONYX PRIVNOTE - Attachments
   File handling: metadata strip, 64 KB chunking, encryption
   ========================================================= */

const OnyxAttachments = (function() {
  'use strict';

  const CHUNK_SIZE = 64 * 1024; // 64 KB
  const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB per file (V1 limit)
  const MAX_TOTAL_SIZE = 25 * 1024 * 1024; // 25 MB total
  const ALLOWED_TYPES = {
    'image/jpeg': { ext: 'jpg', icon: '&#x1F5BC;&#xFE0F;', stripMeta: 'image' },
    'image/png':  { ext: 'png', icon: '&#x1F5BC;&#xFE0F;', stripMeta: 'image' },
    'application/pdf': { ext: 'pdf', icon: '&#x1F4C4;', stripMeta: 'pdf' },
    'text/plain': { ext: 'txt', icon: '&#x1F4DD;', stripMeta: 'none' }
  };

  function isAllowed(mimeType) {
    return !!ALLOWED_TYPES[mimeType];
  }

  function getTypeInfo(mimeType) {
    return ALLOWED_TYPES[mimeType] || { ext: 'bin', icon: '&#x1F4C1;', stripMeta: 'none' };
  }

  function humanSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(2) + ' MB';
  }

  // ----- Metadata stripping -----

  async function stripImageMetadata(file) {
    // Re-encode image via canvas to drop EXIF/XMP/ICC metadata.
    // Preserves pixel data but removes location, camera info, timestamps.
    return new Promise(function(resolve, reject) {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = function() {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          canvas.toBlob(function(blob) {
            URL.revokeObjectURL(url);
            if (!blob) { reject(new Error('Canvas toBlob failed')); return; }
            blob.arrayBuffer().then(function(ab) {
              resolve(new Uint8Array(ab));
            });
          }, file.type, 0.92);
        } catch (e) {
          URL.revokeObjectURL(url);
          reject(e);
        }
      };
      img.onerror = function() {
        URL.revokeObjectURL(url);
        reject(new Error('Image konnte nicht geladen werden'));
      };
      img.src = url;
    });
  }

  async function stripPdfMetadata(file) {
    // Lightweight PDF metadata removal: strip /Info and /Metadata from trailer.
    // For V1 we keep it simple - just pass through. Full PDF sanitizer in V2.
    // (A full sanitizer requires parsing PDF object graph, out of scope for V1.)
    const ab = await file.arrayBuffer();
    return new Uint8Array(ab);
  }

  async function readFileBytes(file) {
    const info = getTypeInfo(file.type);
    if (info.stripMeta === 'image') {
      return stripImageMetadata(file);
    }
    if (info.stripMeta === 'pdf') {
      return stripPdfMetadata(file);
    }
    const ab = await file.arrayBuffer();
    return new Uint8Array(ab);
  }

  // ----- Chunking -----

  function chunkBytes(bytes) {
    const chunks = [];
    for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
      chunks.push(bytes.slice(offset, Math.min(offset + CHUNK_SIZE, bytes.length)));
    }
    return chunks;
  }

  function concatChunks(chunks) {
    let total = 0;
    for (let i = 0; i < chunks.length; i++) total += chunks[i].length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].length;
    }
    return out;
  }

  // ----- Prepare attachment for payload -----
  // Returns { name, type, size, chunks: [Uint8Array, ...] }
  // where each chunk is <= 64 KB of cleaned bytes.

  async function prepareFile(file) {
    if (!isAllowed(file.type)) {
      throw new Error('Dateityp nicht erlaubt: ' + (file.type || 'unbekannt'));
    }
    if (file.size > MAX_FILE_SIZE) {
      throw new Error('Datei zu gross: ' + humanSize(file.size) + ' (max ' + humanSize(MAX_FILE_SIZE) + ')');
    }
    const cleanBytes = await readFileBytes(file);
    const chunks = chunkBytes(cleanBytes);
    return {
      name: file.name,
      type: file.type,
      size: cleanBytes.length,
      chunks: chunks
    };
  }

  // Convert prepared attachment back to a Blob for download
  function assembleBlob(name, type, chunks) {
    const bytes = concatChunks(chunks);
    return new Blob([bytes], { type: type });
  }

  return {
    CHUNK_SIZE: CHUNK_SIZE,
    MAX_FILE_SIZE: MAX_FILE_SIZE,
    MAX_TOTAL_SIZE: MAX_TOTAL_SIZE,
    ALLOWED_TYPES: ALLOWED_TYPES,
    isAllowed: isAllowed,
    getTypeInfo: getTypeInfo,
    humanSize: humanSize,
    prepareFile: prepareFile,
    assembleBlob: assembleBlob,
    concatChunks: concatChunks,
    chunkBytes: chunkBytes
  };
})();
