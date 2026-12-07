# MK Button Config (web)

Baca dan ubah konfigurasi tombol BLE MOKO **MK Button** (BXP-B-D dan BXP-B-CR) langsung dari browser di laptop/PC, tanpa aplikasi Android.

> Ini **bukan aplikasi resmi MOKO**. Protokolnya dipelajari dari library pada
> [mokotechnology/MK-Button-Android_SDK](https://github.com/mokotechnology/MK-Button-Android_SDK).
> Pakai dengan risiko sendiri.

![Layar awal](docs/1-hubungkan.png)

## Status pengujian

| Tipe | Simulator | Perangkat asli |
|---|---|---|
| BXP-B-D (firmware V2.0.3) | ✅ | ✅ baca, simpan, remote reminder buzzer (lihat catatan di bawah) |
| BXP-B-CR | ✅ | ❌ belum pernah dicoba |

Rincian fitur yang sudah dan belum diuji ada di [HANDOFF.md](HANDOFF.md).

## Kebutuhan

- [Node.js](https://nodejs.org) 18 atau lebih baru (diuji di versi 24)
- Google Chrome atau Microsoft Edge. Firefox dan Safari **tidak** mendukung Web Bluetooth.
- Laptop/PC dengan Bluetooth menyala (diuji di Windows 11)
- Password perangkat, bila verifikasi password aktif. Minta ke pemilik perangkat.

## Menjalankan

```bash
git clone <url-repo-ini>
cd <folder-repo>
npm start
```

Buka http://localhost:8080. Tidak perlu `npm install` karena tidak ada dependency.

Port lain: `PORT=3000 npm start` (PowerShell: `$env:PORT=3000; npm start`).

Tanpa perangkat, klik **Coba mode simulasi**. Pilih tipe `BXP-B-D` dulu kalau ingin mensimulasikan varian D.

## Cara pakai

1. Pastikan tombol tidak sedang tersambung ke HP atau komputer lain.
2. Isi **Filter nama** dengan nama Bluetooth tombol (opsional, berguna kalau banyak tombol di sekitar).
3. Isi **Password** bila perangkat memakainya.
4. Klik **Cari & hubungkan**, pilih tombol pada dialog browser.
5. Buka tab yang diinginkan. Nilai dibaca otomatis dari perangkat.
6. Ubah nilai, klik **Simpan**.
7. Klik **Putuskan** setelah selesai.

> Kalau banyak tombol bernama mirip di sekitar, periksa nama dan **MAC** di tab Perangkat sebelum menyimpan.

### Isi tiap tab

| Tab | Fungsi |
|---|---|
| Perangkat | Info dan baterai, nama, device ID, ganti password, matikan beacon, factory reset |
| Alarm mode | Single / double / long press dan abnormal inactivity: advertising, interval, Tx power, notifikasi, frame UID/iBeacon (D firmware tipe 1) |
| Quick switch | Connectable, verifikasi password, fungsi tombol fisik, scan response |
| Reminder | Dismiss alarm, bunyikan buzzer / nyalakan LED dari jauh |
| Setting | Interval klik, penghitung jumlah tekan, power saving, accelerometer |

### Tindakan yang perlu hati-hati

| Tindakan | Akibat |
|---|---|
| Mematikan **Connectable** | Tombol tidak bisa disambungkan lagi untuk dikonfigurasi |
| **Ganti password** | Koneksi putus. Kalau password hilang, tombol tidak bisa diakses |
| **Matikan beacon** | Butuh tombol fisik untuk menyalakan lagi |
| **Factory reset** | Semua konfigurasi kembali ke bawaan pabrik |

Sakelar di tab **Quick switch** langsung ditulis ke perangkat begitu diklik, tanpa tombol Simpan.

## Cara kerja

```
┌──────────────────┐  file statis   ┌──────────────────┐   Web Bluetooth   ┌────────────┐
│ server.js        │ ─────────────► │ Chrome / Edge    │ ◄───────────────► │ MK Button  │
│ 127.0.0.1:8080   │                │ app.js, device.js│       (BLE)       │            │
└──────────────────┘                └──────────────────┘                   └────────────┘
```

`server.js` hanya mengirim file HTML/JS/CSS ke browser. Komunikasi dengan tombol terjadi langsung antara browser dan perangkat. Tidak ada data yang dikirim ke server luar.

### Alur koneksi

1. Browser menampilkan dialog pilih perangkat.
2. Sambung GATT, aktifkan notifikasi pada service `AA00`.
3. Baca apakah verifikasi password aktif, lalu login bila perlu.
4. Deteksi tipe (CR atau D) dari versi software.
5. Baca konfigurasi per tab. Tahap koneksi tidak mengubah konfigurasi apa pun.

### Alur simpan

1. Input divalidasi dulu. Kalau ada yang salah, tidak ada yang dikirim.
2. Perintah dikirim satu per satu, menunggu balasan tiap perintah (timeout 3 detik).
3. Nilai dibaca ulang dari perangkat supaya tampilan sesuai isi sebenarnya.

Tombol **Simpan** baru aktif setelah pembacaan berhasil, supaya form kosong tidak menimpa konfigurasi.

Penyimpanan tidak bersifat transaksi: kalau koneksi putus di tengah jalan, sebagian nilai bisa sudah berubah. Sambungkan lagi dan periksa.

### Format paket

Service `0000aa00-0000-1000-8000-00805f9b34fb`

| Karakteristik | Fungsi |
|---|---|
| `AA01` | Baca/tulis parameter |
| `AA02` | Notifikasi alasan putus koneksi |
| `AA06` | Data accelerometer |
| `AA07` | Password |

```
Request : EA  <00=baca | 01=tulis>  <key>  <panjang>  <data...>
Response: EB  <00=baca | 01=tulis>  <key>  <panjang>  <data...>
```

Daftar key ada di [`public/protocol.js`](public/protocol.js).

## Output yang dihasilkan

### 1. Tampilan konfigurasi

Gambar di bawah diambil dari **mode simulasi**, jadi nilainya bukan nilai perangkat asli.

| Tab Perangkat | Tab Alarm mode |
|---|---|
| ![Perangkat](docs/2-perangkat.png) | ![Alarm mode](docs/3-alarm-mode.png) |

![Reminder](docs/4-reminder.png)

### 2. Perubahan pada perangkat

Setelah **Simpan**, nilai tersimpan di tombol dan tetap ada setelah koneksi diputus. Muncul notifikasi `Tersimpan`, atau pesan error bila ditolak.

### 3. Log BLE

Panel **Log BLE** di bagian bawah halaman menampilkan byte yang dikirim (`TX`) dan diterima (`RX`). Isi password disamarkan. Contoh:

```
15.18.39 TX password ea 00 23 00              ← apakah verifikasi password aktif?
15.18.39 RX password eb 00 23 01 01           ← ya
15.18.39 TX password ea 01 55 08 **           ← login
15.18.39 RX password eb 01 55 01 aa           ← diterima (aa)
15.24.52 TX params   ea 01 40 04 00 14 00 05  ← bunyikan buzzer: durasi 20, interval 5
15.24.53 RX params   eb 01 40 01 aa           ← diterima
```

Log hanya tersimpan di halaman (maksimal sekitar 300 baris) dan hilang saat halaman dimuat ulang. Salin manual kalau perlu.

### 4. Laporan audit massal

Lihat bagian di bawah. Aplikasi web sendiri belum bisa mengekspor atau mengimpor konfigurasi.

## Audit banyak tombol (`audit.py`)

Skrip Python untuk membandingkan setting banyak tombol **BXP-B-D (firmware tipe 1)** dengan satu file acuan. Skrip ini **hanya membaca**; satu-satunya perintah tulis yang dikirim adalah login password.

Butuh Python 3.9 atau lebih baru (diuji di 3.11, Windows 11).

```powershell
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python audit.py 0161 0180 --benchmark examples/benchmark.example.json
```

Di Linux/macOS ganti `.venv\Scripts\` dengan `.venv/bin/` (belum diuji; di macOS yang tampil bukan MAC address).

Angka `0161 0180` adalah rentang **nama Bluetooth** tombol. Untuk unit yang tidak berurutan pakai `--only 0202 0211 0216`. Password ditanyakan saat dijalankan, atau diambil dari `MK_PASSWORD`.

**Memakai asisten AI** (mis. Claude Code): buka folder repo ini lalu minta saja "cek 0201 - 0220". Petunjuk di [`AGENTS.md`](AGENTS.md) menyuruhnya menjalankan audit dengan jendela status.

| Opsi | Default | Fungsi |
|---|---|---|
| `--benchmark` | `examples/benchmark.example.json` | file acuan |
| `--parallel` | 3 | jumlah koneksi sekaligus, turunkan bila sering gagal |
| `--retries` | 2 | percobaan ulang bila koneksi gagal |
| `--scan` | 90 | batas menunggu satu unit muncul (detik) |
| `--alert` | 10 | minta unit ditekan bila belum muncul setelah sekian detik |
| `--no-window` | | tanpa jendela status, hanya teks di terminal |

**Jendela status.** Selama audit, muncul jendela yang menampilkan status tiap unit:

| Status | Arti |
|---|---|
| Mencari device | belum terdeteksi |
| KLIK TAHAN! | belum muncul setelah `--alert` detik, klik tahan tombol tersebut |
| Ditemukan, antre | terdeteksi, menunggu giliran disambung |
| Sedang dicek | tersambung dan setting sedang dibaca |
| SAMA / BEDA | hasil perbandingan; klik baris BEDA untuk rinciannya |
| GAGAL | tidak ditemukan atau tidak bisa dibaca, alasannya di kolom Keterangan |

![Audit berjalan](docs/5-audit-berjalan.png)

![Audit selesai](docs/6-audit-selesai.png)

Gambar di atas memakai data contoh. Jendela tetap terbuka setelah selesai sampai kamu tutup.

Scan berjalan terus dan tiap unit langsung dicek begitu terdeteksi, jadi beberapa unit bisa diproses bersamaan. Peringatan KLIK TAHAN bisa muncul untuk unit yang sebenarnya menyusul sendiri beberapa detik kemudian, terutama saat mencari banyak unit. Naikkan `--alert` bila terlalu cepat.

> Long press memicu **alarm sungguhan** (LED, buzzer, dan advertising alarm sesuai setting) serta menambah penghitung long press. Kalau ada sistem penerima alarm yang aktif, beri tahu operatornya dulu.

Contoh hasil (MAC disamarkan):

```
Nama   MAC               Baterai       Hasil
0001   00:00:00:00:00:01 3144 mV 100%  sama
0002   00:00:00:00:00:02 3144 mV 100%  3 BEDA
0003   -                 -             GAGAL: tidak ditemukan

0002:
  quickSwitch.scanResponse: acuan=False perangkat=True
  alarmSlots[long press].trigger.durationS: acuan=60 perangkat=30
  settings.effectiveClickIntervalMs: acuan=700 perangkat=600

Sama: 1  Beda: 1  Gagal: 1  (40 detik)
```

Sebagai patokan waktu, 20 tombol butuh sekitar 5 menit.

Laporan lengkap juga disimpan di `audit-results/` (tidak ikut ke Git karena berisi MAC).

**Yang dibandingkan:** tipe, firmware, hardware, quick switch, empat slot alarm, dismiss alarm, remote reminder, dan setting. Nama harus sama dengan nama yang dicari, dan device ID harus berpola `0161` → `000161`.

**Yang tidak dibandingkan:** MAC, baterai, tanggal produksi, penghitung event.

**Fitur yang off tidak dihitung beda.** Isinya tidak berjalan, jadi perbedaan di dalamnya diabaikan, asalkan fiturnya off **di acuan dan di tombol**:

| Kondisi | Yang diabaikan |
|---|---|
| Slot alarm off | seluruh isi slot |
| Slot on, alarm mode off | setting trigger, notifikasi, waktu diam |
| Tipe notifikasi tidak memakai LED/buzzer | durasi dan interval kanal itu |
| Power saving off | waktu diam |

Kalau salah satu sisi on, tetap dilaporkan. Perbedaan yang diabaikan masih tercatat di bagian `ignored` pada laporan JSON.

Untuk membuat acuan sendiri, salin [`examples/benchmark.example.json`](examples/benchmark.example.json) lalu ubah nilainya.

## Pengujian

```bash
npm test
```

Menjalankan 6 tes: byte perintah dibandingkan dengan keluaran library Android vendor, parsing balasan, dan alur koneksi terhadap simulator. Tidak butuh perangkat.

Perbandingan dan pencarian pada audit dites terpisah:

```powershell
.venv\Scripts\python -m unittest test_audit
```

## Struktur

```
├── server.js          server statis lokal (hanya 127.0.0.1)
├── test.js            tes protokol dan simulator
├── audit.py           audit banyak tombol (Python)
├── status_window.py   jendela status untuk audit.py
├── AGENTS.md          petunjuk untuk asisten AI (CLAUDE.md merujuk ke sini)
├── test_audit.py      tes perbandingan dan pencarian banyak unit
├── requirements.txt   dependency audit.py
├── public/
│   ├── index.html
│   ├── style.css
│   ├── app.js         tampilan dan form
│   ├── device.js      Web Bluetooth, antrean perintah, login, deteksi tipe
│   ├── protocol.js    UUID, key, encode/decode byte
│   └── mock.js        simulator
├── docs/              gambar untuk README
└── examples/          contoh format acuan konfigurasi
```

## Kalau bermasalah

| Gejala | Yang dicek |
|---|---|
| Tombol "Cari & hubungkan" tidak aktif | Pakai Chrome/Edge, buka lewat `http://localhost` (bukan alamat IP jaringan) |
| Perangkat tidak muncul di dialog | Bluetooth PC menyala, tombol menyala dan dekat, tidak sedang tersambung ke HP, filter nama benar |
| `Password salah` | Pastikan password perangkat benar |
| `Service AA00 tidak ada` | Perangkat yang dipilih bukan MK Button |
| `Tipe perangkat tidak dikenali` | Pilih tipe secara manual |
| `Timeout menunggu balasan` | Dekatkan perangkat, sambung ulang, lampirkan Log BLE saat melapor |

## Belum ada

- Update firmware (DFU)
- Ekspor riwayat event
- Ekspor/impor konfigurasi, dan menerapkan acuan ke banyak tombol
- Daftar scan beserta data advertising (browser hanya menyediakan dialog pilih)
- Tanggal produksi untuk CR dan D firmware tipe 0 (diblokir Web Bluetooth)
