<div align="center">

<img src="assets/icon.png" width="180" alt="ONYX PRIVNOTE Logo">

# ONYX PRIVNOTE

**Zero-Knowledge selbstzerstörende Nachrichten.**
Teil des [ONYX VAULT](https://github.com/supportonyxvault/onyxvault-website) Ökosystems.

[Clearnet](https://onyx-privnote.github.io) · [Tor Hidden Service](#tor-zugang) · [In ONYX VAULT App](https://github.com/supportonyxvault/onyxvault-website)

</div>

---

## Was ist ONYX PRIVNOTE?

Du schreibst eine Nachricht in deinen Browser. Dein Browser verschlüsselt sie **lokal** mit AES-256-GCM. Der verschlüsselte Blob geht an unseren Server. Der Schlüssel bleibt **nur im Link**. Du schickst den Link an den Empfänger (Signal, E-Mail, SMS, egal).

Der Empfänger öffnet den Link → sein Browser entschlüsselt die Nachricht lokal → **die Nachricht ist danach weg**. Server, 3-fach überschrieben, kein Backup, keine Wiederherstellung.

Der Server **sieht nie den Inhalt**. Das ist der Punkt.

## Features V1

- 🔐 **AES-256-GCM** clientseitige Verschlüsselung (WebCrypto API, nativ im Browser)
- 🧅 **Eigene .onion-Adresse pro Nachricht** (via Tor Control Protocol `ADD_ONION`)
- 🔑 **Optionales Passwort** zusätzlich zum Link-Key
- ⏱️ **Zwei Timer:** TTL (Nachricht läuft nach X Zeit ab, auch ungelesen) + Read-Timer (nach Öffnen X Sekunden sichtbar)
- 🎎 **Attachments** (JPG, PNG, PDF, TXT) — metadata-stripped, in 64 KB Chunks fragmentiert, einzeln verschlüsselt
- 🎯 **Drag & Drop** über das Nachrichtenfeld
- 🚨 **"Jetzt löschen"**-Button für manuellen Sofort-Wipe inkl. Onion-Deregistrierung
- 💬 **"Jetzt antworten"**-Button beim Öffnen — erstellt neuen Privnote-Link zurück
- 🚫 **Keine Wiederherstellung** — `DELETE` + `VACUUM` + 3-fach Blob-Überschreiben
- 📵 **Kein Logging** — keine IPs, keine User-Agents, keine Timing-Logs
- 🔄 **Rate-Limit** via In-Memory-Counter (keine IP-Speicherung)

## Drei Zugangswege, identische Oberfläche

| Weg | URL | Infrastruktur |
|---|---|---|
| **In ONYX VAULT App** | Button *"Privnote öffnen"* | WebView über Oracle-Onion-Proxy |
| **Clearnet** (GitHub Pages) | `https://supportonyxvault.github.io/onyx-privnote` | Statisch, HTTPS, Subresource Integrity |
| **Darknet** (Tor Hidden Service) | Veröffentlicht nach Live-Gang | Oracle VM eu-frankfurt-1 |

## Sicherheits-Architektur

### Link-Format

```
https://onyx-privnote.<host>/n#<12_Hex_NoteID>.<64_Hex_AES_Key>
```

Alles hinter `#` ist das **URL-Fragment** — wird vom Browser **niemals** an den Server mitgesendet. Nur dein lokales JavaScript liest den Key.

Entropie: 384 Bit. Praktisch unerratbar.

### Krypto-Stack

| Schritt | Verfahren | Wo |
|---|---|---|
| Schlüssel-Generation | `crypto.getRandomValues(32 bytes)` → AES-256 | Browser |
| Verschlüsselung | AES-256-GCM (12-Byte Nonce, 16-Byte Tag) | Browser (WebCrypto API) |
| Note-ID | `crypto.getRandomValues(12 bytes)` → 24 Hex | Browser |
| Transport | HTTPS (Let's Encrypt) + Tor Hidden Service | Oracle VM |
| Speicher | base64(Ciphertext + Nonce + Tag) + Metadata | SQLite (Oracle) |
| Löschung | `DELETE` + `VACUUM` + 3-Pass Blob-Overwrite | Oracle |

### Was der Server weiß

Nur: Note-ID, Blob-Byte-Größe, Expiry-Zeitstempel. **Mehr nicht.**

### Vertrauen durch Offenheit

- **Open Source auf GitHub** — jeder kann prüfen was läuft
- **Subresource Integrity Hashes** — Browser lehnt manipulierten Code ab
- **Reproducible Build** — vergleich lokalen Build mit ausgeliefertem Code
- **Keine Tracker, keine Analytics, keine Cookies**

## Mini-Server-Konzept (ONYX VAULT)

ONYX PRIVNOTE ist Teil von **ONYX VAULT** — dem P2P-Tor-Messenger wo **jedes Handy sein eigener Server ist**. Keine Mittelsmänner. Keine Metadaten-Sammlung. Keine Screenshots möglich. Direkte Nachrichten über Tor Hidden Services.

➡️ **ONYX VAULT ausprobieren:** [onyxvault.de](https://github.com/supportonyxvault/onyxvault-website)

## Tor-Zugang

Für maximale Anonymität: **Tor Browser laden** → [torproject.org/download](https://www.torproject.org/download/)

Der offizielle Tor Browser bringt alles mit: Tor-Routing, Fingerprint-Schutz, NoScript.

Onion-Adresse von ONYX PRIVNOTE: *wird nach Live-Gang hier veröffentlicht*

## Für Entwickler

### Build

```bash
git clone https://github.com/supportonyxvault/onyx-privnote
cd onyx-privnote
# Frontend
cd frontend && npm install && npm run build
# Backend
cd backend && npm install && node server.js
```

### Reproducible Build

```bash
# Verifiziere dass der live-Code mit dem Source übereinstimmt:
./scripts/verify-deployment.sh
```

### Architektur

Siehe [ARCHITECTURE.md](ARCHITECTURE.md).

### Threat Model & Security Audit

Siehe [SECURITY.md](SECURITY.md).

## Lizenz

[AGPL-3.0](LICENSE) — Open Source, Copyleft, keine proprietären Forks.

---

<div align="center">

**ONYX PRIVNOTE** · Teil von [ONYX VAULT](https://github.com/supportonyxvault/onyxvault-website) · Made with 🖤 in Bielefeld

</div>
