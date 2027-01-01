# DCC V2 SK Web Form

Web form mobile-first bertema dark glassmorphic untuk input hasil DCC berdasarkan sumber data tab `DCC V2 SK` di Google Spreadsheet.

## Struktur File
- `index.html` — Antarmuka web (Home, Daftar Task `DCC V2 SK`, Form Input, Riwayat).
- `api/dcc.js` — Vercel Serverless Function untuk membaca `DCC V2 SK` (`C2:H`) dan menyimpan hasil input ke tab `DCC INPUT` (otomatis dibuat jika belum ada).
- `package.json` — Konfigurasi project Node ESM untuk Vercel.

## Kolom Otomatis
- **PIC**: Diisi otomatis dari alamat `@gmail.com` user (disimpan di `localStorage` dan divalidasi di server).
- **Timestamp**: Diisi otomatis oleh server sesuai tanggal & waktu WIB (`dd/MM/yyyy HH:mm:ss`) saat data dikirim.

## Cara Upload ke GitHub & Deploy ke Vercel
1. Buat repository baru di GitHub (misalnya `dcc-v2-sk-form`).
2. Upload semua file di folder `dcc-form/` (`index.html`, `package.json`, `api/dcc.js`, `README.md`) ke repository tersebut.
3. Import repository di Vercel.
4. Pada **Settings → Environment Variables** di Vercel, tambahkan:
   - `GOOGLE_EMAIL` — email service account Google
   - `GOOGLE_PRIVATE_KEY` — private key / JSON service account Google
5. Pastikan Google Spreadsheet `1CGIb5vjOnmMnU_Br_nUYlEmbDtQjeKHV8eX1szn92PA` sudah di-**Share** (Editor) ke `GOOGLE_EMAIL`.
6. Deploy di Vercel.
