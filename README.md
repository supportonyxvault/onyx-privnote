# ONYX PRIVNOTE V1

**Zero-Knowledge selbstzerstörende verschlüsselte Nachrichten** — Schwester-Produkt von [ONYX VAULT](https://github.com/supportonyxvault/onyxvault-website).

## Live
- **Clearnet (GitHub Pages):** https://supportonyxvault.github.io/onyx-privnote/
- **Darknet (Tor Onion):** http://kmqwvjhdnxjue2mnd5uch44x2qfdlni5ld5vss6p5cwud2zse62lkfid.onion

## Architektur
- **Frontend:** Statisches HTML + Vanilla JS, WebCrypto API (AES-256-GCM)
- **Backend:** Node.js + Express + better-sqlite3 + Tor Control Protocol (per-Note `.onion` via ADD_ONION)
- **Zero-Knowledge:** Der Server sieht nur Ciphertext + Metadaten. AES-Schlüssel bleibt im URL-Fragment (nie an den Server übertragen).
- **Mini-Server:** 1-Core Oracle VM genügt. Open Source unter AGPL-3.0.

## Repository
```
/              — Frontend (served by GitHub Pages)
/server/       — Node.js backend (deploy auf eigenem Server)
/deploy/       — systemd + nginx + tor configs
```

## Self-Hosting
```bash
git clone https://github.com/supportonyxvault/onyx-privnote
cd onyx-privnote/server
npm install --production

# Tor konfigurieren
sudo tee -a /etc/tor/torrc < ../deploy/torrc-snippet.txt
sudo systemctl restart tor
sleep 5
sudo cat /var/lib/tor/onyx-privnote/hostname   # <= neue .onion merken

# Nginx
sudo cp ../deploy/nginx-onyx-privnote.conf /etc/nginx/sites-available/onyx-privnote
sudo ln -sf /etc/nginx/sites-available/onyx-privnote /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl restart nginx

# Systemd
sudo cp ../deploy/onyx-privnote.service /etc/systemd/system/
# BACKEND_ONION= und BACKEND_CLEARNET= anpassen
sudo systemctl daemon-reload
sudo systemctl enable --now onyx-privnote
```

## Sicherheit
- AES-256-GCM via nativer WebCrypto API (keine externen Libs)
- 384 Bit Entropie im Link-Fragment (nie an Server)
- Optionales PBKDF2-SHA256 (600k Runden) Password-Wrap
- 3-Pass Secure-Delete + VACUUM auf SQLite
- Pro Nachricht eine eigene v3 `.onion`-Adresse
- Attachments: Metadaten-Strip (EXIF etc.), 64 KB Chunking

## Lizenz
AGPL-3.0 — siehe LICENSE