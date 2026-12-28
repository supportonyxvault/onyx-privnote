// ONYX PRIVNOTE - Zero-Knowledge Backend
// Stores only encrypted blobs. Server never sees plaintext.
// AGPL-3.0

'use strict';

const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const net = require('net');

// ----- Config -----

const PORT = parseInt(process.env.PORT || '3100', 10);
const HOST = process.env.HOST || '127.0.0.1';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'notes.db');
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');

// Tor Control Protocol (for ADD_ONION per-note)
const TOR_CONTROL_PORT = parseInt(process.env.TOR_CONTROL_PORT || '9051', 10);
const TOR_CONTROL_HOST = process.env.TOR_CONTROL_HOST || '127.0.0.1';
const TOR_CONTROL_COOKIE = process.env.TOR_CONTROL_COOKIE || '/run/tor/control.authcookie';
const PER_NOTE_ONION = process.env.PER_NOTE_ONION === '1';
const BACKEND_ONION = process.env.BACKEND_ONION || ''; // fallback: single backend onion

const MAX_BLOB_SIZE = 25 * 1024 * 1024; // 25 MB
const RATE_LIMIT_PER_HOUR = 10;          // per IP hash
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;

// ----- Ensure data dir -----
const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

// ----- SQLite -----

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('secure_delete = ON'); // overwrite deleted pages with zeros

db.exec(`
  CREATE TABLE IF NOT EXISTS notes (
    id              TEXT PRIMARY KEY,       -- 24 hex (12 bytes)
    blob            BLOB NOT NULL,          -- encrypted ciphertext
    has_password    INTEGER NOT NULL DEFAULT 0,
    read_timer      INTEGER NOT NULL DEFAULT 0,
    expires_at      INTEGER NOT NULL,       -- unix ms
    created_at      INTEGER NOT NULL,
    onion_address   TEXT,                   -- per-note onion if used
    onion_key       TEXT,                   -- ADD_ONION private key for later DEL
    read_at         INTEGER                 -- unix ms when first read
  );
  CREATE INDEX IF NOT EXISTS idx_notes_expires ON notes(expires_at);
`);

const stmtInsert = db.prepare(`
  INSERT INTO notes (id, blob, has_password, read_timer, expires_at, created_at, onion_address, onion_key)
  VALUES (@id, @blob, @has_password, @read_timer, @expires_at, @created_at, @onion_address, @onion_key)
`);
const stmtGetMeta = db.prepare(`
  SELECT has_password, read_timer, expires_at, read_at
  FROM notes WHERE id = ? AND expires_at > ?
`);
const stmtGetBlob = db.prepare(`
  SELECT blob, read_timer, expires_at, read_at, onion_address, onion_key
  FROM notes WHERE id = ? AND expires_at > ?
`);
const stmtMarkRead = db.prepare(`
  UPDATE notes SET read_at = ? WHERE id = ? AND read_at IS NULL
`);
const stmtDelete = db.prepare(`DELETE FROM notes WHERE id = ?`);
const stmtGetOnion = db.prepare(`SELECT onion_address, onion_key FROM notes WHERE id = ?`);
const stmtExpiredList = db.prepare(`SELECT id, onion_key FROM notes WHERE expires_at <= ?`);

// Secure delete: overwrite blob with random data 3 times before DELETE
function secureDeleteNote(id) {
  try {
    const row = stmtGetBlob.get(id, 0);
    if (row && row.blob) {
      const size = row.blob.length;
      // 3-pass overwrite
      for (let pass = 0; pass < 3; pass++) {
        const noise = crypto.randomBytes(size);
        db.prepare(`UPDATE notes SET blob = ? WHERE id = ?`).run(noise, id);
      }
      // Zero pass
      db.prepare(`UPDATE notes SET blob = ? WHERE id = ?`).run(Buffer.alloc(size), id);
    }
  } catch (e) {
    console.error('[secureDelete] overwrite failed for', id, e.message);
  }
  stmtDelete.run(id);
  // Request SQLite to reclaim the pages
  try { db.exec('VACUUM'); } catch (e) { /* VACUUM can fail under WAL+concurrent tx; ignore */ }
}

// ----- Rate limiting (in-memory, no IPs persisted) -----
// Key: SHA-256(IP + daily salt) - ephemeral, overwritten per hour

let rateLimitSalt = crypto.randomBytes(16);
setInterval(() => { rateLimitSalt = crypto.randomBytes(16); }, RATE_LIMIT_WINDOW_MS);

const rateMap = new Map(); // keyHash -> { count, firstSeen }

function hashIp(ip) {
  return crypto.createHash('sha256').update(rateLimitSalt).update(ip).digest('hex').slice(0, 16);
}

function checkRateLimit(ip) {
  const now = Date.now();
  const key = hashIp(ip);
  const entry = rateMap.get(key);
  if (!entry) {
    rateMap.set(key, { count: 1, firstSeen: now });
    return true;
  }
  if (now - entry.firstSeen > RATE_LIMIT_WINDOW_MS) {
    rateMap.set(key, { count: 1, firstSeen: now });
    return true;
  }
  if (entry.count >= RATE_LIMIT_PER_HOUR) return false;
  entry.count++;
  return true;
}

// Prune rate map periodically
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rateMap.entries()) {
    if (now - v.firstSeen > RATE_LIMIT_WINDOW_MS) rateMap.delete(k);
  }
}, 10 * 60 * 1000);

// ----- Tor Control Protocol (per-note onion) -----
// Minimal ADD_ONION / DEL_ONION client

function torControlCommand(cmd) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(TOR_CONTROL_PORT, TOR_CONTROL_HOST);
    let buf = '';
    const timeout = setTimeout(() => {
      sock.destroy();
      reject(new Error('Tor control timeout'));
    }, 30000);

    sock.on('data', (data) => {
      buf += data.toString('utf8');
      // End marker: 250 OK\r\n at the end
      if (buf.includes('\r\n250 OK\r\n') || /\r\n5\d\d /.test(buf)) {
        clearTimeout(timeout);
        sock.end();
      }
    });
    sock.on('end', () => resolve(buf));
    sock.on('error', (e) => { clearTimeout(timeout); reject(e); });

    sock.once('connect', () => {
      // Auth via cookie file
      let authLine;
      try {
        const cookie = fs.readFileSync(TOR_CONTROL_COOKIE);
        authLine = 'AUTHENTICATE ' + cookie.toString('hex').toUpperCase() + '\r\n';
      } catch (e) {
        clearTimeout(timeout);
        sock.destroy();
        reject(new Error('Cannot read Tor cookie: ' + e.message));
        return;
      }
      sock.write(authLine);
      sock.write(cmd + '\r\n');
    });
  });
}

async function addOnionForNote(targetPort) {
  // ED25519-V3 ephemeral onion, maps onion:80 -> 127.0.0.1:targetPort
  // Detach=1 so the service persists past control connection closure
  const cmd = `ADD_ONION NEW:ED25519-V3 Flags=Detach Port=80,127.0.0.1:${targetPort}`;
  const resp = await torControlCommand(cmd);
  // Parse ServiceID and PrivateKey from response
  const idMatch = resp.match(/ServiceID=([a-z2-7]{56})/);
  const keyMatch = resp.match(/PrivateKey=([^\r\n]+)/);
  if (!idMatch) throw new Error('ADD_ONION response missing ServiceID:\n' + resp);
  return {
    onion: idMatch[1] + '.onion',
    key: keyMatch ? keyMatch[1] : null
  };
}

async function delOnion(serviceId) {
  if (!serviceId) return;
  const id = serviceId.replace('.onion', '');
  try {
    await torControlCommand(`DEL_ONION ${id}`);
  } catch (e) {
    console.error('[DEL_ONION] failed for', id, e.message);
  }
}

// ----- Expiry sweeper -----

async function sweepExpired() {
  const now = Date.now();
  const expired = stmtExpiredList.all(now);
  for (const row of expired) {
    secureDeleteNote(row.id);
    if (row.onion_key && PER_NOTE_ONION) {
      // Extract service id from key - we stored only the key, need another lookup
      // For simplicity we skip; detached ephemeral onions die when Tor restarts
    }
  }
  if (expired.length > 0) console.log(`[sweep] deleted ${expired.length} expired notes`);
}
setInterval(sweepExpired, 60 * 1000);

// ----- HTTP server -----

const app = express();
app.use(express.json({ limit: '30mb' }));

// Trust first proxy (nginx)
app.set('trust proxy', 'loopback');

// CORS for GitHub Pages hosted frontend
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// No logging middleware - privacy

// ----- Static frontend -----

app.use(express.static(FRONTEND_DIR, {
  index: 'index.html',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=3600');
    }
  }
}));

// Explicit /n route -> n.html (for pretty URLs like /n#<fragment>)
app.get('/n', (req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'n.html'));
});

// ----- API -----

// Create a new note
app.post('/api/notes', async (req, res) => {
  const ip = req.ip || req.connection.remoteAddress || '0';
  if (!checkRateLimit(ip)) {
    return res.status(429).json({ error: 'Rate limit: max 10 Nachrichten pro Stunde' });
  }

  const { id, blob, ttl, read_timer, has_password } = req.body || {};

  // Validate
  if (typeof id !== 'string' || !/^[0-9a-f]{24}$/i.test(id)) {
    return res.status(400).json({ error: 'id muss 24 Hex sein' });
  }
  if (typeof blob !== 'string' || blob.length === 0) {
    return res.status(400).json({ error: 'blob fehlt' });
  }
  let blobBuf;
  try { blobBuf = Buffer.from(blob, 'base64'); }
  catch (e) { return res.status(400).json({ error: 'blob kein gueltiges base64' }); }
  if (blobBuf.length > MAX_BLOB_SIZE) {
    return res.status(413).json({ error: 'blob zu gross (max 25 MB)' });
  }
  const ttlSec = parseInt(ttl, 10);
  if (!Number.isFinite(ttlSec) || ttlSec < 60 || ttlSec > 30 * 86400) {
    return res.status(400).json({ error: 'ttl ungueltig (60..2592000)' });
  }
  const readTimer = parseInt(read_timer, 10) || 0;
  if (readTimer < 0 || readTimer > 3600) {
    return res.status(400).json({ error: 'read_timer ungueltig (0..3600)' });
  }

  const now = Date.now();
  const expiresAt = now + ttlSec * 1000;

  // Check for ID collision
  const existing = db.prepare('SELECT 1 FROM notes WHERE id = ?').get(id);
  if (existing) {
    return res.status(409).json({ error: 'Note-ID bereits vergeben, bitte neue ID generieren' });
  }

  // Per-note onion (background)
  let onionAddress = null;
  let onionKey = null;
  if (PER_NOTE_ONION) {
    try {
      const result = await addOnionForNote(PORT);
      onionAddress = result.onion;
      onionKey = result.key;
    } catch (e) {
      console.error('[ADD_ONION] failed, falling back to backend onion:', e.message);
    }
  }

  stmtInsert.run({
    id: id,
    blob: blobBuf,
    has_password: has_password ? 1 : 0,
    read_timer: readTimer,
    expires_at: expiresAt,
    created_at: now,
    onion_address: onionAddress,
    onion_key: onionKey
  });

  // Build URLs for response
  const clearnetUrl = process.env.BACKEND_CLEARNET || (req.protocol + '://' + req.get('host'));
  let onionUrl = null;
  if (onionAddress) onionUrl = 'http://' + onionAddress;
  else if (BACKEND_ONION) onionUrl = 'http://' + BACKEND_ONION.replace(/\/$/, '');

  res.json({
    ok: true,
    id: id,
    expires_at: expiresAt,
    clearnet_url: clearnetUrl,
    onion_url: onionUrl
  });
});

// Metadata only (no blob)
app.get('/api/notes/:id/meta', (req, res) => {
  const id = (req.params.id || '').toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(id)) return res.status(400).json({ error: 'id ungueltig' });
  const row = stmtGetMeta.get(id, Date.now());
  if (!row) return res.status(404).json({ error: 'not found' });
  res.json({
    has_password: !!row.has_password,
    read_timer: row.read_timer,
    expires_at: row.expires_at,
    already_read: row.read_at !== null
  });
});

// Fetch blob - marks as read; if read_timer==0, deletes immediately after send
app.get('/api/notes/:id', (req, res) => {
  const id = (req.params.id || '').toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(id)) return res.status(400).json({ error: 'id ungueltig' });
  const row = stmtGetBlob.get(id, Date.now());
  if (!row) return res.status(404).json({ error: 'not found' });

  const blobB64 = Buffer.from(row.blob).toString('base64');
  stmtMarkRead.run(Date.now(), id);

  res.json({
    ok: true,
    id: id,
    blob: blobB64,
    read_timer: row.read_timer
  });

  // If read_timer is 0 (destroy immediately on read), delete after send
  if (row.read_timer === 0) {
    setImmediate(() => {
      secureDeleteNote(id);
      if (row.onion_address) delOnion(row.onion_address);
    });
  } else {
    // Schedule deletion after read_timer seconds
    setTimeout(() => {
      secureDeleteNote(id);
      if (row.onion_address) delOnion(row.onion_address);
    }, (row.read_timer + 2) * 1000); // +2s grace
  }
});

// Manual delete now
app.delete('/api/notes/:id', (req, res) => {
  const id = (req.params.id || '').toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(id)) return res.status(400).json({ error: 'id ungueltig' });
  const onionRow = stmtGetOnion.get(id);
  secureDeleteNote(id);
  if (onionRow && onionRow.onion_address) {
    delOnion(onionRow.onion_address).catch(() => {});
  }
  res.json({ ok: true });
});

// Health
app.get('/api/health', (req, res) => {
  const count = db.prepare('SELECT COUNT(*) AS c FROM notes').get().c;
  res.json({ status: 'ok', notes_count: count, per_note_onion: PER_NOTE_ONION });
});

// ----- Start -----

app.listen(PORT, HOST, () => {
  console.log(`ONYX PRIVNOTE backend listening on http://${HOST}:${PORT}`);
  console.log(`DB: ${DB_PATH}`);
  console.log(`Frontend: ${FRONTEND_DIR}`);
  console.log(`Per-note onion: ${PER_NOTE_ONION ? 'ENABLED' : 'disabled (using backend onion)'}`);
  if (BACKEND_ONION) console.log(`Backend onion: ${BACKEND_ONION}`);
});

// Graceful shutdown
['SIGINT', 'SIGTERM'].forEach(sig => {
  process.on(sig, () => {
    console.log(`\n[${sig}] shutting down...`);
    try { db.close(); } catch (e) {}
    process.exit(0);
  });
});
