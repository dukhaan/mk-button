# Petunjuk untuk asisten AI

Repo ini untuk konfigurasi dan pemeriksaan tombol BLE MOKO MK Button. Detailnya di [README.md](README.md) dan [HANDOFF.md](HANDOFF.md).

## Kalau pengguna minta cek / check unit

Contoh: "cek 0201 - 0220", "check 0216", "apakah setting 0202 dan 0211 sudah sama?"

**Jalankan `audit.py` dan biarkan jendela statusnya terbuka.** Jangan pakai `--no-window` kecuali pengguna memintanya, dan jangan menggantinya dengan skrip buatan sendiri.

1. **Siapkan sekali** bila folder `.venv` belum ada:
   ```
   python -m venv .venv
   .venv\Scripts\pip install -r requirements.txt
   ```
2. **File acuan:** pakai file `.json` di `backup/`. Kalau ada lebih dari satu, tanya yang mana. Kalau tidak ada, pakai `examples/benchmark.example.json` dan beri tahu pengguna.
3. **Password:** tanyakan bila pengguna belum memberikannya. Kirim lewat environment variable `MK_PASSWORD` hanya untuk perintah itu. Jangan ditulis ke file apa pun.
4. **Beri tahu sebelum menjalankan:** jendela status akan muncul; kalau tertulis KLIK TAHAN, klik tahan tombol tersebut. Long press memicu alarm sungguhan.
5. **Jalankan** (PowerShell):
   ```powershell
   $env:MK_PASSWORD='...'; .venv\Scripts\python audit.py 0201 0220 --benchmark "backup/acuan.json"
   ```
   Bash:
   ```bash
   MK_PASSWORD='...' .venv/Scripts/python audit.py 0201 0220 --benchmark 'backup/acuan.json'
   ```
   - Rentang: `audit.py 0201 0220`
   - Satu unit: `audit.py 0216`
   - Unit tertentu: `audit.py --only 0202 0211 0216`. Jangan menulis `audit.py 0202 0216` untuk dua unit, karena artinya rentang.
6. **Waktu:** bisa beberapa menit (20 unit sekitar 3–5 menit). Pakai batas waktu panjang atau jalankan di background.
7. **Laporkan** jumlah SAMA / BEDA / GAGAL, rincian yang berbeda, dan unit yang tidak ditemukan. Exit code 1 berarti ada yang beda atau gagal, bukan skripnya rusak.

## Aturan

- Audit hanya membaca. **Jangan menulis ke tombol** tanpa persetujuan jelas dari pengguna yang menyebut unit dan nilai yang diubah.
- Banyak tombol bernama mirip. Cocokkan nama persis.
- Nilai di dalam fitur yang off tidak dihitung beda.
- Jangan commit `backup/`, `audit-results/`, atau password.

## Mengubah konfigurasi satu tombol

Gunakan aplikasi web: `npm start`, lalu buka http://localhost:8080.
