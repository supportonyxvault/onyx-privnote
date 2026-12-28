/* =========================================================
   ONYX PRIVNOTE - Crypto Core
   AES-256-GCM via WebCrypto API (native, no external libs)
   ========================================================= */

const OnyxCrypto = (function() {
  'use strict';

  const subtle = (window.crypto && window.crypto.subtle) ? window.crypto.subtle : null;

  window.OnyxCryptoReady = !!subtle; if (false && !subtle) {
    throw new Error('WebCrypto API nicht verfügbar. Bitte modernen Browser nutzen (Chrome, Firefox, Safari, Edge, Tor Browser).');
  }

  // ----- Random -----

  function randomBytes(n) {
    const buf = new Uint8Array(n);
    window.crypto.getRandomValues(buf);
    return buf;
  }

  // ----- Hex encoding -----

  function bytesToHex(bytes) {
    const hex = [];
    for (let i = 0; i < bytes.length; i++) {
      hex.push(bytes[i].toString(16).padStart(2, '0'));
    }
    return hex.join('');
  }

  function hexToBytes(hex) {
    if (hex.length % 2 !== 0) throw new Error('Ungültige Hex-Laenge');
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < hex.length; i += 2) {
      bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
    }
    return bytes;
  }

  // ----- Base64 (standard) -----

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  // ----- Key generation -----

  async function generateAesKey() {
    // Generate 32 random bytes = 256 bit
    return randomBytes(32);
  }

  async function importAesKey(keyBytes) {
    return subtle.importKey(
      'raw',
      keyBytes,
      { name: 'AES-GCM' },
      false,
      ['encrypt', 'decrypt']
    );
  }

  // ----- Password derivation (PBKDF2 -> AES key wrap) -----
  // When optional password is used, we wrap the AES key with another key
  // derived from the password via PBKDF2 (600k iterations, matching OWASP 2023+).

  async function deriveKeyFromPassword(password, salt) {
    const pwBytes = new TextEncoder().encode(password);
    const pwKey = await subtle.importKey(
      'raw', pwBytes, { name: 'PBKDF2' }, false, ['deriveKey']
    );
    return subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: salt,
        iterations: 600000,
        hash: 'SHA-256'
      },
      pwKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  // ----- Encrypt / Decrypt -----

  async function encrypt(plaintextBytes, keyBytes) {
    const key = await importAesKey(keyBytes);
    const nonce = randomBytes(12); // 96 bit GCM nonce
    const ciphertext = await subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, tagLength: 128 },
      key,
      plaintextBytes
    );
    // Prepend nonce to ciphertext for storage
    const out = new Uint8Array(nonce.length + ciphertext.byteLength);
    out.set(nonce, 0);
    out.set(new Uint8Array(ciphertext), nonce.length);
    return out;
  }

  async function decrypt(ciphertextWithNonce, keyBytes) {
    const key = await importAesKey(keyBytes);
    const nonce = ciphertextWithNonce.slice(0, 12);
    const ct = ciphertextWithNonce.slice(12);
    const plaintext = await subtle.decrypt(
      { name: 'AES-GCM', iv: nonce, tagLength: 128 },
      key,
      ct
    );
    return new Uint8Array(plaintext);
  }

  // Encrypt plaintext with password-derived key (wraps content)
  async function encryptWithPassword(plaintextBytes, password) {
    const salt = randomBytes(16);
    const derivedKey = await deriveKeyFromPassword(password, salt);
    const nonce = randomBytes(12);
    const ciphertext = await subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, tagLength: 128 },
      derivedKey,
      plaintextBytes
    );
    // Format: salt (16) || nonce (12) || ciphertext
    const out = new Uint8Array(salt.length + nonce.length + ciphertext.byteLength);
    out.set(salt, 0);
    out.set(nonce, salt.length);
    out.set(new Uint8Array(ciphertext), salt.length + nonce.length);
    return out;
  }

  async function decryptWithPassword(bundleBytes, password) {
    const salt  = bundleBytes.slice(0, 16);
    const nonce = bundleBytes.slice(16, 28);
    const ct    = bundleBytes.slice(28);
    const derivedKey = await deriveKeyFromPassword(password, salt);
    const plaintext = await subtle.decrypt(
      { name: 'AES-GCM', iv: nonce, tagLength: 128 },
      derivedKey,
      ct
    );
    return new Uint8Array(plaintext);
  }

  // ----- Link helpers -----

  // Format: <24 hex (12 byte noteId)> . <64 hex (32 byte aes key)>
  function buildFragment(noteIdBytes, aesKeyBytes) {
    return bytesToHex(noteIdBytes) + '.' + bytesToHex(aesKeyBytes);
  }

  function parseFragment(fragment) {
    if (fragment.charAt(0) === '#') fragment = fragment.substring(1);
    const parts = fragment.split('.');
    if (parts.length !== 2) throw new Error('Link ungültig: Fragment-Format erwartet NoteID.Key');
    const noteId = hexToBytes(parts[0]);
    const aesKey = hexToBytes(parts[1]);
    if (noteId.length !== 12) throw new Error('Link ungültig: NoteID muss 12 Byte (24 Hex) sein');
    if (aesKey.length !== 32) throw new Error('Link ungültig: AES-Key muss 32 Byte (64 Hex) sein');
    return { noteId: noteId, aesKey: aesKey };
  }

  // ----- Public API -----

  return {
    randomBytes: randomBytes,
    bytesToHex: bytesToHex,
    hexToBytes: hexToBytes,
    bytesToBase64: bytesToBase64,
    base64ToBytes: base64ToBytes,
    generateAesKey: generateAesKey,
    encrypt: encrypt,
    decrypt: decrypt,
    encryptWithPassword: encryptWithPassword,
    decryptWithPassword: decryptWithPassword,
    buildFragment: buildFragment,
    parseFragment: parseFragment
  };
})();
