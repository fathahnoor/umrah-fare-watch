# Memasang API pencarian di Cloudflare Workers (gratis, tanpa kartu kredit)

> **Jangan dipasang dulu (diperiksa 27 Desember 2026).** Workers KV hanya menerima 1 tulisan per detik untuk kunci yang sama ([batas resmi](https://developers.cloudflare.com/kv/platform/limits/)), sedangkan penghitung jatah menulis kunci yang sama beberapa kali dalam satu pencarian. Pada uji tiruan aturan itu, pencarian paket dan kalender gagal dengan error 500. Penghitungnya perlu diperbaiki dulu.
>
> Batas harian dan bulanan juga tidak atomik di KV: pada uji dua pencarian serentak dengan batas 1, keduanya lolos dan hanya satu yang terhitung. Tanpa binding `UFW_CACHE`, pembatas per pengunjung tidak aktif sama sekali.

API ini hanya untuk pencarian harga: cek kesehatan, status sumber harga, sisa jatah, pencarian paket, dan kalender tanggal termurah. Akun, pantauan harga, kalender cakupan, dan lanjut pesan tetap di server Express. Tampilan di GitHub Pages menyesuaikan sendiri: tombol yang tidak tersedia disembunyikan.

Yang perlu disiapkan: akun GitHub (sudah ada), kunci SerpAPI dari akun SerpAPI Anda, dan berkas `worker.js`. Berkas itu dibuat dengan `npm run build:worker` (workflow Pages sengaja tidak membagikannya selama Worker belum siap).

## Lima langkah

1. Buka https://dash.cloudflare.com dan daftar akun gratis. Pilih **Workers & Pages**, lalu **Create**, pilih Worker kosong (Hello World), beri nama `umrah-fare-watch-api`, lalu **Deploy**.
2. Pada Worker itu pilih **Edit code**, hapus seluruh isi contoh, tempel seluruh isi `worker.js`, lalu **Deploy**.
3. Buka **Storage & Databases**, pilih **KV**, buat namespace bernama `ufw-cache`. Kembali ke Worker, **Settings**, **Bindings**, tambah **KV namespace** dengan nama variabel `UFW_CACHE` dan pilih `ufw-cache`.
4. Masih di **Settings** Worker, bagian **Variables and Secrets**: tambah **Secret** bernama `SERPAPI_API_KEY` berisi kunci SerpAPI, dan **Text** bernama `CORS_ALLOWED_ORIGINS` berisi `https://fathahnoor.github.io`. Simpan dan Deploy.
5. Salin alamat Worker (berakhiran `.workers.dev`). Di GitHub buka repo, **Settings**, **Secrets and variables**, **Actions**, tab **Variables**, isi `UFW_API_BASE` dengan alamat itu. Jalankan ulang workflow Pages dari tab Actions. Buka `alamat-worker/api/health`: harus tertulis `"mode":"LIVE"`.

Catatan: nama menu Cloudflare di atas sesuai dokumentasi per 27 Desember 2026 M (1448 H) dan belum dicek langsung di dashboard (Duet tidak membuat akun). Bila nama menu sedikit berbeda, cari kata Workers, KV, Bindings, dan Secrets.

## Batas gratis yang relevan (dokumentasi resmi, dicek 27 Desember 2026)

| Hal | Batas paket gratis | Sumber |
| --- | --- | --- |
| Permintaan ke Worker | 100.000 per hari | https://developers.cloudflare.com/workers/platform/limits/ |
| Waktu CPU per permintaan | 10 ms (menunggu jaringan tidak dihitung) | sama |
| Subrequest per permintaan | 50 | sama |
| KV baca | 100.000 per hari | https://developers.cloudflare.com/kv/platform/limits/ |
| KV tulis (kunci berbeda) | 1.000 per hari | sama |
| KV penyimpanan | 1 GB | sama |
| Umur simpan KV minimum | 60 detik (expirationTtl) | sama |

Perkiraan pemakaian: satu pencarian paket memanggil SerpAPI 3 sampai 4 kali (tiket, kadang tiket kedua untuk tanggal pulang yang bergeser, hotel Makkah, hotel Madinah) dan menulis KV sekitar 8 sampai 10 kali (cache dan penghitung). Dengan `SERPAPI_DAILY_LIMIT=20`, tulisan KV tetap jauh di bawah 1.000 per hari. Waktu CPU pencarian dari cache terukur sekitar 3 ms di Node pada mesin uji; angka di Cloudflare belum diukur (belum terverifikasi) dan pencarian pertama tanpa cache bisa lebih berat.

KV bersifat eventually consistent (perubahan bisa butuh sekitar 60 detik untuk terlihat di lokasi lain), jadi batas harian di Worker adalah batas lunak: pada lalu lintas sangat ramai, angka bisa terlewati sedikit. Batas bulanan akun SerpAPI tetap batas keras dari SerpAPI.

## Pengaturan yang bisa diubah (Text, bukan Secret)

- `SERPAPI_DAILY_LIMIT` (bawaan 20) dan `SERPAPI_MONTHLY_LIMIT` (bawaan 190; akun gratis 250 per bulan dibagi dengan harga acuan mingguan, paling banyak 12 per minggu): batas pencarian SerpAPI oleh situs ini.
- `SERPAPI_CACHE_TTL_MS` (bawaan 21600000, 6 jam): berapa lama permintaan yang sama dijawab dari cache. Umur harga selalu ditampilkan.
- `VISITOR_DAILY_SEARCH_LIMIT` (bawaan 10): jatah per pengunjung per hari. Pencarian paket = 1, kalender = 5.
- `VISITOR_SALT` (Secret, opsional): teks acak untuk menyamarkan alamat IP pengunjung.

## Mematikan atau mengembalikan

Hapus isi `UFW_API_BASE` di GitHub dan jalankan ulang Pages: situs kembali menampilkan "API pencarian belum terhubung" dan harga acuan. Worker bisa dihapus dari dashboard kapan saja.
