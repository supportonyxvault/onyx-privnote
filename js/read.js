/* =========================================================
   ONYX PRIVNOTE - Read Flow
   Parse fragment, fetch blob, decrypt locally, auto-destruct
   ========================================================= */

(function() {
  'use strict';

  const API_BASE = (function() {
    const meta = document.querySelector('meta[name="api-base"]');
    if (meta && meta.content) return meta.content;
    return window.location.origin;
  })();

  const $ = function(id) { return document.getElementById(id); };

  // States
  const stateLoading  = $('stateLoading');
  const statePassword = $('statePassword');
  const stateConfirm  = $('stateConfirm');
  const stateMessage  = $('stateMessage');
  const stateDeleted  = $('stateDeleted');
  const stateError    = $('stateError');

  // Message elements
  const messageContent     = $('messageContent');
  const messageAttachments = $('messageAttachments');
  const attachmentsDownload= $('attachmentsDownload');
  const messageTimer       = $('messageTimer');
  const countdownSec       = $('countdownSec');
  const replyBtn           = $('replyBtn');
  const deleteNowBtn       = $('deleteNowBtn');

  // Password form
  const passwordForm = $('passwordForm');
  const pwInput      = $('pwInput');
  const pwError      = $('pwError');

  // Confirm
  const confirmReadBtn = $('confirmReadBtn');
  const readTimerInfo  = $('readTimerInfo');

  // Error
  const errorTitle   = $('errorTitle');
  const errorMessage = $('errorMessage');

  // Loading
  const loadingStatus = $('loadingStatus');

  // ----- State -----
  let parsed = null;        // { noteId, aesKey }
  let metadata = null;      // { has_password, read_timer, ... }
  let encryptedBlob = null; // Uint8Array
  let readTimerDuration = 0;
  let countdownInterval = null;

  // ----- Fragment parsing -----

  function parseLink() {
    try {
      const fragment = window.location.hash || '';
      if (!fragment || fragment === '#') {
        showError('Kein Link-Schluessel', 'Diese Seite muss mit dem vollstaendigen Nachrichten-Link aufgerufen werden (inkl. #...).');
        return null;
      }
      return OnyxCrypto.parseFragment(fragment);
    } catch (e) {
      showError('Link ungueltig', e.message);
      return null;
    }
  }

  function showState(el) {
    [stateLoading, statePassword, stateConfirm, stateMessage, stateDeleted, stateError].forEach(function(s) {
      s.hidden = (s !== el);
    });
  }

  function showError(title, msg) {
    if (countdownInterval) clearInterval(countdownInterval);
    errorTitle.textContent = title;
    errorMessage.textContent = msg;
    showState(stateError);
  }

  // ----- Fetch metadata (no blob yet) -----

  async function fetchMetadata(noteIdHex) {
    loadingStatus.textContent = 'Metadaten werden abgerufen...';
    const resp = await fetch(API_BASE + '/api/notes/' + noteIdHex + '/meta', {
      method: 'GET'
    });
    if (resp.status === 404) throw new Error('Nachricht nicht gefunden (bereits gelesen, geloescht oder abgelaufen).');
    if (!resp.ok) throw new Error('Server-Fehler: ' + resp.status);
    return resp.json();
  }

  async function fetchBlob(noteIdHex) {
    loadingStatus.textContent = 'Verschluesselter Blob wird geladen und sofort auf dem Server geloescht...';
    const resp = await fetch(API_BASE + '/api/notes/' + noteIdHex, {
      method: 'GET'
    });
    if (resp.status === 404) throw new Error('Nachricht nicht gefunden.');
    if (!resp.ok) throw new Error('Server-Fehler: ' + resp.status);
    const data = await resp.json();
    return OnyxCrypto.base64ToBytes(data.blob);
  }

  async function deleteOnServer(noteIdHex) {
    try {
      await fetch(API_BASE + '/api/notes/' + noteIdHex, {
        method: 'DELETE',
        keepalive: true
      });
    } catch (e) { /* best effort */ }
  }

  // ----- Decrypt -----

  async function decrypt(ciphertext, aesKey, password) {
    let data = ciphertext;
    if (password) {
      try {
        data = await OnyxCrypto.decryptWithPassword(data, password);
      } catch (e) {
        throw new Error('Falsches Passwort');
      }
    }
    const plain = await OnyxCrypto.decrypt(data, aesKey);
    const text = new TextDecoder().decode(plain);
    return JSON.parse(text);
  }

  // ----- Display message -----

  function displayPayload(payload) {
    // Text
    messageContent.textContent = payload.text || '(keine Textnachricht)';

    // Attachments
    if (payload.attachments && payload.attachments.length > 0) {
      attachmentsDownload.innerHTML = '';
      payload.attachments.forEach(function(att, idx) {
        const info = OnyxAttachments.getTypeInfo(att.type);
        const row = document.createElement('div');
        row.className = 'attachment-item';

        const chunks = att.chunks.map(function(b64) { return OnyxCrypto.base64ToBytes(b64); });
        const blob = OnyxAttachments.assembleBlob(att.name, att.type, chunks);
        const url = URL.createObjectURL(blob);

        row.innerHTML =
          '<span class="attachment-item-icon">' + info.icon + '</span>' +
          '<div class="attachment-item-info">' +
            '<div class="attachment-item-name"></div>' +
            '<div class="attachment-item-size">' + OnyxAttachments.humanSize(att.size) + '</div>' +
          '</div>' +
          '<a href="' + url + '" download="" class="link-copy-btn">&#x2B07;&#xFE0F; Download</a>';
        row.querySelector('.attachment-item-name').textContent = att.name;
        row.querySelector('a[download]').setAttribute('download', att.name);

        attachmentsDownload.appendChild(row);
      });
      messageAttachments.hidden = false;
    } else {
      messageAttachments.hidden = true;
    }

    showState(stateMessage);

    // Start countdown if read_timer set
    if (readTimerDuration > 0) {
      let left = readTimerDuration;
      countdownSec.textContent = left;
      messageTimer.hidden = false;
      countdownInterval = setInterval(function() {
        left--;
        countdownSec.textContent = left;
        if (left <= 0) {
          destroyLocal();
        }
      }, 1000);
    }
    // If read_timer == 0, note was already DELETEd on fetch.
    // Message stays visible until manual destroy / navigate away / tab close.

    // Protect against navigate-back: use pagehide + visibility
    window.addEventListener('pagehide', destroyLocal);
    document.addEventListener('visibilitychange', function() {
      if (document.visibilityState === 'hidden') {
        // When tab hidden and comes back we destroy to prevent re-reading
        setTimeout(function() {
          if (document.visibilityState === 'hidden') destroyLocal();
        }, 100);
      }
    });
  }

  function overwriteBytes(bytes) {
    if (!bytes) return;
    for (let pass = 0; pass < 3; pass++) {
      window.crypto.getRandomValues(bytes);
    }
    for (let i = 0; i < bytes.length; i++) bytes[i] = 0;
  }

  function destroyLocal() {
    if (countdownInterval) { clearInterval(countdownInterval); countdownInterval = null; }
    // Overwrite sensitive bytes 3 times (best effort in JS - GC may keep copies)
    if (encryptedBlob) { overwriteBytes(encryptedBlob); encryptedBlob = null; }
    if (parsed) {
      if (parsed.aesKey) overwriteBytes(parsed.aesKey);
      if (parsed.noteId) overwriteBytes(parsed.noteId);
      parsed = null;
    }
    // Clear DOM
    messageContent.textContent = '';
    attachmentsDownload.innerHTML = '';
    // Clear location hash
    try { history.replaceState(null, '', window.location.pathname); } catch (e) {}
    window.location.hash = '';

    showState(stateDeleted);
  }

  // ----- Flow -----

  async function start() {
    parsed = parseLink();
    if (!parsed) return;

    const noteIdHex = OnyxCrypto.bytesToHex(parsed.noteId);

    try {
      metadata = await fetchMetadata(noteIdHex);
      readTimerDuration = metadata.read_timer || 0;

      if (metadata.has_password) {
        showState(statePassword);
      } else {
        // Show confirm if read_timer > 0 (destructive on read)
        // Always show confirm - user should know
        if (readTimerDuration > 0) {
          readTimerInfo.textContent = 'Du hast dann ' + readTimerDuration + ' Sekunden Zeit zu lesen.';
        } else {
          readTimerInfo.textContent = 'Beim Oeffnen wird die Nachricht sofort geloescht.';
        }
        showState(stateConfirm);
      }
    } catch (e) {
      showError('Fehler', e.message);
    }
  }

  // Password form
  passwordForm.addEventListener('submit', async function(e) {
    e.preventDefault();
    pwError.hidden = true;
    const pw = pwInput.value;
    if (!pw) return;
    // After password prompt go to confirm
    // We keep password in closure and pass to decrypt after confirm
    confirmReadBtn.setAttribute('data-pw', pw);
    if (readTimerDuration > 0) {
      readTimerInfo.textContent = 'Du hast dann ' + readTimerDuration + ' Sekunden Zeit zu lesen.';
    } else {
      readTimerInfo.textContent = 'Beim Oeffnen wird die Nachricht sofort geloescht.';
    }
    showState(stateConfirm);
  });

  // Confirm read
  confirmReadBtn.addEventListener('click', async function() {
    const pw = confirmReadBtn.getAttribute('data-pw') || '';
    confirmReadBtn.disabled = true;
    showState(stateLoading);
    loadingStatus.textContent = 'Blob wird geladen und entschluesselt...';

    try {
      const noteIdHex = OnyxCrypto.bytesToHex(parsed.noteId);
      encryptedBlob = await fetchBlob(noteIdHex);
      const payload = await decrypt(encryptedBlob, parsed.aesKey, pw);
      displayPayload(payload);
    } catch (e) {
      if (e.message === 'Falsches Passwort') {
        confirmReadBtn.disabled = false;
        showState(statePassword);
        pwError.textContent = 'Falsches Passwort';
        pwError.hidden = false;
        pwInput.value = '';
        pwInput.focus();
      } else {
        showError('Entschluesselung fehlgeschlagen', e.message);
      }
    }
  });

  // Reply button
  replyBtn.addEventListener('click', function() {
    destroyLocal();
    setTimeout(function() {
      window.location.href = '/';
    }, 300);
  });

  // Delete now button
  deleteNowBtn.addEventListener('click', function() {
    if (!confirm('Nachricht jetzt sofort loeschen und Onion-Adresse deregistrieren?')) return;
    destroyLocal();
  });

  // Start!
  start();

})();
