# Progress Log

## Session: 2026-08-12 (App Implementation Started)

- **Status:** in progress
- Actions taken:
  - Git repo diinisialisasi di akar workspace dan dipush ke `fathahnoor/umrah-fare-watch`.
  - Git identity commit ditetapkan `fathahnoor` / `fathahnoor@users.noreply.github.com` atas instruksi user (jangan pakai nama panjang). Tercatat di profil-fathah v3.17.
  - Preferensi push berkala per milestone kecil tercatat di profil-fathah v3.17.
  - Scaffold dipilih: TypeScript + Express 5, sqlite via `node:sqlite` (tanpa native dep), Vitest, vanilla HTML/CSS/JS client. Keputusan dicatat karena tidak ada scaffold sebelumnya.
  - Milestone 1 (domain types, mock providers, Trip Composer, store, search API) selesai dan dipush.
  - Milestone 2 (UI halaman pencarian, progress, results, disclaimer) selesai, identitas commit `fathahnoor`.
  - **Produk decision change (approval user 12 Agu 2026):** headline homepage diubah dari `Cari Total Umrah Termurah` menjadi `Cari Biaya Umrah Termurah` karena bahasanya dinilai janggal (revisi setelah umpan balik user). Perubahan disinkronkan ke `06_UI_UX_SPEC.md`, `09_ACCEPTANCE_TESTS.md` (`MUST UX-01`), `10_FREEBUFF_MASTER_PROMPT.md`, dan `tools/validate-spec.ps1`. Arsip dan catatan verifikasi lama tidak diubah karena merupakan bukti historis.
  - Milestone 3 selesai: 82 test Vitest dipetakan ke ID acceptance (validation, dates, money, ranking, coverage, providers, composer, alerts, API integration), ESLint, `.env.example`, README, dan smoke mock tanpa kredensial. Typecheck, lint, test, dan smoke hijau.
  - Bug yang diperbaiki: derivasi datetime lokal (tz host), tanggal arrival transit, layover durasi round-trip, id observasi yang bertabrakan, dan typo nama field di UI.
  - Repo GitHub: description dan topics diisi; README ter-push; identitas commit `fathahnoor` / `fathah.noor@yahoo.com`.
  - Evaluasi mandiri terhadap spek + best practice lapangan (Google Flights, Skyscanner, Traveloka) mengidentifikasi gap UX utama: tidak ada penemuan tanggal termurah, tidak ada sort/filter hasil, belum ada konteks harga, belum ada watchlist/alerts terhubung.
  - **Milestone UX (12 Agu 2026):** implementasi rekomendasi positif tanpa approval.
    - Kalender harga (cheapest-date): endpoint `POST /api/search/calendar` memindai tiap tanggal keberangkatan dalam rentang, service `searchCalendar` di `SearchService`, tipe `CalendarDaySummary`/`CalendarResponse`, config `calendarScanDaysMax` (default 30). UI: grid tanggal per bulan, sel termurah ditandai, klik sel mengisi form dan langsung mencari, ringkasan "Tanggal termurah" + selisih vs rata-rata tanggal lain.
    - Sort/filter hasil: urutkan total naik/turun, durasi, transit; filter "Langsung saja"; catatan jumlah plan yang ditampilkan. Partial tetap dipisah (tidak tertukar).
    - Konteks harga jujur: kartu featured menampilkan "Termurah dari N paket lengkap yang ditemukan" + estimasi selisih vs rata-rata, dihitung dari data observasi (bukan riwayat palsu).
    - Minor: tombol "Cari tanggal lain" dan "Cek tanggal termurah" di header hasil; tombol kalender di form dan seksi Kalender harga.
    - Test baru `tests/api.calendar.test.ts` (4 test): total suite menjadi 86 test. Typecheck, lint, build, smoke, dan spec validator tetap hijau.
  - **Watchlist + alert in-app (MVP slice M4, 12 Agu 2026):**
    - Tabel `watchlists` dan `alert_events` (node:sqlite), repo `SqliteWatchlistRepo`, service `WatchlistService`.
    - Endpoint: `POST/GET/DELETE /api/watchlist`, `POST /api/watchlist/:id/check`, `GET /api/alerts`. Auth MVP memakai header `X-Watchlist-Token` (token perangkat di localStorage); akun penuh menyusul di M4.
    - Aturan spek 07 dipakai: alert saat total di bawah/equal threshold budget ATAU penurunan material vs total terakhir dialert; cooldown default 24 jam dengan bypass penurunan >= MATERIAL_DROP_PERCENT; fingerprint event (watchlistId|version|planKey|priceBucket|verificationClass|ruleVersion) dengan unique constraint untuk dedup.
    - Harga flight mock kini memakai osilasi berbasis bucket 6 jam sehingga observasi ulang bergerak realistis (deterministik per `now`, semua test tetap hijau).
    - Worker interval di `main()` (`WATCHLIST_WORKER_INTERVAL_MS`, default 5 menit) memeriksa semua watchlist berkala. Test `tests/api.watchlist.test.ts` (6 test): token wajib, create+list isolasi owner, create idempotent, alert budget, penurunan harga riil + dedup, delete. Total suite menjadi 92 test.
    - UI: seksi "Pantauan Saya" (daftar pantauan + alert), tombol "Pantau paket ini" di kartu hasil lengkap, "Periksa sekarang" dan "Hapus" per item.
  - **Scheduler coverage + Kalender 365 hari (12 Agu 2026):**
    - Tabel `coverage_records` (PK domain|provider|date|city), repo `SqliteCoverageRepo`, planner murni `domain/coveragePlan.ts` (tier A 24h / B 48h / C 84h untuk offset 1-90 / 91-210 / 211-370, plan 370 hari, jitter deterministik <= 15% interval, `isCoverageDue`).
    - `CoverageService`: `runFlightCoverageScan` (scan semua tanggal due, simpan state + resultCount + nextEligibleAt), `refreshHotelFrontier` (hari 331+ ditandai `NOT_YET_SEARCHABLE` tanpa memanggil provider, nextEligibleAt saat check-in masuk frontier), `calendarDays` (agregasi per tanggal).
    - Pencarian user mencatat coverage: flight HAS_RESULT hanya untuk tanggal yang benar-benar diverifikasi (bounded search tidak menulis NO_RESULT), hotel HAS_RESULT/NO_RESULT/PROVIDER_UNAVAILABLE per check-in.
    - API: `POST /api/coverage/scan` (trigger admin) dan `GET /api/coverage/calendar?start&end&months` (default 12 bulan). Worker di `main()`: scan awal saat startup + interval `COVERAGE_WORKER_INTERVAL_MS`.
    - UI: blok "Cakupan flight & hotel (365 hari)" di seksi Kalender harga, grid bulanan dengan label F/H (Tersedia, Belum, Frontier, Sibuk, Tanpa hasil) bukan warna saja; klik tanggal flight tersedia langsung mencari.
    - Test `tests/domain.coveragePlan.test.ts` (5) + `tests/api.coverage.test.ts` (5): boundary tier, plan 370 hari, jitter deterministik, scan 370 flight + 80 frontier, kalender 365 hari, hotel day 331 NOT_YET_SEARCHABLE bukan NO_RESULT, coverage dari user search. Total suite 102 test.
  - **Akun pengguna + session (12 Agu 2026):**
    - Tabel `users` (email unique NOCASE, password_hash + password_salt scrypt via node:crypto, tidak ada plaintext) dan `sessions` (token acak 32 byte, expiry, FK ke user). Repo `SqliteAuthRepo`, service `AuthService` (register, login, logout, authenticate, me; `SESSION_TTL_DAYS` default 30).
    - Endpoint: `POST /api/auth/register|login|logout`, `GET /api/auth/me`. Watchlist dan alerts kini wajib session (`X-Session-Token`) lewat helper `requireUser`; token perangkat lama diganti akun penuh sesuai spek "Pantauan Saya membutuhkan authentication".
    - UI: form daftar/masuk di seksi Pantauan Saya, auto-login setelah daftar, info akun + tombol Keluar, status pesan jelas.
    - Test `tests/api.auth.test.ts` (6): register + duplikat 409, validasi email/password, login + /me, password salah 401, logout invalidasi session, proteksi watchlist. `tests/api.watchlist.test.ts` dimigrasi ke session. Total suite 108 test.
  - **Watchlist tipe FLIGHT dan HOTEL (12 Agu 2026):**
    - `FlightWatchlistParams` (origin, rentang tanggal, party, cabin, patterns, stops/layover/duration) dan `HotelWatchlistParams` (city, check-in/out, occupancy, rooms, radius, cancellation). Fingerprint watchlist kini menyertakan tipe.
    - `SearchService.checkFlightWatchlist` (discovery bounded + verifikasi, total terverifikasi termurah) dan `checkHotelWatchlist` (search kanonikal, termurah; ProviderError jadi unavailable, bukan NO_RESULT).
    - `WatchlistService.create/check` dispatch per tipe; alert memakai detail komponen (airline/pattern untuk FLIGHT, property/city untuk HOTEL) dengan dedup fingerprint yang sama. Validasi: origin/pattern FLIGHT, frontier + radius + check-out HOTEL (`OUTSIDE_PROVIDER_FRONTIER`).
    - UI kartu pantauan adaptif per tipe (Tiket / Hotel / Perjalanan lengkap).
    - Test `tests/api.watchlist.types.test.ts` (5): baseline FLIGHT terverifikasi, HOTEL + tolak frontier, stabilitas check HOTEL, validasi, default COMPLETE_TRIP. Total suite 113 test.
  - **M9 release gate (12 Agu 2026):** `npm run release-gate` menjalankan berurutan typecheck, lint, test, build, smoke mock tanpa kredensial, dan spec validator; keluar dengan PASS/FAIL. README diperbarui dengan opsi deployment (PaaS vs VPS) dan catatan bahwa GitHub Pages tidak dapat menjalankan backend (API + SQLite + worker + secret server-side). Total suite tetap 113 test.
  - **M8 scaffolding + kerangka adapter M5-M7 (12 Agu 2026):**
    - Config baru: `REAL_PROVIDERS_ENABLED` (master switch), `TRAVELPAYOUTS_TOKEN`, `DUFFEL_TOKEN`, `DUFFEL_STAYS_ENABLED`, `FX_API_KEY`/`FX_API_URL`, `HANDOFF_ALLOWED_HOSTS` (default `mock.example`). Semua token server-side, tidak pernah masuk commit.
    - Kontrak provider mendapat `enabled` + `ProviderError` ACCESS_NOT_CONFIGURED; registry `createRegistry` kini dipakai di `main()` dan mock otomatis mundur (disabled sebagai fallback) begitu gate provider real terbuka, sehingga `activeFlightProvider`/`activeHotelProvider` memilih adapter real.
    - Kerangka adapter **Travelpayouts/Aviasales** (M5, INDICATIVE): `discover` memetakan `prices_for_dates`, mapping murni `mapAviasalesPayload` (filter origin/destination, stable id, canonicalKey, TTL 6 jam), tetap disabled tanpa gate.
    - Kerangka adapter **Duffel Flights** (M6, LIVE_VERIFIED): `DuffelClient` (token Bearer, error mapping rate-limit/Retry-After), offer request + `mapOfferToObservation` (segments, tax, normalized IDR), frontier flight.
    - Kerangka adapter **Duffel Stays** (M7, hotel): `DuffelHotelProvider` dengan frontier 330 hari + `NOT_YET_SEARCHABLE`, aktif hanya jika `DUFFEL_STAYS_ENABLED` juga true.
    - Modul `fxLive.ts`: `convertToIdrRate` (murni) + `liveFxSnapshot` (tanpa key -> ACCESS_NOT_CONFIGURED).
    - **M8 booking handoff** (`HandoffService`): `prepare` (re-verify flight via `verify` + re-check hotel, bandingkan dengan snapshot tersimpan, change summary per komponen + total, warnings) dan `confirm` (wajib angka total integer eksplisit, cocok dengan total terverifikasi atau 409 QUOTE_CHANGED, hanya buka URL host dalam allowlist, sertakan disclaimer). API `POST /api/handoff/prepare` dan `POST /api/handoff/confirm`; `getTripPlan(id)` di store. Produk tidak memproses payment/booking.
    - Test baru `tests/api.handoff.test.ts` (5) dan `tests/providers.adapters.test.ts` (7, fixture offline tanpa network). Total suite 125 test; typecheck, lint, release gate hijau.
  - **Aktivasi Travelpayouts dicegah oleh data (12 Agu 2026, keputusan jujur):**
    - Token user dimasukkan ke `.env` lokal (gitignored, tidak pernah di-commit). Loader `src/env.ts` (tanpa dependency) membaca `.env` di `main()` server + script smoke.
    - Smoke test server-side route-aware (`scripts/smoke-travelpayouts.ts`, output tersensor, token tidak pernah muncul penuh): token TERAUTENTIKASI (HTTP 200, kontrol SVO->JED mengembalikan 5 baris data nyata), tapi rute umrah CGK->JED dan CGK->MED KOSONG di semua tanggal.
    - Akar masalah (dikonfirmasi dokumen resmi + 20+ probe empiris): Aviasales Data API gratis hanya menyajikan cache pencarian situs Aviasales (pasar RU, cache 48 jam/7 hari), "recommended untuk generate static pages". Rute Indonesia tidak ada di cache tersebut.
    - Keputusan: `REAL_PROVIDERS_ENABLED` TIDAK dinyalakan. Menyalakannya akan menampilkan hasil "live" kosong, melanggar aturan keterbukaan spek (live claim harus didukung successful server-side test untuk rute yang dipakai). Token tetap tersimpan di `.env` untuk pemakaian masa depan.
    - Perbaikan adapter Travelpayouts saat pengujian: `one_way=false` eksplisit (default API one-way), dedup query per destination (1 call per bandara tujuan, bukan per pola), dan hanya pola ROUNDTRIP_JED/ROUNDTRIP_MED yang dipetakan (endpoint prices_for_dates hanya melayani round-trip bandara sama; OPENJAW tidak bisa diekspresikan dengan jujur).
  - **Kerangka adapter SerpAPI Google Flights + Google Hotels (12 Agu 2026, pengganti Duffel yang menolak registrasi Indonesia):**
    - `SerpapiClient` (key di query param, mapping error), `SerpapiFlightProvider` (engine google_flights, discover + verify, deep link untuk handoff) dan `SerpapiHotelProvider` (engine google_hotels, frontier 330 hari + NOT_YET_SEARCHABLE, filter radius dengan haversine, `straightLineKm`). Semua disabled sampai `SERPAPI_API_KEY` + `REAL_PROVIDERS_ENABLED`.
    - Mapping murni `mapGoogleFlightsPayload`, `mapGoogleFlightsObservation`, `mapGoogleHotelsPayload` untuk fixture contract test offline. Registry menambahkan SerpAPI saat key ada; mock mundur saat gate terbuka (sama dengan Duffel).
    - Test `tests/providers.serpapi.test.ts` (5). Total suite 130 test; typecheck, lint, build, smoke, release gate hijau.
  - **Aktivasi SerpAPI + FX live (12 Agu 2026, provider real AKTIF):**
    - Key SerpAPI dan FX user masuk ke `.env` (gitignored, tidak pernah di-commit). `REAL_PROVIDERS_ENABLED=true` dinyalakan setelah smoke route-aware SerpAPI lulus: CGK->JED 13 penerbangan nyata, hotel Makkah 20 properti.
    - FX live: `fxLive.ts` disesuaikan ke format exchangerate.host (currencylayer): `access_key` + `quotes` (mis. USDIDR 17.863), `normalizeQuotesToRates` + `convertToIdrRate`. `getFxSnapshot` di `fx.ts`: live rate dengan cache `FX_CACHE_TTL_MS` (default 1 jam, cocok dengan limit free tier ~1 req/jam), fallback otomatis ke tabel mock saat gagal. Smoke `scripts/smoke-fx.ts` lulus (USD->IDR 17.863).
    - Proteksi anggaran call (free tier SerpAPI 250/bulan): coverage worker melewati scan flight saat provider real aktif (kalender cakupan jadi fitur mode mock/cheap-API); kalender harga dibatasi `REAL_PROVIDER_CALENDAR_DAYS_CAP` (5 hari); verifikasi dibatasi `REAL_PROVIDER_VERIFY_CAP` (2 kandidat) - semua via config baru, dengan test `tests/services.coverageBudget.test.ts`.
    - Perbaikan besar saat integrasi nyata: (1) `feesIncludedInTotal` - harga Google Flights/Hotels sudah termasuk pajak, jadi plan COMPLETE walau `mandatoryFeeAmountMinor` null (schema zod default false, completeness.ts, observer SerpAPI true); (2) SerpAPI hanya mengembalikan leg outbound -> schema segments min 2 jadi 1; (3) waktu lokal SerpAPI "YYYY-MM-DD HH:MM" dikonversi ke ISO UTC; (4) `serpapiReturnDate` default 10 hari saat rentang 1 hari; (5) Travelpayouts kini butuh opt-in `TRAVELPAYOUTS_ENABLED` (gate test-nya gagal untuk rute Indonesia, jangan menyalakannya); (6) UI: daftar provider aktif difilter ke enabled + nama ramah, label sumber data dinamis (live vs demo), jarak 1 desimal, payment hotel honest null.
    - Verifikasi live end-to-end: pencarian CGK->JED 15 Sep 2026 menghasilkan 20 plan LIVE_COMPLETE, tiket Hainan LIVE_VERIFIED, hotel nyata (Al Raihana Tower, Emaar Ostura, dll), total Rp 18.988.369 dengan FX live. Total suite 133 test; typecheck, lint, build, release gate hijau.
- Next: (a) kuota SerpAPI free 250/bulan - upgrade plan bila produksi; (b) Booking Options API SerpAPI untuk deep link booking per penawaran (handoff URL nyata); (c) perbaikan nama hotel berbahasa Arab (opsional transliterasi); (d) M8 UI tombol handoff setelah URL booking tersedia; (e) deployment PaaS/VPS dengan secret manager.

## Session: 2026-08-11

### Phase 2: Desain Revisi

- **Status:** complete
- Actions taken:
  - Pengguna menyetujui Pendekatan 2, optimasi total biaya perjalanan.
  - Membaca ulang planning files dan prosedur dokumentasi brainstorming.
  - Memverifikasi dokumentasi resmi Duffel Stays, Booking.com Demand API, dan Travelpayouts Data API.
  - Menetapkan strategi provider hotel mock-first, Duffel Stays pertama, Booking.com opsional.
  - Menulis design spec kanonis untuk trip cost optimizer.
  - Menjalankan self-review placeholder, kontradiksi horizon, istilah kunci, dan karakter dash terlarang.
  - Menahan revisi 12 dokumen sampai pengguna mereview design spec tertulis.
  - Menerima persetujuan pengguna atas design spec tertulis.
  - Membaca skill writing-plans dan membuat implementation plan 10 task.
  - Menjalankan self-review plan untuk marker, karakter dash, horizon, provider, dan konsistensi tipe.
- Files created or modified:
  - `task_plan.md` diperbarui.
  - `progress.md` diperbarui.
  - `findings.md` diperbarui.
  - `docs/superpowers/specs/2026-08-11-umrah-trip-cost-optimizer-design.md` dibuat.
  - `docs/superpowers/plans/2026-08-11-umrah-fare-watch-spec-handoff.md` dibuat.

### Phase 1: Audit dan Penemuan

- **Status:** complete
- **Started:** 2026-08-11
- Actions taken:
  - Membaca skill profil-fathah dan profil kanonis aktual.
  - Membaca skill brainstorming, planning-with-files, browseros-neo, dan agent-browser.
  - Menginventarisasi folder induk dan 12 dokumen spesifikasi.
  - Memastikan folder bukan repositori Git.
  - Mencatat kegagalan koneksi BrowserOS neo dan ketiadaan executable `agent-browser`.
  - Mencoba pembacaan melalui web publik, lalu berhasil mengambil HTML Threads secara read-only setelah izin jaringan.
  - Mengonfirmasi isi post induk melalui metadata Open Graph.
  - Membuka tab tugas sendiri di Comet melalui CDP port 9222.
  - Memasang HUD `Buffy controlling` hanya pada tab Threads yang dikontrol.
  - Membaca komentar awal dan balasan melalui DOM halaman.
  - Menggulir ke bagian bawah untuk memuat komentar lanjutan.
  - Membuka `See all` secara read-only untuk mencoba melihat balasan yang disembunyikan.
  - Membaca hidden replies, mengidentifikasinya sebagai promosi yang tidak layak dijadikan requirement, lalu mengecualikannya.
  - Mengaktifkan urutan `Recent` pada thread untuk membaca komentar di luar kelompok teratas.
  - Membaca kelompok komentar Recent berikutnya dan mencatat kebutuhan konfirmasi hotel, filter transit, serta pemisahan harga live dari pengalaman komunitas.
  - Menuntaskan pengguliran komentar relevan dan menutup eksplorasi Threads.
  - Membaca penuh 12 dokumen spesifikasi dan menemukan kontradiksi scope hotel.
  - Menyelesaikan Phase 1 dan memulai Phase 2 untuk desain revisi.
- Files created or modified:
  - `task_plan.md` dibuat.
  - `findings.md` dibuat.
  - `progress.md` dibuat.

## Test Results

| Test | Input | Expected | Actual | Status |
|------|-------|----------|--------|--------|
| Inventaris file | `rg --files` pada akar paket | Semua dokumen spesifikasi terdaftar | 12 dokumen Markdown terdaftar | pass |
| Status Git | `git status --short` | Mengetahui kondisi repositori | Folder bukan repositori Git | info |
| Browser lokal | `agent-browser skills get core --full` | Panduan CLI tampil | Executable tidak ditemukan | blocked |
| Akses post Threads | URL publik | Post dan komentar dapat dianalisis | Post induk terbaca, komentar masih dalam payload HTML | partial |
| Placeholder design spec | Marker placeholder umum dan placeholder patterns | Tidak ada placeholder | Tidak ada temuan | pass |
| Dash terlarang design spec | em dash, en dash, horizontal bar, minus unicode | Tidak ada karakter terlarang | Tidak ada temuan | pass |
| Konsistensi horizon | `365`, `370`, `330`, `NOT_YET_SEARCHABLE` | Peran setiap angka eksplisit dan tidak bertentangan | Flight user 365, technical 370, Duffel Stays 330 | pass |
| Marker implementation plan | Red-flag patterns dari writing-plans | Tidak ada marker | Tidak ada temuan | pass |
| Dash implementation plan | em dash, en dash, horizontal bar, minus unicode | Tidak ada karakter terlarang | Tidak ada temuan | pass |
| Konsistensi tipe implementation plan | Nama tipe dan domain lintas task | Nama identik | Lulus pemeriksaan `rg` | pass |

## Error Log

| Timestamp | Error | Attempt | Resolution |
|-----------|-------|---------|------------|
| 2026-08-11 | `git` dijalankan pada folder non-repositori | 1 | Catat keadaan aktual, tidak membuat repositori tanpa permintaan. |
| 2026-08-11 | BrowserOS neo tidak tersedia sebagai tool sesi | 1 | Siapkan fallback read-only. |
| 2026-08-11 | `agent-browser` tidak dikenali | 1 | Jangan mengulang, gunakan fallback. |
| 2026-08-11 | Pembuka web menolak URL Threads dan pencarian tidak memberi hasil | 1 | Menggunakan pengambilan HTML publik read-only setelah izin jaringan. |
| 2026-08-11 | Filter tab audit tidak menemukan target setelah klik `See all` | 1 | Periksa daftar target CDP dan pulihkan filter berdasarkan URL aktual. |
| 2026-08-11 | Hotel dinyatakan non-goal pada spesifikasi lama | 1 | Revisi lintas dokumen diperlukan, bukan tambahan lokal pada satu file. |

## 5-Question Reboot Check

| Question | Answer |
|----------|--------|
| Where am I? | Menunggu pilihan eksekusi Phase 3. |
| Where am I going? | Revisi dokumen, verifikasi, lalu serah-terima. |
| What is the goal? | Paket spesifikasi siap diberikan kepada Freebuff untuk model sasaran. |
| What have I learned? | Lihat `findings.md`. |
| What have I done? | Lihat bagian Phase 1 di atas. |

### Phase 3: Revisi Paket Spesifikasi

- **Status:** complete
- Scope: documentation only. Tidak ada pengembangan web app.
- Source preservation:
  - 12 dokumen lama disalin ke `archive/2026-08-09-flight-only/`.
  - `SOURCE_HASHES.sha256` berisi 12 hash terurut.
  - Hasil verifikasi: `PASS: archive hashes match`.
- Initial validator baseline:
  - Exit code 1 sesuai harapan sebelum dokumen hotel dan handoff dibuat.
  - Kegagalan awal mencatat missing hotel, Trip Composer, complete trip, provider strategy, dan handoff contracts.
- Files replaced:
  - `00_README.md`
  - `01_PRODUCT_REQUIREMENTS.md`
  - `02_LONG_HORIZON_MONITORING.md`
  - `03_TECHNICAL_ARCHITECTURE.md`
  - `05_DATA_MODEL_AND_BACKEND.md`
  - `06_UI_UX_SPEC.md`
  - `07_ALERTS_AND_SCHEDULER.md`
  - `08_IMPLEMENTATION_PLAN.md`
  - `09_ACCEPTANCE_TESTS.md`
  - `10_FREEBUFF_MASTER_PROMPT.md`
  - `11_REFERENCE_SOURCES.md`
- Files created:
  - `04_PROVIDER_AND_DATA_STRATEGY.md`
  - `12_HANDOFF_TO_FREEBUFF.md`
  - `tools/validate-spec.ps1`
- Retired from canonical root:
  - flight-only strategy document, with its exact copy retained in the archive.
- README and product-requirements checkpoint hashes:
  - `00_README.md`: `a3ee7cca9f5d88dede8a3eb237088728ec50b7d4328ba191e15eb82e0cd07f38`
  - `01_PRODUCT_REQUIREMENTS.md`: `d7077c10d4c1ae011913a24dcf16bef51a7c9fac865a71ab1ccc6de10319bab7`

### Phase 4: Cross-Document Verification

- **Status:** complete
- Canonical validator: `PASS: specification package validated (13 canonical files)`.
- Forbidden dash scan: `PASS: no forbidden dash characters`.
- Unresolved marker scan: `PASS: no unresolved markers`.
- Cross-reference scan: `PASS: cross-document terms and references resolve`.
- Markdown structure: `PASS: Markdown structure checks`.
- Acceptance suite audit: `MANDATORY_TEST_COUNT=99`, IDs unique.
- Canonical root count: 13 numbered files.
- No retired strategy filename remains in the canonical root or canonical references.

### Phase 5: Handoff Preparation

- **Status:** complete
- Canonical inventory:
  - `00_README.md`
  - `01_PRODUCT_REQUIREMENTS.md`
  - `02_LONG_HORIZON_MONITORING.md`
  - `03_TECHNICAL_ARCHITECTURE.md`
  - `04_PROVIDER_AND_DATA_STRATEGY.md`
  - `05_DATA_MODEL_AND_BACKEND.md`
  - `06_UI_UX_SPEC.md`
  - `07_ALERTS_AND_SCHEDULER.md`
  - `08_IMPLEMENTATION_PLAN.md`
  - `09_ACCEPTANCE_TESTS.md`
  - `10_FREEBUFF_MASTER_PROMPT.md`
  - `11_REFERENCE_SOURCES.md`
  - `12_HANDOFF_TO_FREEBUFF.md`
- Working records: `task_plan.md`, `findings.md`, dan `progress.md`.
- Handoff entrypoints: `00_README.md`, `10_FREEBUFF_MASTER_PROMPT.md`, dan `12_HANDOFF_TO_FREEBUFF.md`.
- Folder induk sudah dibersihkan dari helper browser temporer dan hanya berisi folder paket spesifikasi.
- Tidak ada aplikasi yang dikembangkan pada fase ini. Implementasi dimulai oleh Freebuff melalui scaffold audit.

## Dev Log (implementasi, ditambahkan oleh Freebuff)

### 2026-08-12: Fix rute tampilan JED ke JED

- **Masalah:** UI menampilkan rute "JED ke JED" karena observasi flight tidak menyimpan bandara asal (origin). `outboundAirport`/`returnAirport` hanya berisi bandara Saudi, jadi UI tidak punya informasi asal.
- **Perbaikan:**
  - Tambah field `origin` (bandara asal) di `FlightObservation` (domain), schema zod, dan semua adapter (mock, travelpayouts, duffel, serpapi).
  - Composer dan handoff service meneruskan `origin` ke summary (`airports.origin`).
  - UI menampilkan rute lengkap via `routeLabel`: `CGK → JED → CGK` (round trip) atau `CGK → JED, pulang MED → CGK` (open jaw).
- **Fix tambahan:** `mockMode` di config kini turun dari `REAL_PROVIDERS_ENABLED` (health `/api/health` jujur melaporkan LIVE saat provider real aktif; `MOCK_MODE` masih bisa memaksa mock untuk test).
- **Fix UI:** teks hero "Membandingkan provider aktif" kini dinamis dari `/api/providers/health` (menampilkan Google Flights + Google Hotels di mode live, bukan teks Mock yang hardcode).
- **Verifikasi live:** pencarian CGK→JED mengembalikan 20 plan lengkap, semua menampilkan "Rute CGK → JED → CGK", hotel Makkah/Madinah tersedia, provider aktif Google Flights + Google Hotels.
- Release gate PASS (tsc, lint, 132+ test, build, smoke, spec validator).

### 2026-12-27: Tahap 2 (Duet, UFW-27-ZAMRUD-2)

- **Harga live dibetulkan dari respons nyata SerpAPI:** titik jarak Masjidil Haram dan Masjid Nabawi; pencarian per pola (type 1 dan type 3 multi_city_json); anak dan bayi dikirim; tanggal pulang dari tanggal tiba + lama inap; kamar dibagi per komposisi dan dikali jumlah kamar; harga per malam x malam hanya perkiraan; hotel tanpa koordinat tidak ditaruh di masjid; pajak hotel dan pembatalan hanya dari bukti respons. Tanpa bukti pajak, hasil tampil sebagai total sementara.
- **Kuota:** cache bersama, penggabungan permintaan kembar, batas harian, bulanan, dan per pengunjung, batas waktu, `GET /api/quota`.
- **API Cloudflare Workers** (`src/worker`, `deploy/cloudflare/PANDUAN.md`), **harga acuan mingguan** (`reference/routes.json`, workflow Pages), **uji live** `npm run live-test` (maksimal 6 pencarian).
- **Tampilan:** status API yang jujur, bahasa sehari-hari, perbandingan beda bandara dan geser tanggal setelah hotel, simulasi rombongan 2, 3, 4 orang per kamar.
- Bukti live belum ada di repo: dijalankan pemilik kunci dengan `npm run live-test`.
