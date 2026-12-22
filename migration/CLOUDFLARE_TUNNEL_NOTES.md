# Cloudflare Tunnel & DNS Migration Notes (Server SISMA -> Server Baru)

Dokumen ini mencatat seluruh konfigurasi **Cloudflare Tunnel** dan **Cloudflare DNS** yang terdeteksi di server sumber `spp-sistem` (`103.196.155.102`).
> **PENTING**: File credentials JSON dan Tunnel Token **TIDAK** disimpan ke Git demi keamanan. Transfer file credentials hanya via SCP/SFTP saat cutover, atau buat tunnel baru di Cloudflare Zero Trust Dashboard.

---

## Ringkasan 4 Aplikasi

| # | Aplikasi | Domain (Spreadsheet) | Domain Aktif di Server Saat Ini | Controller | Service di Server Lama | Tunnel Name | Tunnel ID | Bisa Migrasi Tunnel Lama? |
|---|---|---|---|---|---|---|---|---|
| 1 | **WA API Inet** | `wa-api.ipangpangeran.com` | `api-wa.ipangpangeran.com` -> `http://localhost:3000` | Cloudflare Tunnel | `cloudflared.service` | `wa-api-tunnel` | `9197ee69-93ae-45f3-932f-fb7b1ba851f3` | **Ya** (locally-managed JSON) |
| 2 | **Sisma New** | `spp-smapersiapan.web.id` | `spp-smapersiapan.web.id` (Nginx 80/443 -> `:9000`) | Cloudflare DNS (Direct/Proxied A Record) | Nginx + Certbot | *(tidak pakai tunnel)* | *(tidak pakai tunnel)* | Update A record DNS |
| 3 | **Sisma Old** | `dev.ipangpangeran.com` | `dev.spp-smapersiapan.web.id` -> `http://103.196.155.102:8081` | Cloudflare Tunnel (Dashboard Token) | `cloudflared-devsisma.service` | *(Dashboard-managed)* | `2ad735ee-1211-4ab5-b38e-d649e88a1737` | **Perlu update di Dashboard** (atau buat baru) |
| 4 | **Calculator Disc** | `cal.ipangpangeran.com` | `cal.ipangpangeran.com` -> `http://localhost:8082` | Cloudflare Tunnel | `cloudflared-combined.service` | `server-sisma` | `9b60f0da-fc01-45df-b2cf-568833e337e2` | **Ya** (locally-managed JSON) |

---

## Detail & Instruksi per Tunnel

### 1. WA API Inet (`wa-api-tunnel`)
- **Tunnel ID**: `9197ee69-93ae-45f3-932f-fb7b1ba851f3`
- **Tipe**: Locally-managed (`config.yml` + credentials JSON)
- **File Credentials di Server Lama**: `/home/appuser/.cloudflared/9197ee69-93ae-45f3-932f-fb7b1ba851f3.json`
- **Config di Server Lama**: `/etc/cloudflared/config.yml` (`api-wa.ipangpangeran.com -> http://localhost:3000`)
- **Catatan Domain**:
  - Di spreadsheet tertulis `wa-api.ipangpangeran.com`, namun pengecekan DNS & config server lama menunjukkan yang aktif saat ini adalah **`api-wa.ipangpangeran.com`** (`wa-api.ipangpangeran.com` tidak memiliki DNS record).
  - Jika ingin memakai `wa-api.ipangpangeran.com`, tambahkan CNAME record di Cloudflare DNS ke `9197ee69-93ae-45f3-932f-fb7b1ba851f3.cfargotunnel.com` dan jalankan script dengan `CF_HOSTNAME=wa-api.ipangpangeran.com`.
- **Cara Migrasi**:
  - **Opsi A (Pakai Tunnel ID lama)**: Copy `/home/appuser/.cloudflared/9197ee69-93ae-45f3-932f-fb7b1ba851f3.json` via SCP ke server baru pada path yang sama, lalu jalankan `sudo bash migration/migrate-wa-api.sh`. (Matikan `cloudflared.service` di server lama saat cutover agar traffic tidak split.)
  - **Opsi B (Buat baru di Cloudflare Dashboard)**: Zero Trust -> Networks -> Tunnels -> Create a tunnel -> arahkan Public Hostname ke `http://localhost:3000`, lalu jalankan script dengan `CF_TUNNEL_TOKEN="<TOKEN>"`.

### 2. Sisma New (`spp-smapersiapan.web.id`)
- **Tidak menggunakan Cloudflare Tunnel**. Menggunakan Nginx reverse proxy port `80`/`443` (SSL Let's Encrypt Certbot) ke `http://127.0.0.1:9000`.
- **Cara Cutover**:
  1. Transfer database SQLite `/var/www/sisma_new/prisma/dev.db` dari server lama.
  2. Jalankan `sudo DB_BACKUP_FILE=/path/to/dev.db bash migration/migrate-sisma-new.sh`.
  3. Di Cloudflare DNS, ubah A record `spp-smapersiapan.web.id` (dan `www`) ke IP server baru.
  4. Jalankan Certbot di server baru: `sudo certbot --nginx -d spp-smapersiapan.web.id -d www.spp-smapersiapan.web.id --redirect`.

### 3. Sisma Old (`cloudflared-devsisma.service`)
- **Tunnel ID**: `2ad735ee-1211-4ab5-b38e-d649e88a1737`
- **Tipe**: Remotely-managed (Dashboard Token)
- **Temuan Penting**:
  - Dari log `cloudflared-devsisma`, ingress di Cloudflare Dashboard saat ini mengarah ke **`dev.spp-smapersiapan.web.id -> http://103.196.155.102:8081`** (masih hardcoded IP server lama, bukan `localhost:8081`!).
  - Sementara di spreadsheet tertulis `dev.ipangpangeran.com` (DNS `dev.ipangpangeran.com` aktif di Cloudflare).
- **Rekomendasi**:
  - **Opsi A (Reuse Tunnel ID `2ad735ee-1211-4ab5-b38e-d649e88a1737`)**: Ambil token tunnel dari Cloudflare Zero Trust Dashboard, **ubah Service URL di tab Public Hostname dari `http://103.196.155.102:8081` menjadi `http://localhost:8081`** (dan tambahkan hostname `dev.ipangpangeran.com` jika diperlukan), lalu jalankan `sudo CF_TUNNEL_TOKEN="<TOKEN>" bash migration/migrate-sisma-old.sh`.
  - **Opsi B (Buat Tunnel Baru — paling bersih)**: Buat tunnel baru di Cloudflare Zero Trust Dashboard, tambahkan Public Hostname `dev.ipangpangeran.com` (dan/atau `dev.spp-smapersiapan.web.id`) -> `http://localhost:8081`, lalu jalankan script dengan `CF_TUNNEL_TOKEN="<TOKEN_BARU>"`.

### 4. Calculator Discount (`server-sisma`)
- **Tunnel ID**: `9b60f0da-fc01-45df-b2cf-568833e337e2`
- **Tipe**: Locally-managed (`/root/.cloudflared/combined.yml` + credentials JSON)
- **File Credentials di Server Lama**: `/root/.cloudflared/9b60f0da-fc01-45df-b2cf-568833e337e2.json`
- **Ingress**: `cal.ipangpangeran.com -> http://localhost:8082`
- **Cara Migrasi**:
  - **Opsi A (Pakai Tunnel ID lama)**: Copy `/root/.cloudflared/9b60f0da-fc01-45df-b2cf-568833e337e2.json` via SCP ke `/etc/cloudflared/9b60f0da-fc01-45df-b2cf-568833e337e2.json` di server baru, lalu jalankan `sudo bash migration/migrate-calculator-discount.sh`. (Matikan `cloudflared-combined.service` di server lama saat cutover.)
  - **Opsi B (Buat baru di Cloudflare Dashboard)**: Buat tunnel baru -> Public Hostname `cal.ipangpangeran.com -> http://localhost:8082`, lalu jalankan script dengan `CF_TUNNEL_TOKEN="<TOKEN>"`.
