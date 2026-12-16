# KriptoPulse — Cloudflare Workers Assets + Cron + D1 Kurulum Rehberi

Bu rehber, uygulamayı **tamamen ücretsiz** Cloudflare katmanında tek bir `*.workers.dev` adresi üzerinden yayınlayıp arka planda **7/24 otomatik (1 dakikalık Cron)** `15m / 1h / 4h` sinyal taraması ve **Paper Trading** takibi kurmanız içindir.

---

## 1. Ön Hazırlık
1. Ücretsiz bir [Cloudflare](https://dash.cloudflare.com/) hesabı açın (kredi kartı gerekmez).
2. Bağımlılıkları kurun ve Wrangler ile giriş yapın:
   ```powershell
   npm install
   cd worker
   npm install
   npx wrangler login
   ```

---

## 2. D1 Veritabanını Oluşturma
```powershell
cd worker
npx wrangler d1 create kriptopulse-db
```
Çıktıda verilen `database_id` değerini `worker/wrangler.toml` içindeki `database_id` alanına yazın.

Ardından `worker/schema.sql` içindeki tabloları (`signals_latest`, `signal_history`, `scan_state`, `watchlist`, `scan_pool`, `chart_notes`) oluşturun:
```powershell
npm run db:init:remote
```
*(Eğer `--file` ile `fetch failed` alırsanız `schema.sql` içeriğini Cloudflare Dashboard -> D1 Console üzerinden veya `npx wrangler d1 execute kriptopulse-db --remote --command "..."` ile çalıştırabilirsiniz.)*

---

## 3. Güvenlik (`ADMIN_TOKEN`) ve Telegram Bildirimleri (Önerilen)
1. **Yazma uçlarını (`/api/scan`, `/api/reset-history`, `/api/pool`, `/api/watchlist`, `/api/notes`) korumak için:**
   ```powershell
   cd worker
   npx wrangler secret put ADMIN_TOKEN
   ```
   Ardından arayüzün sağ üstündeki **Anahtar / Kilit** simgesine tıklayarak aynı token'ı tarayıcınıza kaydedebilirsiniz.

2. **Telegram Bildirimleri için (Opsiyonel):**
   ```powershell
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_CHAT_ID
   ```

---

## 4. Arayüzü Derleme ve Tek Komutla Yayınlama
Önyüz (`dist/`) doğrudan Worker'ın `[assets]` ayarı (`run_worker_first = ["/api/*"]`) üzerinden sunulur; böylece statik dosyalar Worker istek kotasından düşmez.

```powershell
# 1. Kök dizinde önyüzü derleyin
cd e:\Projeler\kripto
npm run build

# 2. Worker + Arayüzü birlikte yayınlayın
cd e:\Projeler\kripto\worker
npm run deploy
```

Yayın sonrası verilen `https://kriptopulse-worker.<kullanici>.workers.dev` adresinden uygulamaya her cihazdan erişebilir, `/api/health` ile D1 durumunu doğrulayabilirsiniz.

---

## 5. %100 Binance Verisi İçin GitHub Actions Entegrasyonu (Önerilen)
Cloudflare Worker çıkış IP'leri Binance WAF tarafından `403` ile engellenebildiği için Worker Cron yerine (veya ona ek olarak) `.github/workflows/binance-scan.yml` iş akışı her 15 dakikada bir doğrudan Binance (`data-api.binance.vision`) üzerinden tarama yapıp `POST /api/ingest` ile D1'i güncelleyebilir:

1. Projeyi kendi GitHub reponuza (`public` veya `private`) gönderin.
2. GitHub Repo -> **Settings -> Secrets and variables -> Actions** bölümüne şu iki secret'ı ekleyin:
   - **`WORKER_URL`**: `https://kriptopulse-worker.<kullanici>.workers.dev`
   - **`ADMIN_TOKEN`**: Worker'da tanımladığınız `ADMIN_TOKEN` değeri.
3. GitHub Actions sekmesinden **Binance Signal Scanner** iş akışını manuel (`Run workflow`) veya 15 dakikalık otomatik takvimle çalıştırın.
4. İsterseniz `worker/wrangler.toml` içindeki `[triggers] crons` satırını kapatıp yeniden `npm run deploy` yaparak D1'in yalnızca %100 Binance verisiyle beslenmesini sağlayabilirsiniz.

