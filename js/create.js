/* =========================================================
   ONYX PRIVNOTE - Create Flow
   Build message + attachments, encrypt locally, POST to backend
   ========================================================= */

(function() {
  'use strict';

  // ----- Config -----
  // API base URL is set by the hosting environment. When served from the
  // onion/clearnet backend itself it is same-origin; when served from GitHub
  // Pages (static), set this to the Oracle VM public HTTPS endpoint.
  const API_BASE = (function() {
    const meta = document.querySelector('meta[name="api-base"]');
    if (meta && meta.content) return meta.content;
    // Default: same origin (works when served by backend)
    return window.location.origin;
  })();

  // ----- DOM refs -----
  const $ = function(id) { return document.getElementById(id); };

  const messageInput    = $('messageInput');
  const charCount       = $('charCount');
  const dropzone        = $('dropzone');
  const attachBtn       = $('attachBtn');
  const fileInput       = $('fileInput');
  const attachmentsList = $('attachmentsList');
  const ttlSelect       = $('ttlSelect');
  const readTimerSelect = $('readTimerSelect');
  const passwordInput   = $('passwordInput');
  const sendBtn         = $('sendBtn');
  const progressOverlay = $('progressOverlay');
  const progressBar     = $('progressBar');
  const progressPercent = $('progressPercent');
  const progressStatus  = $('progressStatus');
  const progressLog     = $('progressLog');
  const createCard      = $('createCard');
  const successCard     = $('successCard');
  const resultLink      = $('resultLink');
  const resultOnion     = $('resultOnion');
  const onionBox        = $('onionBox');
  const copyLinkBtn     = $('copyLinkBtn');
  const copyOnionBtn    = $('copyOnionBtn');
  const copyLinkIcon    = $('copyLinkIcon');
  const newNoteBtn      = $('newNoteBtn');

  // ----- State -----
  const attachments = []; // [{ file, prepared: null, id }]

  // ----- Character counter -----

  messageInput.addEventListener('input', function() {
    charCount.textContent = messageInput.value.length.toLocaleString('de-DE');
  });

  // ----- File picker -----

  attachBtn.addEventListener('click', function() {
    fileInput.click();
  });

  fileInput.addEventListener('change', function(e) {
    handleFiles(Array.from(e.target.files));
    fileInput.value = ''; // reset so same file can be re-selected
  });

  // ----- Drag & Drop -----

  ['dragenter', 'dragover'].forEach(function(ev) {
    dropzone.addEventListener(ev, function(e) {
      e.preventDefault();
      e.stopPropagation();
      dropzone.classList.add('drag-over');
    });
  });

  ['dragleave', 'drop'].forEach(function(ev) {
    dropzone.addEventListener(ev, function(e) {
      e.preventDefault();
      e.stopPropagation();
      // Only remove if leaving dropzone itself (not child elements)
      if (ev === 'dragleave' && dropzone.contains(e.relatedTarget)) return;
      dropzone.classList.remove('drag-over');
    });
  });

  dropzone.addEventListener('drop', function(e) {
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) handleFiles(files);
  });

  function handleFiles(files) {
    files.forEach(function(file) {
      if (!OnyxAttachments.isAllowed(file.type)) {
        alert('Dateityp nicht erlaubt: ' + file.name + '\nErlaubt: JPG, PNG, PDF, TXT');
        return;
      }
      if (file.size > OnyxAttachments.MAX_FILE_SIZE) {
        alert('Datei zu gross: ' + file.name + ' (' + OnyxAttachments.humanSize(file.size) + ')\nMax: ' + OnyxAttachments.humanSize(OnyxAttachments.MAX_FILE_SIZE));
        return;
      }
      const total = attachments.reduce(function(s, a) { return s + a.file.size; }, 0);
      if (total + file.size > OnyxAttachments.MAX_TOTAL_SIZE) {
        alert('Gesamt-Groesse ueberschritten: ' + OnyxAttachments.humanSize(OnyxAttachments.MAX_TOTAL_SIZE) + ' max.');
        return;
      }
      const id = 'a_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      attachments.push({ file: file, prepared: null, id: id });
      renderAttachments();
    });
  }

  function renderAttachments() {
    attachmentsList.innerHTML = '';
    attachments.forEach(function(att) {
      const info = OnyxAttachments.getTypeInfo(att.file.type);
      const row = document.createElement('div');
      row.className = 'attachment-item';
      row.innerHTML =
        '<span class="attachment-item-icon">' + info.icon + '</span>' +
        '<div class="attachment-item-info">' +
          '<div class="attachment-item-name"></div>' +
          '<div class="attachment-item-size">' + OnyxAttachments.humanSize(att.file.size) + '</div>' +
        '</div>' +
        '<button type="button" class="attachment-item-remove" data-id="' + att.id + '" title="Entfernen">&times;</button>';
      // Safe filename insertion (avoid HTML injection)
      row.querySelector('.attachment-item-name').textContent = att.file.name;
      attachmentsList.appendChild(row);
    });
    // Remove handlers
    attachmentsList.querySelectorAll('.attachment-item-remove').forEach(function(btn) {
      btn.addEventListener('click', function() {
        const id = btn.getAttribute('data-id');
        const idx = attachments.findIndex(function(a) { return a.id === id; });
        if (idx >= 0) attachments.splice(idx, 1);
        renderAttachments();
      });
    });
  }

  // ----- Progress helpers -----

  function showProgress() {
    progressOverlay.hidden = false;
    progressBar.style.width = '0%';
    progressPercent.textContent = '0%';
    progressStatus.textContent = 'Starte...';
    progressLog.innerHTML = '';
  }

  function hideProgress() {
    progressOverlay.hidden = true;
  }

  function setProgress(pct, status) {
    progressBar.style.width = pct + '%';
    progressPercent.textContent = pct + '%';
    if (status) progressStatus.textContent = status;
  }

  function logStep(text, state) {
    // mark previous "active" as "done"
    const prev = progressLog.querySelector('li.active');
    if (prev) { prev.classList.remove('active'); prev.classList.add('done'); }
    const li = document.createElement('li');
    li.textContent = text;
    li.className = state || 'active';
    progressLog.appendChild(li);
    progressLog.scrollTop = progressLog.scrollHeight;
  }

  // ----- Main send flow -----

  sendBtn.addEventListener('click', createNote);

  async function createNote() {
    const text = messageInput.value.trim();
    if (!text && attachments.length === 0) {
      alert('Bitte Nachricht eingeben oder Datei anhaengen.');
      return;
    }

    sendBtn.disabled = true;
    showProgress();

    try {
      // Step 1: Generate IDs and key
      setProgress(5, 'Kryptografische Schluessel werden generiert...');
      logStep('Random 32-Byte AES-256-Schluessel erzeugt');
      const noteId = OnyxCrypto.randomBytes(12);
      const aesKey = OnyxCrypto.randomBytes(32);
      logStep('Random 12-Byte Nachrichten-ID erzeugt');

      setProgress(10, 'Einmalige Nachrichten-Adresse im Tor-Netz wird vorbereitet...');
      logStep('Einmaliger Zugangspfad vorbereitet (384 Bit Entropie)');

      // Step 2: Prepare attachments (strip metadata, chunk)
      const preparedAttachments = [];
      if (attachments.length > 0) {
        setProgress(15, 'Datei-Metadaten werden entfernt...');
        for (let i = 0; i < attachments.length; i++) {
          const att = attachments[i];
          logStep('Datei ' + (i + 1) + ': ' + att.file.name + ' - Metadaten strippen');
          const prepared = await OnyxAttachments.prepareFile(att.file);
          logStep('Datei ' + (i + 1) + ': in ' + prepared.chunks.length + ' x 64 KB Chunks aufgeteilt');
          preparedAttachments.push(prepared);
          setProgress(15 + Math.round(20 * (i + 1) / attachments.length), 'Datei ' + (i + 1) + ' / ' + attachments.length + ' verarbeitet');
        }
      }

      // Step 3: Build payload object
      setProgress(40, 'Nachricht wird zusammengesetzt...');
      const payload = {
        version: 1,
        text: text,
        attachments: preparedAttachments.map(function(p) {
          return {
            name: p.name,
            type: p.type,
            size: p.size,
            // chunks become base64 strings in the JSON payload
            chunks: p.chunks.map(function(c) { return OnyxCrypto.bytesToBase64(c); })
          };
        })
      };
      const payloadJson = JSON.stringify(payload);
      const payloadBytes = new TextEncoder().encode(payloadJson);
      logStep('Payload-Groesse: ' + OnyxAttachments.humanSize(payloadBytes.length));

      // Step 4: Encrypt (and optionally password-wrap)
      setProgress(55, 'Nachricht wird nach AES-256-GCM Standard verschluesselt...');
      let innerCiphertext = await OnyxCrypto.encrypt(payloadBytes, aesKey);
      logStep('AES-256-GCM Verschluesselung abgeschlossen');

      const password = passwordInput.value;
      const hasPassword = password.length > 0;
      let finalCiphertext;
      if (hasPassword) {
        setProgress(70, 'Zusaetzliche Passwort-Schicht wird aufgelegt...');
        logStep('PBKDF2-SHA256 Key-Derivation (600.000 Runden)');
        finalCiphertext = await OnyxCrypto.encryptWithPassword(innerCiphertext, password);
        logStep('Passwort-Schutz aktiv');
      } else {
        finalCiphertext = innerCiphertext;
      }

      // Step 5: POST to backend
      setProgress(80, 'Verschluesselter Blob wird an Oracle-Node uebertragen (via Tor)...');
      const bodyData = {
        id: OnyxCrypto.bytesToHex(noteId),
        blob: OnyxCrypto.bytesToBase64(finalCiphertext),
        ttl: parseInt(ttlSelect.value, 10),
        read_timer: parseInt(readTimerSelect.value, 10),
        has_password: hasPassword
      };

      const resp = await fetch(API_BASE + '/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyData)
      });

      if (!resp.ok) {
        const err = await resp.text().catch(function() { return ''; });
        throw new Error('Server-Fehler (' + resp.status + '): ' + (err || 'Unbekannt'));
      }
      const result = await resp.json();
      logStep('Blob gespeichert (' + OnyxAttachments.humanSize(finalCiphertext.length) + ')');

      // Step 6: Build final link
      setProgress(95, 'Link wird erstellt...');
      const fragment = OnyxCrypto.buildFragment(noteId, aesKey);

      // Prefer onion URL when returned, otherwise current origin
      const clearnetUrl = (result.clearnet_url || window.location.origin) + '/n#' + fragment;
      const onionUrl = result.onion_url ? result.onion_url + '/n#' + fragment : null;

      setProgress(100, 'Nachricht wurde verschluesselt und liegt zum Abrufen ueber Link bereit. Selbstzerstoerungsmodus aktiv.');
      logStep('Fertig!', 'done');

      // Show result
      setTimeout(function() {
        hideProgress();
        showSuccess(clearnetUrl, onionUrl);
      }, 1200);

    } catch (err) {
      console.error(err);
      logStep('FEHLER: ' + err.message);
      setProgress(0, 'Fehler: ' + err.message);
      setTimeout(function() {
        hideProgress();
        alert('Fehler beim Erstellen:\n\n' + err.message);
        sendBtn.disabled = false;
      }, 2000);
    }
  }

  function showSuccess(clearnetUrl, onionUrl) {
    createCard.hidden = true;
    successCard.hidden = false;
    resultLink.value = clearnetUrl;
    if (onionUrl) {
      resultOnion.value = onionUrl;
      onionBox.hidden = false;
    } else {
      onionBox.hidden = true;
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ----- Copy buttons -----

  function copyToClipboard(text, btn, originalHtml) {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function() { flashCopied(btn, originalHtml); }).catch(function() { fallbackCopy(text, btn, originalHtml); });
    } else {
      fallbackCopy(text, btn, originalHtml);
    }
  }

  function fallbackCopy(text, btn, originalHtml) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); flashCopied(btn, originalHtml); }
    catch (e) { alert('Kopieren fehlgeschlagen. Bitte manuell markieren.'); }
    document.body.removeChild(ta);
  }

  function flashCopied(btn, originalHtml) {
    btn.classList.add('copied');
    btn.innerHTML = '&#x2705; Kopiert!';
    setTimeout(function() {
      btn.classList.remove('copied');
      btn.innerHTML = originalHtml;
    }, 1600);
  }

  copyLinkBtn.addEventListener('click', function() {
    copyToClipboard(resultLink.value, copyLinkBtn, '<span>&#x1F4CB;</span> Kopieren');
  });
  copyOnionBtn.addEventListener('click', function() {
    copyToClipboard(resultOnion.value, copyOnionBtn, '<span>&#x1F4CB;</span> Kopieren');
  });

  // ----- New note button -----

  newNoteBtn.addEventListener('click', function() {
    // Reset form
    messageInput.value = '';
    charCount.textContent = '0';
    passwordInput.value = '';
    ttlSelect.value = '86400';
    readTimerSelect.value = '0';
    attachments.length = 0;
    renderAttachments();
    // Toggle visibility
    successCard.hidden = true;
    createCard.hidden = false;
    sendBtn.disabled = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

})();
