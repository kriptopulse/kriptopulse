# KriptoPulse — Cloudflare Workers Assets + D1 Kurulum Rehberi

Bu rehber, uygulamayı ücretsiz katmanlarda Cloudflare `*.workers.dev` adresinde yayınlayıp GitHub Actions üzerinden **5 dakikada bir** otomatik `15m / 1h / 4h` sinyal taraması kurmanız içindir. GitHub cron işleri yoğunlukta gecikebilir; bu aralık kesin zamanlı/anlık çalışma garantisi vermez.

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

Ardından `worker/schema.sql` içindeki tabloları (`signals_latest`, `signal_history`, `scan_state`, `scan_runs`, `watchlist`, `scan_pool`, `chart_notes`) oluşturun. Mevcut veritabanında da bu komut `IF NOT EXISTS` ile yeni `scan_runs` tablosunu ekler:
```powershell
npm run db:init:remote
```
*(Eğer `--file` ile `fetch failed` alırsanız `schema.sql` içeriğini Cloudflare Dashboard -> D1 Console üzerinden veya `npx wrangler d1 execute kriptopulse-db --remote --command "..."` ile çalıştırabilirsiniz.)*

Mevcut kurulumda `signals_latest` tablosu zaten varsa, yeni `candle_time` alanını **bir kez** ekleyin. Yeni veritabanında bu alan `schema.sql` ile zaten oluşur:
```powershell
npx wrangler d1 execute kriptopulse-db --remote --command "ALTER TABLE signals_latest ADD COLUMN candle_time INTEGER;"
npm run db:init:remote
```
İkinci komut yeni `scan_runs` sağlık tablosunu ekler. `ALTER TABLE` komutunu aynı mevcut veritabanında tekrar çalıştırmayın.

---

## 3. Güvenlik (`ADMIN_TOKEN`)
1. **Yazma uçlarını (`/api/scan`, `/api/reset-history`, `/api/pool`, `/api/watchlist`, `/api/notes`) korumak için:**
   ```powershell
   cd worker
   npx wrangler secret put ADMIN_TOKEN
   ```
   Ardından arayüzün sağ üstündeki **Anahtar / Kilit** simgesine tıklayarak aynı token'ı tarayıcınıza kaydedebilirsiniz.

Telegram bildirimi bu aşamada etkin değildir; bot tokenı veya sohbet kimliği eklemeyin. Telegram entegrasyonu sonraki aşama olarak planlanmıştır.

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

## 5. Binance Verisi İçin GitHub Actions Entegrasyonu (Önerilen)
Cloudflare Worker çıkış IP'leri Binance WAF tarafından `403` ile engellenebildiği için `.github/workflows/binance-scan.yml` iş akışı 5 dakikada bir doğrudan Binance (`data-api.binance.vision`) üzerinden tarama yapıp `POST /api/ingest` ile D1'i günceller. Her çalışmada hacme göre ilk 100 uygun USDT paritesi, ayrıca takip listesi ve elle eklenen havuz pariteleri taranır:

1. Projeyi kendi GitHub reponuza (`public` veya `private`) gönderin.
2. GitHub Repo -> **Settings -> Secrets and variables -> Actions** bölümüne şu iki secret'ı ekleyin:
   - **`WORKER_URL`**: `https://kriptopulse-worker.<kullanici>.workers.dev`
   - **`ADMIN_TOKEN`**: Worker'da tanımladığınız `ADMIN_TOKEN` değeri.
3. Workflow dosyasını GitHub deposunun varsayılan branch'ine gönderin. **Binance Signal Scanner** iş akışı en sık desteklenen 5 dakikalık cron ile çalışır; public depolarda GitHub Actions standart runner kullanımı ücretsizdir. GitHub, 60 gün depo etkinliği olmazsa public depoda schedule'ı otomatik durdurabilir.
4. GitHub Actions sekmesinde son çalışmaları ve kullanım süresini izleyin. `/api/health` ve ana ekrandaki tarama durumu son başarılı/kısmi/başarısız çalışmayı, parite kapsamını ve veri hatalarını gösterir.

