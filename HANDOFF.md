# Handoff

Per 7 Desember 2026. Untuk yang akan melanjutkan pengembangan. Cara pakai ada di [README.md](README.md).

## Tujuan

Versi web (localhost) untuk konfigurasi MK Button, sebagai alternatif aplikasi Android resmi.

## Kondisi sekarang

Aplikasi berjalan. Vanilla JavaScript (ES modules), tanpa dependency, tanpa build step.

### Sudah diuji di perangkat asli (satu unit BXP-B-D, firmware V2.0.3)

- Login password
- Baca semua tab
- Simpan: identitas, empat slot alarm, dismiss alarm, interval klik, power saving, accelerometer. Pengujian ini menulis ulang nilai yang sama.
- Perubahan nyata: interval klik diubah 600 → 700 ms, tetap 700 setelah sambung ulang, lalu dikembalikan
- Remote reminder buzzer: perintah dibalas `aa`. **Bunyinya belum dikonfirmasi secara fisik.**

### Belum diuji di perangkat asli

- Seluruh varian **BXP-B-CR**
- BXP-B-D firmware tipe 0
- Ganti password, matikan beacon, factory reset, reset penghitung baterai
- Mengubah quick switch
- Remote reminder LED, dismiss alarm sekarang
- Menulis frame UID dan iBeacon
- Hapus penghitung event, data live accelerometer

## Hal yang tidak kelihatan dari kode

**Asal protokol.** Source di repo vendor hanya layar pemilih tipe. Logikanya ada di `app/libs/*.aar`, dan protokolnya di `libs/mokoSupport.jar` di dalam AAR. Cara membacanya: ekstrak AAR dengan `unzip`, lalu dekompilasi dengan Fernflower bawaan Android Studio (`plugins/java-decompiler/lib/java-decompiler.jar`). Test vector di `test.js` diambil dengan memanggil `OrderTaskAssembler` milik vendor.

**README repo vendor menyesatkan.** Isinya tentang SDK BeaconXPro, bukan perangkat ini.

**Header balasan beda dengan request.** Request `EA`, balasan `EB`. Balasan tulis `00` berarti ditolak, `aa` berarti diterima.

**Satuan interval LED/buzzer beda antar tipe.** Aplikasi CR mengirim input × 100, aplikasi D mengirim apa adanya, padahal keduanya berlabel "× 100 ms". Kode mengikuti masing-masing (`intervalFactor()` di `app.js`). Unit D yang diuji memang menyimpan angka kecil (1 dan 5). Lama kedip belum diukur, dan sisi CR belum diverifikasi.

**Trigger memakai ranging data yang sama dengan slot.** Form hanya punya satu field, mengikuti aplikasi asli. Menyimpan slot akan menyamakan keduanya.

**Login CR berbeda dari aplikasi asli.** Aplikasi Android tahu perlu tidaknya password dari data advertising. Browser tidak punya akses itu, jadi web menanyakannya lewat `AA07` setelah tersambung. Ini titik yang paling mungkin gagal di CR.

**Batasan Web Bluetooth.** Dialog pilih perangkat wajib dipicu klik pengguna. Karakteristik serial number (`2A25`) diblokir browser.

## Mengotomasi pengujian dengan perangkat asli

Dialog pilih perangkat bisa dikendalikan lewat Chrome DevTools Protocol, misalnya dari Playwright:

```js
const cdp = await page.context().newCDPSession(page);
await cdp.send('DeviceAccess.enable');
cdp.on('DeviceAccess.deviceRequestPrompted', async ({ id, devices }) => {
  const match = devices.filter((d) => d.name === NAMA_PERANGKAT);
  if (match.length === 1) await cdp.send('DeviceAccess.selectPrompt', { id, deviceId: match[0].id });
});
await page.click('#scan');
```

Di Windows, `deviceId` pada dialog ini sama dengan MAC address, jadi MAC bisa dikumpulkan dari hasil scan tanpa menyambung.

## Audit massal

`audit.py` (Python + `bleak`, baca saja). Dijalankan pada 20 unit BXP-B-D: **semuanya sama** dengan acuan. Satu unit tidak ditemukan pada scan 30 detik pertama dan berhasil saat diulang dengan `--scan 90`. Deteksi perbedaan diuji dengan acuan yang sengaja diubah.

**Aturan perbandingan (keputusan pemilik proyek):** nilai di dalam fitur yang off tidak ditandai beda, karena tidak berjalan. Diterapkan di `active_only()`, dites di `test_audit.py`. Rinciannya di README. Dasarnya: aplikasi Android menyembunyikan setting tersebut saat saklarnya off. Perilaku firmware-nya sendiri tidak diuji secara fisik.

**Tombol yang sulit terdeteksi.** Pada rentang lain, empat unit berulang kali tidak muncul saat scan. Setelah terbaca, keempatnya punya "tetap advertising sebelum trigger" = off di long press. Kemungkinan itu penyebabnya (belum dibuktikan). Kalau ada unit tidak ditemukan, long press dulu lalu langsung scan.

Protokol di `audit.py` adalah salinan terpisah dari `public/protocol.js`. Kalau salah satu diubah, periksa yang lain. `npm test` tidak mencakup skrip Python.

## Saran pekerjaan berikutnya

1. Ekspor konfigurasi ke JSON dari UI (format: `examples/benchmark.example.json`).
2. Terapkan JSON acuan ke perangkat, dengan pratinjau perbedaan sebelum menulis.
3. Uji di BXP-B-CR, lalu dukung CR dan D firmware tipe 0 di `audit.py`.

## Keamanan

- Jangan commit password perangkat.
- `backup/` berisi MAC dan konfigurasi perangkat asli, sudah masuk `.gitignore`.
- Server sengaja hanya mendengarkan di `127.0.0.1`.
