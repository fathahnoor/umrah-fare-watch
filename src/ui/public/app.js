/* Umrah Fare Watch - client logic (vanilla JS, no build step). */
"use strict";

const DISCLAIMER =
  "Harga yang ditampilkan hanya mencakup tiket pesawat serta hotel Makkah dan Madinah, belum termasuk berbagai kebutuhan lain dalam perjalanan umrah, antara lain: visa, transportasi darat antarkota (bus atau kereta), transportasi dalam kota, makanan (misalnya 3x makan sehari), jasa muthawif atau pembimbing ibadah, tiket ziarah, bagasi atau biaya tambahan yang tidak disebut sumber harga, asuransi, dan pengeluaran pribadi. Harga dan ketersediaan dapat berubah. Hasil membandingkan sumber harga yang aktif saat harga dicek, bukan seluruh penawaran di internet. Periksa kembali total, syarat refund, detail reservasi hotel, persyaratan visa, dan aturan penjual sebelum memesan.";

const HOTEL_REMINDER =
  "Setelah memesan, konfirmasikan nomor reservasi langsung ke hotel. Untuk kebutuhan visa, pastikan persyaratan dan proses approval melalui sumber resmi atau penyedia visa Anda.";

const LAST_RESULTS_KEY = "ufw_last_results_v1";

/* ---------- API base (server sama-origin atau GitHub Pages) ---------- */

const UFW_RUNTIME = (typeof window !== "undefined" && window.UFW_CONFIG) || { apiBase: "", deployTarget: "server" };

/** Normalisasi apiBase: kosong = origin yang sama; selain itu wajib HTTPS
 * (kecuali localhost untuk pengembangan) dan tanpa kredensial, query, atau hash. */
function normalizeApiBase(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return "";
  try {
    const url = new URL(raw.trim());
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return url.origin + url.pathname.replace(/\/+$/, "");
  } catch (_e) {
    return null;
  }
}

const API_BASE = normalizeApiBase(UFW_RUNTIME.apiBase);
const API_CONFIGURED = API_BASE !== null && !(API_BASE === "" && UFW_RUNTIME.deployTarget === "pages");

function apiUrl(path) {
  if (!API_CONFIGURED) {
    // Jangan pernah jatuh ke origin github.io: tidak ada API di sana.
    throw new Error("API_NOT_CONFIGURED");
  }
  return `${API_BASE}${path}`;
}

function renderApiStatus() {
  const el = document.getElementById("api-status");
  if (!el) return;
  if (API_CONFIGURED) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.innerHTML =
    "<h3>Pencarian harga live belum aktif di situs ini</h3><p>Pengelola belum menghubungkan layanan pencarian harga. Selama itu, tombol cari dimatikan dan tidak ada data contoh yang dipakai sebagai pengganti. Harga acuan bertanggal (bila ada), hasil yang pernah tersimpan di perangkat ini, dan tabel perbandingan tetap bisa dibuka.</p>";
  disableSearch("Pencarian belum aktif: layanan harga live belum dihubungkan pengelola.");
  const line = document.querySelector(".provider-line");
  if (line) line.textContent = "Harga live belum tersedia di situs ini. Lihat harga acuan di bawah bila ada.";
}

/** Turn off every control that needs the search API, with one short reason. */
function disableSearch(reason) {
  ["#submitBtn", "#calendarBtn", "#calendarBtn2", "#btn-group-sim"].forEach((sel) => {
    const btn = document.querySelector(sel);
    if (btn) {
      btn.disabled = true;
      btn.title = reason;
    }
  });
  const note = document.getElementById("search-disabled-note");
  if (note) {
    note.hidden = false;
    note.textContent = reason;
  }
  const cal = document.getElementById("calendar-status");
  if (cal) cal.textContent = reason;
  const cov = document.getElementById("coverage-status");
  if (cov) cov.textContent = "Kalender cakupan perlu layanan pencarian yang belum aktif.";
}

/* ---------- capabilities, quota and reference prices ---------- */

let API_CAPABILITIES = null;

/** The Cloudflare Worker only offers search; hide what it cannot do. */
async function loadCapabilities() {
  if (!API_CONFIGURED) return;
  try {
    const res = await fetch(apiUrl("/api/health"));
    const data = await res.json();
    if (data && data.capabilities) {
      API_CAPABILITIES = data.capabilities;
      if (data.capabilities.watchlist === false) {
        const sec = document.getElementById("pantauan");
        if (sec) {
          sec.querySelectorAll("#auth-box, #auth-info, #watchlist-list, #alerts-list").forEach((n) => (n.hidden = true));
          const st = document.getElementById("watchlist-status");
          if (st) st.textContent = "Akun dan pantauan harga hanya ada di server lengkap. Di situs ini Anda tetap bisa mencari dan membandingkan harga.";
        }
      }
      if (data.capabilities.coverageCalendar === false) {
        const cov = document.getElementById("coverage-status");
        if (cov) cov.textContent = "Kalender cakupan 365 hari hanya ada di server lengkap.";
        const grid = document.getElementById("coverage-calendar");
        if (grid) grid.innerHTML = "";
      }
    }
    if (data && data.mode === "NOT_CONFIGURED") {
      disableSearch("Layanan harga sudah terhubung, tetapi kunci sumber harga belum diisi pengelola.");
    }
  } catch (_e) {
    const line = document.querySelector(".provider-line");
    if (line) line.textContent = "Layanan pencarian harga tidak menjawab saat ini.";
  }
}

function featureAvailable(name) {
  return !API_CAPABILITIES || API_CAPABILITIES[name] !== false;
}

async function loadQuota() {
  const el = document.getElementById("quota-line");
  if (!el || !API_CONFIGURED) return;
  try {
    const res = await fetch(apiUrl("/api/quota"));
    if (!res.ok) return;
    const q = await res.json();
    if (!q.live) return;
    const parts = [];
    if (q.today && q.today.left != null) parts.push(`Sisa jatah harga live hari ini: ${q.today.left} pencarian sumber dari ${q.today.limit}.`);
    if (q.visitorDailyLimit) parts.push(`Setiap pengunjung bisa mencari ${q.visitorDailyLimit} kali per hari (kalender dihitung 5).`);
    if (q.cacheMinutes) parts.push(`Pencarian yang sama dalam ${Math.round(q.cacheMinutes / 60)} jam diambil dari simpanan, umur harganya selalu ditulis.`);
    el.textContent = parts.join(" ");
    el.hidden = parts.length === 0;
  } catch (_e) {
    /* opsional */
  }
}

function priceAge(iso) {
  if (!iso) return "";
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return formatDateTime(iso);
  const min = Math.round(ms / 60000);
  if (min < 1) return "baru saja";
  if (min < 60) return `${min} menit lalu`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} jam lalu`;
  return formatDateTime(iso);
}

const PATTERN_LABELS = {
  ROUNDTRIP_JED: "Pulang-pergi lewat Jeddah",
  ROUNDTRIP_MED: "Pulang-pergi lewat Madinah",
  OPENJAW_JED_MED: "Masuk Jeddah, pulang dari Madinah",
  OPENJAW_MED_JED: "Masuk Madinah, pulang dari Jeddah",
};

const CITY_LABELS = { MAKKAH: "Makkah", MADINAH: "Madinah" };

async function loadReferencePrices() {
  const sec = document.getElementById("acuan");
  if (!sec) return;
  try {
    const res = await fetch("./reference-prices.json", { cache: "no-cache" });
    if (!res.ok) return;
    const ref = await res.json();
    if (!ref || ref.schema !== "ufw-reference-v1" || !Array.isArray(ref.items)) return;
    const rows = ref.items
      .map((i) => {
        const total = i.totalIdrMinor != null ? formatIdr(i.totalIdrMinor) : "Tidak ada harga";
        const kind = i.status === "LENGKAP" ? "total lengkap" : i.status === "SEMENTARA" ? "total sementara" : "";
        return `<div class="ref-card">
          <h3>${esc(i.label || i.id)}</h3>
          <p class="ref-total">${esc(total)} <span class="unit">${esc(kind)}</span></p>
          <p>${esc(i.travellers.adults)} dewasa${i.travellers.children ? ", " + esc(i.travellers.children) + " anak" : ""}, ${esc(i.travellers.rooms)} kamar, berangkat ${esc(formatDate(i.departureDate))}, ${esc(i.nights.makkah)} malam Makkah dan ${esc(i.nights.madinah)} malam Madinah, ${esc(PATTERN_LABELS[i.pattern] || i.pattern)}.</p>
          ${i.perPersonIdrMinor != null ? `<p>Sekitar ${formatIdr(i.perPersonIdrMinor)} per orang.</p>` : ""}
          <p class="hint">Harga acuan, dicek pada ${esc(i.checkedAt ? formatDateTime(i.checkedAt) : formatDateTime(ref.generatedAt))}.</p>
          ${(i.notes || []).length ? `<ul class="price-notes">${i.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
        </div>`;
      })
      .join("");
    sec.querySelector(".ref-list").innerHTML = rows;
    sec.querySelector(".ref-meta").textContent = `Harga acuan, dicek pada ${formatDateTime(ref.generatedAt)}. Ini bukan harga real-time: harga bisa sudah berubah. Sumber: ${ref.source || "Google Flights dan Google Hotels"}.`;
    sec.hidden = false;
  } catch (_e) {
    /* tidak ada harga acuan */
  }
}

const PROGRESS_STEPS = [
  "Mencari kandidat tiket",
  "Memverifikasi jadwal terpilih",
  "Mencari hotel Makkah",
  "Mencari hotel Madinah",
  "Menghitung total lengkap",
];

const STATE_LABELS = {
  HAS_RESULT: "Tersedia",
  NO_RESULT: "Tanpa hasil",
  NOT_SCANNED: "Belum dipindai",
  NOT_YET_PUBLISHED: "Belum diterbitkan",
  NOT_YET_SEARCHABLE: "Belum bisa dicari",
  PROVIDER_UNAVAILABLE: "Sumber harga tidak menjawab",
};

const PLAN_STATUS_LABELS = {
  LIVE_COMPLETE: "Lengkap, harga dicek",
  INDICATIVE_COMPLETE: "Lengkap, perkiraan",
  PARTIAL: "Belum lengkap",
  STALE: "Harga lama",
  EXPIRED: "Kedaluwarsa",
};

const COMPLETENESS_LABELS = {
  COMPLETE: "Total lengkap",
  PARTIAL_FEES_UNKNOWN: "Pajak belum pasti",
  PARTIAL_FX_MISSING: "Kurs rupiah belum ada",
  COMPONENT_MISSING: "Ada bagian tanpa harga",
};

const VERIFICATION_LABELS = {
  LIVE_VERIFIED: "harga dicek langsung ke sumber",
  INDICATIVE: "harga perkiraan",
  STALE: "harga lama",
  EXPIRED: "harga sudah kedaluwarsa",
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch]);
}

/* Hanya terima tautan http/https dari data provider. Mencegah skema seperti
   javascript: atau data: bocor dari data provider/penyimpanan lokal ke halaman. */
function safeBookingUrl(raw) {
  if (!raw || typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch (_e) {
    return null;
  }
}

function formatIdr(minor) {
  if (minor == null) return "-";
  return new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(minor);
}

/* Format ringkas untuk kartu kalender yang sempit: "Rp 25,1 jt" alih-alih
   "Rp 25.100.000". Nilai penuh tetap ada di aria-label tombol tanggal. */
function formatIdrShort(minor) {
  if (minor == null) return "-";
  const n = Number(minor);
  if (!Number.isFinite(n)) return "-";
  if (n >= 1e9) return `Rp ${(n / 1e9).toLocaleString("id-ID", { maximumFractionDigits: 2 })} M`;
  if (n >= 1e6) return `Rp ${(n / 1e6).toLocaleString("id-ID", { maximumFractionDigits: 1 })} jt`;
  if (n >= 1e3) return `Rp ${Math.round(n / 1e3).toLocaleString("id-ID")} rb`;
  return `Rp ${n.toLocaleString("id-ID")}`;
}

function formatDate(localDate) {
  if (!localDate) return "-";
  const [y, m, d] = localDate.split("-").map(Number);
  if (!y || !m || !d) return localDate;
  return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}

function formatDateTime(iso) {
  if (!iso) return "-";
  return new Date(iso).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
}

function localToday() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDaysLocal(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/* ---------- form state ---------- */

function setFieldError(name, message) {
  const el = document.querySelector(`[data-for="${name}"]`);
  if (el) el.textContent = message || "";
  const input = document.querySelector(`[name="${name}"]`);
  if (input) {
    if (message) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }
}

function clearErrors() {
  $$(".field-error").forEach((el) => (el.textContent = ""));
  $$("[aria-invalid='true']").forEach((el) => el.removeAttribute("aria-invalid"));
}

function renderChildrenAges() {
  const count = Math.max(0, Math.min(10, Number($("#childrenCount").value) || 0));
  const wrap = $("#children-ages-wrap");
  const container = $("#children-ages");
  if (count <= 0) {
    wrap.hidden = true;
    container.innerHTML = "";
    return;
  }
  wrap.hidden = false;
  const existing = Array.from(container.querySelectorAll("input")).map((i) => i.value);
  let html = "";
  for (let i = 0; i < count; i += 1) {
    const value = existing[i] !== undefined ? esc(existing[i]) : "";
    html += `<label class="sr-only" for="child-age-${i}">Umur anak ${i + 1}</label>
      <input class="age-input" type="number" id="child-age-${i}" name="childAges" min="0" max="17" value="${value}" inputmode="numeric" aria-label="Umur anak ${i + 1} (tahun)">`;
  }
  container.innerHTML = html;
}

function updateNightsSummary() {
  const makkah = Math.max(0, Number($("#makkahNights").value) || 0);
  const madinah = Math.max(0, Number($("#madinahNights").value) || 0);
  $("#totalNights").textContent = String(makkah + madinah);
  const order = $("#cityOrder").value;
  const preview =
    order === "MAKKAH_FIRST" ? "Urutan kota: Makkah lalu Madinah"
    : order === "MADINAH_FIRST" ? "Urutan kota: Madinah lalu Makkah"
    : "Urutan kota otomatis: tiba di Jeddah berarti Makkah dahulu, tiba di Madinah berarti Madinah dahulu";
  $("#cityPreview").textContent = preview;
}

function readForm() {
  const origins = $$("input[name='origins']:checked").map((i) => i.value);
  const patterns = $$("input[name='patterns']:checked").map((i) => i.value);
  const childrenAges = Array.from(document.querySelectorAll("input[name='childAges']")).map((i) => Number(i.value));
  const maxStopsRaw = $("#maxStops").value;
  const maxLayoverRaw = $("#maxLayoverMinutes").value;
  const maxDurationRaw = $("#maxTripDurationMinutes").value;
  return {
    origins,
    departureStart: $("#departureStart").value,
    departureEnd: $("#departureEnd").value,
    adults: Number($("#adults").value),
    childrenAges,
    rooms: Number($("#rooms").value),
    makkahNights: Number($("#makkahNights").value),
    madinahNights: Number($("#madinahNights").value),
    patterns,
    cityOrder: $("#cityOrder").value,
    cabin: $("#cabin").value,
    maxStops: maxStopsRaw === "" ? undefined : Number(maxStopsRaw),
    maxLayoverMinutes: maxLayoverRaw === "" ? undefined : Number(maxLayoverRaw),
    maxTripDurationMinutes: maxDurationRaw === "" ? undefined : Number(maxDurationRaw),
    makkahRadiusKm: Number($("#makkahRadiusKm").value),
    madinahRadiusKm: Number($("#madinahRadiusKm").value),
    freeCancellationOnly: $("#freeCancellationOnly").checked,
    currency: "IDR",
  };
}

function validateForm(input) {
  clearErrors();
  let firstError = null;
  const report = (name, message) => {
    setFieldError(name, message);
    if (!firstError) firstError = document.querySelector(`[name="${name}"]`);
  };
  if (input.origins.length === 0) report("origins", "Pilih minimal satu bandara asal");
  if (!input.departureStart) report("departureStart", "Tanggal berangkat diperlukan");
  if (!input.departureEnd) report("departureEnd", "Tanggal akhir diperlukan");
  if (input.departureStart && input.departureEnd && input.departureStart > input.departureEnd) {
    report("departureEnd", "Tanggal akhir tidak boleh sebelum tanggal awal");
  }
  if (input.patterns.length === 0) report("patterns", "Pilih minimal satu pola perjalanan");
  if (!(input.adults >= 1)) report("adults", "Minimal satu dewasa");
  if (input.adults < input.rooms) report("adults", "Minimal satu dewasa per kamar");
  if (!(input.makkahNights >= 1)) report("makkahNights", "Minimal satu malam");
  if (!(input.madinahNights >= 1)) report("madinahNights", "Minimal satu malam");
  if (input.childrenAges.some((a) => !Number.isFinite(a) || a < 0 || a > 17)) {
    report("childrenAges", "Semua umur anak harus valid (0 sampai 17)");
  }
  return firstError;
}

/* ---------- progress + search ---------- */

async function runSearch() {
  const input = readForm();
  const firstError = validateForm(input);
  if (firstError) {
    firstError.focus();
    return;
  }

  const panel = $("#progress-panel");
  const steps = $("#progress-steps");
  panel.hidden = false;
  steps.innerHTML = PROGRESS_STEPS.map((s) => `<li>${esc(s)}</li>`).join("");
  const items = $$("#progress-steps li");

  let activeIndex = 0;
  const advance = () => {
    items.forEach((li, i) => {
      li.className = i < activeIndex ? "done" : i === activeIndex ? "active" : "";
    });
    activeIndex = Math.min(activeIndex + 1, items.length - 1);
  };
  advance();

  const submitBtn = $("#submitBtn");
  submitBtn.disabled = true;

  let response;
  try {
    const fetchPromise = fetch(apiUrl("/api/search/trip"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const timer = new Promise((resolve) => {
      const interval = setInterval(() => {
        advance();
        if (activeIndex >= items.length - 1) {
          clearInterval(interval);
          resolve();
        }
      }, 320);
    });
    const [res] = await Promise.all([fetchPromise, timer]);
    response = res;
  } catch (_error) {
    response = null;
  } finally {
    submitBtn.disabled = !API_CONFIGURED;
  }

  items.forEach((li, i) => (li.className = i === items.length - 1 ? "done" : "done"));

  if (!response || !response.ok) {
    let body = {
      code: "PROVIDER_UNAVAILABLE",
      message: API_CONFIGURED ? "Layanan pencarian harga tidak menjawab saat ini." : "Pencarian belum aktif: layanan harga live belum dihubungkan pengelola.",
    };
    try {
      if (response) body = await response.json();
    } catch (_e) {
      /* non-JSON error body */
    }
    panel.hidden = true;
    renderApiFailure(body);
    return;
  }

  const data = await response.json();
  panel.hidden = true;
  renderResults(data);
}

function renderApiFailure(body) {
  if (body.errors && Array.isArray(body.errors) && body.errors.length > 0) {
    renderServerErrors(body.errors);
    return;
  }
  const code = body.code || "PROVIDER_UNAVAILABLE";
  let title = "Pencarian live belum dapat diproses:";
  const messages = [];
  if (code === "QUOTA_EXCEEDED") {
    title = "Jatah pencarian sumber harga habis:";
    messages.push(body.message || "Pencarian live tersedia kembali setelah jatah sumber harga diperbarui.");
    messages.push("Data contoh tidak dipakai sebagai pengganti harga nyata.");
  } else if (code === "VISITOR_LIMIT") {
    title = "Jatah pencarian Anda hari ini sudah terpakai:";
    messages.push(body.message || "Coba lagi besok.");
  } else if (code === "ACCESS_NOT_CONFIGURED") {
    title = "Pencarian belum aktif:";
    messages.push(body.message || "Kunci sumber harga belum diisi pengelola.");
  } else if (code === "RATE_LIMITED") {
    title = "Batas permintaan sementara tercapai:";
    messages.push(body.message || "Sumber harga sedang membatasi permintaan. Coba lagi setelah jeda.");
  } else {
    messages.push(body.message || "Layanan pencarian harga tidak menjawab saat ini.");
  }
  if (body.nextEligibleAt || body.resetAt) {
    messages.push(`Bisa dicoba lagi sekitar ${formatDateTime(body.nextEligibleAt || body.resetAt)}.`);
  }
  renderServerErrors(messages.map((message) => ({ field: "server", code, message })), title);
}

function renderServerErrors(errors, title = "Periksa kembali input Anda:") {
  clearErrors();
  const banner = document.createElement("div");
  banner.className = "error-banner";
  banner.setAttribute("role", "alert");
  const heading = document.createElement("strong");
  heading.textContent = title;
  banner.appendChild(heading);
  const list = document.createElement("ul");
  errors.forEach((e) => {
    const li = document.createElement("li");
    li.textContent = e.message;
    list.appendChild(li);
  });
  banner.appendChild(list);
  $("#results").hidden = true;
  const searchSection = $(".search-section .container");
  const existing = searchSection.querySelector(".error-banner");
  if (existing) existing.remove();
  searchSection.insertBefore(banner, $("#search-form"));
  const field = document.querySelector(`[name="${errors[0] && errors[0].field ? errors[0].field.split(".")[0] : "server"}"]`);
  if (field) field.focus();
}

/* ---------- rendering ---------- */

const PROVIDER_NAMES = {
  "mock-flight": "Mock Flight",
  "mock-hotel": "Mock Hotel",
  "serpapi-flights": "Google Flights",
  "serpapi-hotels": "Google Hotels",
  travelpayouts: "Travelpayouts",
  "duffel-flights": "Duffel Flights",
  "duffel-stays": "Duffel Stays",
};

async function updateProviderHero() {
  const line = document.querySelector(".provider-line");
  if (!line) return;
  try {
    const res = await fetch(apiUrl("/api/providers/health"));
    if (!res.ok) {
      line.textContent = "Layanan pencarian harga tidak menjawab saat ini.";
      return;
    }
    const data = await res.json();
    const active = (data.providers || []).filter((p) => p.enabled);
    if (!active.length) {
      line.textContent = data.live === false ? "Kunci sumber harga belum diisi pengelola, jadi pencarian belum aktif." : "Belum ada sumber harga yang aktif.";
      return;
    }
    const names = active.map((p) => PROVIDER_NAMES[p.id] || p.id);
    const anyReal = active.some((p) => p.mode && p.mode !== "MOCK");
    const quotaExceeded = active.some((p) => p.lastFailureCategory === "QUOTA_EXCEEDED");
    const rateLimited = active.some((p) => p.lastFailureCategory === "RATE_LIMITED");
    const modeLabel = quotaExceeded
      ? "harga live, tetapi jatah pencarian sedang habis"
      : rateLimited
        ? "harga live, tetapi sumber sedang membatasi permintaan"
        : anyReal
          ? "harga live dari sumbernya"
          : "data contoh untuk mencoba aplikasi";
    line.innerHTML = `Sumber harga saat ini: <strong>${names.map(esc).join("</strong> dan <strong>")}</strong> (${esc(modeLabel)}). Lihat <a href="#tentang">cakupan</a>.`;
  } catch (_err) {
    line.textContent = "Layanan pencarian harga tidak menjawab saat ini.";
  }
}

function badge(state, label) {
  return `<span class="status-badge" data-state="${esc(state)}">${esc(label)}</span>`;
}

function renderResults(data, opts = {}) {
  const resultsEl = $("#results");
  resultsEl.hidden = false;
  lastResults = data;
  const restoreNote = document.getElementById("restore-note");
  if (restoreNote) restoreNote.remove();
  // Simpan hasil terakhir agar tidak hilang saat halaman dibuka ulang.
  try {
    localStorage.setItem(LAST_RESULTS_KEY, JSON.stringify({ savedAt: new Date().toISOString(), data }));
  } catch (_e) {
    // Storage penuh atau tidak tersedia: lewati penyimpanan.
  }

  const header = $("#results-header");
  const active = (data.activeProviders || []).filter((p) => p.enabled);
  const providers = active.map((p) => PROVIDER_NAMES[p.id] || p.id).join(", ");
  const anyReal = active.some((p) => p.mode && p.mode !== "MOCK");
  const sourceLabel = anyReal
    ? "harga live dari sumbernya"
    : "data contoh untuk mencoba aplikasi, bukan harga nyata";
  const makkahBadge = badge(data.coverage.makkahHotel, STATE_LABELS[data.coverage.makkahHotel] || data.coverage.makkahHotel);
  const madinahBadge = badge(data.coverage.madinahHotel, STATE_LABELS[data.coverage.madinahHotel] || data.coverage.madinahHotel);
  header.innerHTML = `
    <h2>Hasil pencarian</h2>
    <p><strong>Sumber:</strong> ${esc(providers)} (${esc(sourceLabel)}). Pencarian: ${esc(formatDateTime(data.observedAt))}.</p>
    <p><strong>Ketersediaan:</strong> Tiket ${badge(data.coverage.flight, STATE_LABELS[data.coverage.flight] || data.coverage.flight)} &nbsp; Hotel Makkah ${makkahBadge} &nbsp; Hotel Madinah ${madinahBadge}</p>
    ${data.coverage.hotelFrontierDate ? `<p>Hotel bisa dicari untuk menginap sampai ${esc(formatDate(data.coverage.hotelFrontierDate))}.</p>` : ""}
    ${patternInsight(data)}
    <div class="plan-actions">
      <button type="button" class="btn btn-ghost" id="btn-other-date">Cari tanggal lain</button>
      <button type="button" class="btn btn-ghost" id="btn-calendar">Cek tanggal termurah</button>
    </div>
    <div class="plan-controls">
      <label for="sortPlans">Urutkan</label>
      <select id="sortPlans" class="control-select">
        <option value="total-asc">Total termurah</option>
        <option value="total-desc">Total termahal</option>
        <option value="duration-asc">Durasi terpendek</option>
        <option value="stops-asc">Transit tersedikit</option>
      </select>
      <label class="check-inline"><input type="checkbox" id="filterDirect"> Langsung saja (tanpa transit)</label>
    </div>
  `;

  renderSummaryCards(data);
  applyPlanControls();
  const partialSection = $("#partial-section");
  if (data.partialResults.length > 0) {
    partialSection.hidden = false;
    renderPlanList("#partial-list", data.partialResults, true);
  } else {
    partialSection.hidden = true;
  }

  const warningsEl = $("#warnings");
  const quotaFailures = (data.unavailableProviders || []).filter((item) => item.category === "QUOTA_EXCEEDED");
  const warningMessages = [...(data.warnings || [])];
  if (quotaFailures.length > 0) {
    warningMessages.unshift("Jatah pencarian harga live sedang habis. Data contoh tidak dipakai sebagai pengganti harga nyata.");
  }
  const uniqueWarnings = [...new Set(warningMessages)];
  warningsEl.classList.toggle("quota-warning", quotaFailures.length > 0);
  if (uniqueWarnings.length > 0) {
    warningsEl.hidden = false;
    warningsEl.innerHTML = `<h3>${quotaFailures.length > 0 ? "Jatah pencarian habis" : "Catatan"}</h3><ul>${uniqueWarnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>`;
  } else {
    warningsEl.hidden = true;
  }

  $("#results-disclaimer").innerHTML = esc(DISCLAIMER);
  if (!opts.noScroll) {
    $("#results").scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function fillForm(input) {
  $$("input[name='origins']").forEach((cb) => {
    cb.checked = (input.origins || []).includes(cb.value);
  });
  $$("input[name='patterns']").forEach((cb) => {
    cb.checked = (input.patterns || []).includes(cb.value);
  });
  $("#departureStart").value = input.departureStart || "";
  $("#departureEnd").value = input.departureEnd || "";
  $("#adults").value = input.adults ?? 1;
  $("#rooms").value = input.rooms ?? 1;
  $("#makkahNights").value = input.makkahNights ?? 5;
  $("#madinahNights").value = input.madinahNights ?? 4;
  $("#cityOrder").value = input.cityOrder || "AUTO";
  $("#cabin").value = input.cabin || "economy";
  $("#maxStops").value = input.maxStops == null ? "" : String(input.maxStops);
  $("#maxLayoverMinutes").value = input.maxLayoverMinutes == null ? "" : String(input.maxLayoverMinutes);
  $("#maxTripDurationMinutes").value = input.maxTripDurationMinutes == null ? "" : String(input.maxTripDurationMinutes);
  $("#makkahRadiusKm").value = input.makkahRadiusKm ?? 5;
  $("#madinahRadiusKm").value = input.madinahRadiusKm ?? 5;
  $("#freeCancellationOnly").checked = !!input.freeCancellationOnly;
  const ages = input.childrenAges || [];
  $("#childrenCount").value = ages.length;
  renderChildrenAges();
  Array.from(document.querySelectorAll("input[name='childAges']")).forEach((inp, i) => {
    inp.value = ages[i] ?? "";
  });
  updateNightsSummary();
}

function restoreLastResults() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(LAST_RESULTS_KEY) || "null");
  } catch (_e) {
    saved = null;
  }
  if (!saved || !saved.data || !saved.data.results) return;
  const input = saved.data.constraints;
  if (input) fillForm(input);
  renderResults(saved.data, { noScroll: true });
  const note = document.createElement("p");
  note.id = "restore-note";
  note.className = "hint";
  note.textContent = "Menampilkan hasil dari pencarian terakhir Anda (disimpan otomatis di browser). Tekan \"Cari kombinasi\" untuk memperbarui harga.";
  $("#results").before(note);
}

function renderSummaryCards(data) {
  const plans = data.results;
  const trip = plans[0];
  const provisional = (data.partialResults || []).filter((p) => p.provisionalTotalIdrMinor != null)[0];
  const minFlight = minSubtotal(plans, "flight");
  const minMakkah = minSubtotal(plans, "makkah");
  const minMadinah = minSubtotal(plans, "madinah");
  const wrap = $("#summary-cards");
  const count = plans.length;
  const avg = count > 0 ? plans.reduce((sum, p) => sum + (p.tripTotalIdrMinor || 0), 0) / count : null;
  const saving =
    trip && avg != null && count > 1 && trip.tripTotalIdrMinor != null
      ? Math.max(0, Math.round(avg - trip.tripTotalIdrMinor))
      : null;
  wrap.innerHTML = `
    <div class="summary-card featured">
      <h3>Total perjalanan termurah</h3>
      <div class="amount">${formatIdr(trip ? trip.tripTotalIdrMinor : null)}</div>
      ${trip
        ? `<div class="note">setara per orang ${formatIdr(trip.perPersonEquivalentIdrMinor)}</div>`
        + `<div class="note">Termurah dari ${count} paket lengkap yang ditemukan${saving != null ? `, sekitar ${formatIdr(saving)} lebih murah dari rata-rata paket lain` : ""}</div>`
        : provisional
          ? `<div class="note">Belum ada total lengkap. Total sementara termurah ${formatIdr(provisional.provisionalTotalIdrMinor)}, lihat catatan di kartunya.</div>`
          : `<div class="note">Belum ada kombinasi lengkap</div>`}
    </div>
    <div class="summary-card">
      <h3>Tiket termurah</h3>
      <div class="amount">${formatIdr(minFlight)}</div>
      <div class="note">Tiket untuk semua penumpang</div>
    </div>
    <div class="summary-card">
      <h3>Hotel Makkah termurah</h3>
      <div class="amount">${formatIdr(minMakkah)}</div>
      <div class="note">Semua kamar, semua malam</div>
    </div>
    <div class="summary-card">
      <h3>Hotel Madinah termurah</h3>
      <div class="amount">${formatIdr(minMadinah)}</div>
      <div class="note">Semua kamar, semua malam</div>
    </div>
  `;
}

/** Does flying in or out of another airport really save money once hotels
 * are counted? Compares the cheapest plan of each route type. */
function patternInsight(data) {
  const all = (data.results || []).concat(data.partialResults || []);
  const best = {};
  for (const p of all) {
    const total = p.tripTotalIdrMinor != null ? p.tripTotalIdrMinor : p.provisionalTotalIdrMinor;
    if (total == null) continue;
    if (!best[p.pattern] || total < best[p.pattern].total) best[p.pattern] = { total, complete: p.tripTotalIdrMinor != null };
  }
  const keys = Object.keys(best);
  if (keys.length < 2) return "";
  keys.sort((a, b) => best[a].total - best[b].total);
  const cheapest = keys[0];
  const lines = keys.map((k) => {
    const diff = best[k].total - best[cheapest].total;
    return `<li>${esc(PATTERN_LABELS[k] || k)}: ${formatIdr(best[k].total)}${best[k].complete ? "" : " (sementara)"}${diff > 0 ? `, lebih mahal ${formatIdr(diff)}` : ", paling hemat"}</li>`;
  });
  const needsTrain = keys.some((k) => k === "ROUNDTRIP_JED" || k === "OPENJAW_MED_JED");
  return `<div class="insight"><p><strong>Beda bandara, setelah hotel dihitung:</strong></p><ul>${lines.join("")}</ul>${needsTrain ? `<p class="hint">Biaya kereta atau bus antarkota belum dihitung. Pulang dari Jeddah setelah di Madinah berarti perlu perjalanan Madinah ke Jeddah.</p>` : ""}</div>`;
}

function minSubtotal(plans, key) {
  const values = plans.map((p) => p.subtotals[key]).filter((v) => v != null);
  if (values.length === 0) return null;
  return Math.min(...values);
}

function renderPlanList(selector, plans, partial) {
  const wrap = $(selector);
  if (plans.length === 0) {
    wrap.innerHTML = `<p class="results-sub">Tidak ada kombinasi untuk bagian ini.</p>`;
    return;
  }
  wrap.innerHTML = plans.map((plan) => planCard(plan, partial)).join("");
}

function planCard(plan, partial) {
  const total = plan.tripTotalIdrMinor;
  const statusLabel = PLAN_STATUS_LABELS[plan.tripPlanStatus] || plan.tripPlanStatus;
  const completenessLabel = COMPLETENESS_LABELS[plan.priceCompleteness] || plan.priceCompleteness;
  const dates = plan.dates;
  const f = plan.flight;
  const mk = plan.makkahHotel;
  const md = plan.madinahHotel;

  const breakdown = `
    <div class="breakdown">
      <div class="breakdown-row"><span class="label">Tiket untuk semua penumpang</span><span class="value">${formatIdr(plan.subtotals.flight)}</span></div>
      <div class="breakdown-row"><span class="label">Hotel Makkah (${esc(plan.dates.makkahCheckIn ? formatDate(plan.dates.makkahCheckIn) : "-")} sampai ${esc(plan.dates.makkahCheckOut ? formatDate(plan.dates.makkahCheckOut) : "-")})</span><span class="value">${formatIdr(plan.subtotals.makkah)}</span></div>
      <div class="breakdown-row"><span class="label">Hotel Madinah (${esc(plan.dates.madinahCheckIn ? formatDate(plan.dates.madinahCheckIn) : "-")} sampai ${esc(plan.dates.madinahCheckOut ? formatDate(plan.dates.madinahCheckOut) : "-")})</span><span class="value">${formatIdr(plan.subtotals.madinah)}</span></div>
      <div class="breakdown-row total-row"><span class="label">${total == null && plan.provisionalTotalIdrMinor != null ? "Total sementara" : "Total perjalanan"}</span><span class="value">${formatIdr(total != null ? total : plan.provisionalTotalIdrMinor)}</span></div>
    </div>
    ${(plan.priceNotes || []).length ? `<ul class="price-notes">${plan.priceNotes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}`;

  const flightDetail = `
    <div class="detail-block">
      <h4>Tiket: ${esc(f.airline)}</h4>
      <ul>
        <li>Rute ${esc(routeLabel(f.airports))} (${esc(PATTERN_LABELS[plan.pattern] || plan.pattern)}), ${f.stops === 0 ? "langsung tanpa transit" : esc(f.stops) + " kali transit"}, perjalanan berangkat ${esc(formatMinutes(f.durationMinutes))}</li>
        <li>${esc(VERIFICATION_LABELS[f.verificationStatus] || f.verificationStatus)}, dicek ${esc(priceAge(f.observedAt))}</li>
        <li>Harga ini sebaiknya dicek ulang setelah ${esc(formatDateTime(f.expiresAt))}</li>
      </ul>
    </div>`;

  const hotelBlock = (h, label) => {
    if (!h) return "";
    const mosque = h.city === "MADINAH" ? "Masjid Nabawi" : "Masjidil Haram";
    const distance = typeof h.straightLineDistanceKm === "number"
      ? `Sekitar ${esc((Math.round(h.straightLineDistanceKm * 10) / 10).toFixed(1))} km ke ${mosque} (garis lurus, jarak jalan kaki bisa lebih jauh)`
      : `Jarak ke ${mosque} tidak diketahui`;
    const cancel = h.freeCancellation === true
      ? (h.cancellationText || (h.cancellationDeadline ? "Bisa batal gratis sebelum " + formatDate(h.cancellationDeadline) : "Bisa batal gratis"))
      : h.freeCancellation === false
        ? (h.cancellationText || "Tidak bisa batal gratis")
        : "Aturan pembatalan belum diketahui, cek di situs pemesanan";
    const pay = h.dueNowAmountMinor == null && h.dueAtPropertyAmountMinor == null
      ? "Cara bayar belum diketahui, cek di situs pemesanan"
      : `Bayar sekarang ${formatIdr(h.dueNowAmountMinor)}, bayar di hotel ${formatIdr(h.dueAtPropertyAmountMinor)}`;
    return `
      <div class="detail-block">
        <h4>${esc(label)}: ${esc(h.propertyName)}</h4>
        <ul>
          <li>${esc(h.roomName)}. ${esc(h.rateName)}</li>
          <li>${distance}</li>
          <li>Pembatalan: ${esc(cancel)}</li>
          <li>${esc(pay)}</li>
          <li>${h.priceIncludesTaxes === false ? "Sumber tidak menyebut apakah harga sudah termasuk pajak" : "Harga sudah termasuk pajak menurut sumber"}</li>
          <li>Harga dicek ${esc(formatDateTime(h.observedAt))}</li>
        </ul>
      </div>`;
  };

  const actions = [];
  const bookingUrl = safeBookingUrl(f.bookingUrl);
  if (bookingUrl) {
    const isMock = (f.providerId || "").startsWith("mock");
    const confirmMsg = isMock
      ? "Tautan ini hanya contoh dari data percobaan, bukan pemesanan sungguhan. Lanjut?"
      : "Buka halaman sumber untuk mengecek harga dan ketersediaan terbaru? (Aplikasi ini tidak memproses pembayaran.)";
    const btnLabel = isMock ? "Buka halaman sumber (contoh)" : "Buka halaman sumber";
    actions.push(`<a class="btn btn-ghost" href="${esc(bookingUrl)}" target="_blank" rel="noopener noreferrer" data-booking-confirm="${esc(confirmMsg)}">${btnLabel}</a>`);
  }
  if (!partial && total != null && featureAvailable("watchlist")) {
    actions.push(`<button type="button" class="btn btn-ghost" data-watch-plan="${esc(plan.id)}">Pantau paket ini</button>`);
  }
  actions.push(`<button type="button" class="btn btn-ghost" data-compare-plan="${esc(plan.id)}">Simpan ke perbandingan</button>`);
  actions.push(`<button type="button" class="btn btn-ghost" data-toggle-detail="${esc(plan.id)}">Lihat rincian biaya</button>`);

  return `
    <article class="plan-card${partial ? " partial" : ""}" data-plan-id="${esc(plan.id)}">
      <div class="plan-total-row">
        <div>
          <span class="plan-total">${formatIdr(total != null ? total : plan.provisionalTotalIdrMinor)}</span>
          ${total != null ? `<span class="unit">setara per orang ${formatIdr(plan.perPersonEquivalentIdrMinor)}</span>` : plan.provisionalTotalIdrMinor != null ? `<span class="unit">total sementara, lihat catatan di bawah</span>` : ""}
        </div>
        <div class="badge-row">${badge(plan.tripPlanStatus, statusLabel)}${badge(plan.priceCompleteness, completenessLabel)}</div>
      </div>
      <p class="plan-meta">${esc(formatDate(plan.firstCity === "MAKKAH" ? dates.makkahCheckIn : dates.madinahCheckIn))} sampai ${esc(formatDate(plan.firstCity === "MAKKAH" ? dates.madinahCheckOut : dates.makkahCheckOut))} &middot; ${esc(plan.adults)} dewasa${plan.childrenAges.length ? ", " + esc(plan.childrenAges.length) + " anak" : ""} &middot; ${esc(plan.rooms)} kamar &middot; ${esc(CITY_LABELS[plan.firstCity] || plan.firstCity)} dulu, lalu ${esc(CITY_LABELS[plan.secondCity] || plan.secondCity)}${plan.pricesCheckedAt ? ` &middot; harga dicek ${esc(priceAge(plan.pricesCheckedAt))}` : ""}</p>
      ${breakdown}
      <div class="plan-detail-grid" id="detail-${esc(plan.id)}" hidden>
        ${flightDetail}
        ${hotelBlock(mk, "Hotel Makkah")}
        ${hotelBlock(md, "Hotel Madinah")}
      </div>
      <p class="include-list"><strong>Termasuk:</strong> ${esc(plan.included.length ? plan.included.join(", ") : "tiket dan hotel sesuai rincian di atas")}<br><strong>Belum termasuk:</strong> ${esc(plan.notIncluded.join(", "))}</p>
      <div class="plan-actions">${actions.join("")}</div>
    </article>`;
}

function formatMinutes(minutes) {
  if (!Number.isFinite(minutes)) return "-";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} j ${m} m` : `${m} m`;
}

/** Full route label, e.g. CGK → JED → CGK (round trip) or
 *  CGK → JED, pulang MED → CGK (open jaw). The origin is the departure city. */
function routeLabel(airports) {
  const origin = airports.origin || "?";
  const outbound = airports.outbound || "?";
  const ret = airports.returnAirport || "?";
  return outbound === ret
    ? `${origin} → ${outbound} → ${origin}`
    : `${origin} → ${outbound}, pulang ${ret} → ${origin}`;
}

/* ---------- sort + filter on results ---------- */

let lastResults = null;

function currentPlans() {
  if (!lastResults) return [];
  let plans = lastResults.results.slice();
  if ($("#filterDirect") && $("#filterDirect").checked) {
    plans = plans.filter((p) => p.flight.stops === 0);
  }
  const sort = $("#sortPlans") ? $("#sortPlans").value : "total-asc";
  const byTotal = (a, b) => (a.tripTotalIdrMinor || 0) - (b.tripTotalIdrMinor || 0);
  if (sort === "total-asc") plans.sort(byTotal);
  else if (sort === "total-desc") plans.sort((a, b) => (b.tripTotalIdrMinor || 0) - (a.tripTotalIdrMinor || 0));
  else if (sort === "duration-asc") plans.sort((a, b) => (a.flight.durationMinutes - b.flight.durationMinutes) || byTotal(a, b));
  else if (sort === "stops-asc") plans.sort((a, b) => (a.flight.stops - b.flight.stops) || byTotal(a, b));
  return plans;
}

function applyPlanControls() {
  const plans = currentPlans();
  renderPlanList("#plan-list", plans, false);
  const filtered = lastResults && $("#filterDirect") && $("#filterDirect").checked;
  const note = $("#plan-controls-note");
  if (note) note.remove();
  if (lastResults && (filtered || ($("#sortPlans") && $("#sortPlans").value !== "total-asc"))) {
    const p = document.createElement("p");
    p.id = "plan-controls-note";
    p.className = "hint";
    p.textContent = `Menampilkan ${plans.length} dari ${lastResults.results.length} kombinasi lengkap sesuai urutan/filter Anda.`;
    $("#plan-list").before(p);
  }
}

/* ---------- cheapest-date calendar ---------- */

const DAY_NAMES = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];

function parseLocal(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

async function runCalendar() {
  const input = readForm();
  const firstError = validateForm(input);
  if (firstError) {
    firstError.focus();
    return;
  }
  const status = $("#calendar-status");
  const btn = $("#calendarBtn2");
  btn.disabled = true;
  status.textContent = "Memindai setiap tanggal keberangkatan, mohon tunggu...";
  $("#calendar-summary").hidden = true;
  $("#calendar-grid").hidden = true;
  $("#calendar-note").hidden = true;
  try {
    const res = await fetch(apiUrl("/api/search/calendar"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, days: undefined }),
    });
    if (!res.ok) {
      let message = "Pemindaian kalender gagal diproses server";
      try {
        const body = await res.json();
        if (body.errors && body.errors[0] && body.errors[0].message) message = body.errors[0].message;
        else if (body.message) message = body.message;
      } catch (_e) { /* non-JSON */ }
      status.textContent = message;
      return;
    }
    const data = await res.json();
    status.textContent = "";
    renderCalendar(data);
  } catch (err) {
    status.textContent = err && err.message === "API_NOT_CONFIGURED"
      ? "Pencarian belum aktif: layanan harga live belum dihubungkan pengelola."
      : "Layanan pencarian harga tidak menjawab saat ini.";
  } finally {
    btn.disabled = !API_CONFIGURED;
  }
}

function dayValue(d) {
  if (d.hasComplete && d.cheapestTotalIdrMinor != null) return { total: d.cheapestTotalIdrMinor, complete: true };
  if (d.cheapestProvisionalIdrMinor != null) return { total: d.cheapestProvisionalIdrMinor, complete: false };
  return null;
}

/** Does moving the departure date really save money, hotels included? */
function dateShiftInsight(data) {
  const first = data.days[0];
  const valued = data.days.map((d) => ({ d, v: dayValue(d) })).filter((x) => x.v);
  if (!first || valued.length < 2) return "";
  const firstV = dayValue(first);
  const best = valued.reduce((m, x) => (x.v.total < m.v.total ? x : m));
  if (!firstV) return `<p>Tanggal ${esc(formatDate(first.departureDate))} belum punya harga untuk semua bagian, jadi penghematan geser tanggal belum bisa dihitung.</p>`;
  const diff = firstV.total - best.v.total;
  const mixed = !firstV.complete || !best.v.complete ? " Salah satu angka masih total sementara, lihat catatan pajak hotel." : "";
  if (best.d.departureDate === first.departureDate || diff <= 0) {
    return `<p><strong>Geser tanggal:</strong> tanggal pilihan Anda (${esc(formatDate(first.departureDate))}) sudah yang termurah di rentang ini setelah tiket dan hotel dijumlahkan.${mixed}</p>`;
  }
  return `<p><strong>Geser tanggal:</strong> berangkat ${esc(formatDate(best.d.departureDate))} lebih hemat ${formatIdr(diff)} dibanding ${esc(formatDate(first.departureDate))}, sudah termasuk hotel.${mixed}</p>`;
}

function renderCalendar(data) {
  const summary = $("#calendar-summary");
  const grid = $("#calendar-grid");
  const note = $("#calendar-note");
  const completeDays = data.days.filter((d) => d.hasComplete && d.cheapestTotalIdrMinor != null);
  const average =
    completeDays.length > 0
      ? completeDays.reduce((s, d) => s + d.cheapestTotalIdrMinor, 0) / completeDays.length
      : null;
  const cheapestTotal = data.cheapestTotalIdrMinor;
  const saving =
    cheapestTotal != null && average != null && completeDays.length > 1
      ? Math.max(0, Math.round(average - cheapestTotal))
      : null;

  if (data.cheapestDate) {
    const dt = parseLocal(data.cheapestDate);
    const dayName = DAY_NAMES[dt.getUTCDay()];
    const cheapestDay = data.days.find((d) => d.departureDate === data.cheapestDate);
    summary.innerHTML =
      `<p><strong>Tanggal termurah:</strong> ${esc(dayName)}, ${esc(formatDate(data.cheapestDate))}, ` +
      `total ${formatIdr(cheapestTotal)}` +
      `${cheapestDay && cheapestDay.perPersonEquivalentIdrMinor != null ? ` (setara per orang ${formatIdr(cheapestDay.perPersonEquivalentIdrMinor)})` : ""}.` +
      `${saving != null ? ` Sekitar ${formatIdr(saving)} lebih murah dari rata-rata ${completeDays.length} tanggal dengan total lengkap.` : ""}`;
    summary.hidden = false;
  } else {
    summary.innerHTML = `<p>Belum ada tanggal dengan total lengkap di rentang ini. Angka bertanda "sementara" berarti semua bagian sudah ada harganya tetapi pajak hotel belum dipastikan sumber.</p>`;
    summary.hidden = false;
  }
  summary.innerHTML += dateShiftInsight(data);

  grid.innerHTML = renderCalendarGrid(data.days);
  grid.hidden = false;
  note.hidden = false;
}

function renderCalendarGrid(days) {
  let html = "";
  let lastMonth = null;
  const cheapestDate = lastResultsCalendarCheapest(days);
  for (const day of days) {
    const dt = parseLocal(day.departureDate);
    const month = `${dt.getUTCFullYear()}-${dt.getUTCMonth()}`;
    if (month !== lastMonth) {
      lastMonth = month;
      html += `<div class="cal-month">${esc(formatDate(day.departureDate).split(" ").slice(0, 2).join(" "))}</div>`;
    }
    const dayName = DAY_NAMES[dt.getUTCDay()];
    const isCheapest = day.departureDate === cheapestDate;
    const v = dayValue(day);
    const hasTotal = v != null;
    const totalFull = hasTotal ? `${formatIdr(v.total)}${v.complete ? "" : " (sementara)"}` : "Belum lengkap";
    const total = hasTotal ? `${formatIdrShort(v.total)}${v.complete ? "" : "*"}` : "Belum lengkap";
    const note = isCheapest ? "Termurah" : dayName;
    html += `
      <button type="button" class="cal-day${isCheapest ? " cheapest" : ""}${day.hasComplete ? "" : " empty"}" data-date="${esc(day.departureDate)}" aria-label="${esc(formatDate(day.departureDate))}, ${esc(totalFull)}">
        <span class="cal-day-date">${esc(formatDayShort(day.departureDate))}</span>
        <span class="cal-day-total">${esc(total)}</span>
        <span class="cal-day-note">${esc(note)}</span>
      </button>`;
  }
  return html;
}

function lastResultsCalendarCheapest(days) {
  let min = null;
  for (const d of days) {
    if (d.hasComplete && d.cheapestTotalIdrMinor != null && (min == null || d.cheapestTotalIdrMinor < min.total)) {
      min = { date: d.departureDate, total: d.cheapestTotalIdrMinor };
    }
  }
  return min ? min.date : null;
}

function formatDayShort(localDate) {
  const [y, m, d] = localDate.split("-").map(Number);
  return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}

/* ---------- 365-day coverage calendar ---------- */

const COVERAGE_SHORT_LABELS = {
  HAS_RESULT: "Tersedia",
  NO_RESULT: "Tanpa hasil",
  NOT_SCANNED: "Belum",
  NOT_YET_PUBLISHED: "Belum terbit",
  NOT_YET_SEARCHABLE: "Belum bisa dicari",
  PROVIDER_UNAVAILABLE: "Sibuk",
};

const MONTH_NAMES = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

async function loadCoverageCalendar() {
  const wrap = $("#coverage-calendar");
  const status = $("#coverage-status");
  status.textContent = "Memuat cakupan 365 hari...";
  try {
    const res = await fetch(apiUrl("/api/coverage/calendar?months=12"));
    if (!res.ok) {
      status.textContent = "Cakupan tidak dapat dimuat.";
      return;
    }
    const data = await res.json();
    wrap.innerHTML = renderCoverageCalendar(data.days);
    status.textContent = "";
  } catch (_err) {
    status.textContent = "Gagal memuat cakupan, coba lagi.";
  }
}

// Combined card color for a coverage day: flight + both hotels together. The
// exact per-component state stays visible on the F/MK/MD lines inside the card.
function coverageDayState(day) {
  const flight = day.flight;
  const mk = day.hotelMakkah;
  const md = day.hotelMadinah;
  const states = [flight, mk, md];
  const is = (s) => states.includes(s);
  const all = (s) => states.every((x) => x === s);
  if (is("PROVIDER_UNAVAILABLE")) return "UNAVAILABLE";
  if (flight === "HAS_RESULT" && mk === "HAS_RESULT" && md === "HAS_RESULT") return "READY";
  if (flight === "HAS_RESULT" && (mk === "HAS_RESULT" || md === "HAS_RESULT")) return "PARTIAL";
  if (flight === "HAS_RESULT") return "FLIGHT_ONLY";
  if (all("NOT_YET_SEARCHABLE")) return "FRONTIER";
  if (is("NO_RESULT")) return "NO_RESULT";
  return "NOT_SCANNED";
}

function renderCoverageCalendar(days) {
  let html = "";
  let lastMonthKey = null;
  for (const day of days) {
    const dt = parseLocal(day.date);
    const monthKey = `${dt.getUTCFullYear()}-${dt.getUTCMonth()}`;
    if (monthKey !== lastMonthKey) {
      lastMonthKey = monthKey;
      html += `<div class="cov-month">${esc(MONTH_NAMES[dt.getUTCMonth()])} ${dt.getUTCFullYear()}</div>`;
    }
    const clickable = day.flight === "HAS_RESULT";
    const dayState = coverageDayState(day);
    const fLabel = COVERAGE_SHORT_LABELS[day.flight] || day.flight;
    const mkLabel = COVERAGE_SHORT_LABELS[day.hotelMakkah] || day.hotelMakkah;
    const mdLabel = COVERAGE_SHORT_LABELS[day.hotelMadinah] || day.hotelMadinah;
    const ariaParts = [
      `flight ${fLabel.toLowerCase()}`,
      `hotel Makkah ${mkLabel.toLowerCase()}`,
      `hotel Madinah ${mdLabel.toLowerCase()}`,
    ];
    html += `
      <button type="button" class="cov-day${clickable ? " clickable" : ""}" data-day-state="${esc(dayState)}" data-cov-date="${esc(day.date)}" aria-label="${esc(formatDate(day.date))}, ${clickable ? "flight tersedia, " : ""}${ariaParts.map(esc).join(", ")}">
        <span class="cov-date">${dt.getUTCDate()}</span>
        <span class="cov-status cov-f" data-state="${esc(day.flight)}">F ${esc(fLabel)}</span>
        <span class="cov-status cov-h cov-hm" data-state="${esc(day.hotelMakkah)}">MK ${esc(mkLabel)}</span>
        <span class="cov-status cov-h cov-hd" data-state="${esc(day.hotelMadinah)}">MD ${esc(mdLabel)}</span>
      </button>`;
  }
  return html;
}

/* ---------- watchlist + alerts ---------- */

const SESSION_TOKEN_KEY = "ufw_session_token";

function sessionToken() {
  return localStorage.getItem(SESSION_TOKEN_KEY) || null;
}

function sessionHeaders(extra = {}) {
  const headers = { "Content-Type": "application/json", ...extra };
  const token = sessionToken();
  if (token) headers["X-Session-Token"] = token;
  return headers;
}

async function refreshAuth() {
  const token = sessionToken();
  const authBox = $("#auth-box");
  const authInfo = $("#auth-info");
  if (!token) {
    authBox.hidden = false;
    authInfo.hidden = true;
    return false;
  }
  try {
    const res = await fetch(apiUrl("/api/auth/me"), { headers: sessionHeaders() });
    if (res.status === 401) {
      localStorage.removeItem(SESSION_TOKEN_KEY);
      authBox.hidden = false;
      authInfo.hidden = true;
      return false;
    }
    const body = await res.json();
    authBox.hidden = true;
    authInfo.hidden = false;
    $("#auth-email").textContent = body.user.email;
    return true;
  } catch (_err) {
    authBox.hidden = false;
    authInfo.hidden = true;
    return false;
  }
}

async function refreshWatchlist() {
  const listWrap = $("#watchlist-list");
  const alertsWrap = $("#alerts-list");
  const status = $("#watchlist-status");
  const loggedIn = await refreshAuth();
  if (!loggedIn) {
    listWrap.innerHTML = `<p class="results-sub">Daftar atau masuk dulu untuk menyimpan dan melihat pantauan.</p>`;
    alertsWrap.innerHTML = `<p class="results-sub">Belum ada alert harga.</p>`;
    status.textContent = "";
    return;
  }
  try {
    const [wlRes, alertsRes] = await Promise.all([
      fetch(apiUrl("/api/watchlist"), { headers: sessionHeaders() }),
      fetch(apiUrl("/api/alerts"), { headers: sessionHeaders() }),
    ]);
    if (!wlRes.ok || !alertsRes.ok) {
      status.textContent = "Pantauan tidak dapat dimuat.";
      return;
    }
    const wl = await wlRes.json();
    const alerts = await alertsRes.json();
    renderWatchlists(wl.watchlists || []);
    renderAlerts(alerts.alerts || []);
    status.textContent = "";
  } catch (_err) {
    status.textContent = "Gagal memuat pantauan, coba lagi.";
  }
}

function renderWatchlists(watchlists) {
  const wrap = $("#watchlist-list");
  if (watchlists.length === 0) {
    wrap.innerHTML = `<p class="results-sub">Belum ada pantauan. Tekan "Pantau paket ini" pada kartu hasil untuk mulai.</p>`;
    return;
  }
  wrap.innerHTML = watchlists.map(watchlistCard).join("");
}

function watchlistCard(w) {
  const label = w.label || "Pantauan tanpa label";
  const meta = watchlistMeta(w);
  const typeBadge = w.type === "FLIGHT" ? "Tiket" : w.type === "HOTEL" ? "Hotel" : "Perjalanan lengkap";
  const dropNote =
    w.lastAlertedTotalIdrMinor != null && w.baselineTotalIdrMinor != null && w.lastAlertedTotalIdrMinor < w.baselineTotalIdrMinor
      ? `<p class="warn-line">Harga sudah turun dari saat dipantau: ${formatIdr(w.baselineTotalIdrMinor)} ke ${formatIdr(w.lastAlertedTotalIdrMinor)}.</p>`
      : "";
  return `
    <article class="watchlist-card" data-wl-id="${esc(w.id)}">
      <div class="plan-total-row">
        <div>
          <h4 class="watchlist-title">${esc(label)}</h4>
          <p class="plan-meta">${esc(meta)}</p>
        </div>
        <div class="badge-row">${badge("INDICATIVE_COMPLETE", typeBadge)}${w.thresholdIdrMinor != null ? badge("LIVE_COMPLETE", "Alert aktif") : ""}</div>
      </div>
      <div class="breakdown">
        <div class="breakdown-row"><span class="label">Total saat dipantau</span><span class="value">${formatIdr(w.baselineTotalIdrMinor)}</span></div>
        <div class="breakdown-row"><span class="label">Total terakhir dicek</span><span class="value">${formatIdr(w.lastCheckedTotalIdrMinor)}</span></div>
        ${w.thresholdIdrMinor != null ? `<div class="breakdown-row"><span class="label">Alert jika total &le; budget</span><span class="value">${formatIdr(w.thresholdIdrMinor)}</span></div>` : ""}
        <div class="breakdown-row"><span class="label">Terakhir dicek</span><span class="value">${esc(formatDateTime(w.lastCheckedAt))}</span></div>
      </div>
      ${dropNote}
      <div class="plan-actions">
        <button type="button" class="btn btn-primary" data-wl-check="${esc(w.id)}">Periksa sekarang</button>
        <button type="button" class="btn btn-ghost" data-wl-budget="${esc(w.id)}" data-wl-budget-val="${esc(w.thresholdIdrMinor ?? "")}">${w.thresholdIdrMinor != null ? "Ubah budget" : "Set budget"}</button>
        <button type="button" class="btn btn-ghost" data-wl-delete="${esc(w.id)}">Hapus</button>
      </div>
    </article>`;
}

function watchlistMeta(w) {
  const input = w.input || {};
  if (w.type === "FLIGHT") {
    const patterns = (input.patterns || []).map((p) => p.replace(/_/g, " ").toLowerCase()).join(", ");
    return `Tiket ${esc(input.origin)} &middot; ${esc(formatDate(input.departureStart))} sampai ${esc(formatDate(input.departureEnd))} &middot; ${esc(input.adults)} dewasa${input.childrenAges && input.childrenAges.length ? `, ${esc(input.childrenAges.length)} anak` : ""} &middot; ${esc(patterns)}`;
  }
  if (w.type === "HOTEL") {
    const city = input.city === "MAKKAH" ? "Makkah" : "Madinah";
    return `Hotel ${esc(city)} &middot; ${esc(formatDate(input.checkIn))} sampai ${esc(formatDate(input.checkOut))} &middot; ${esc(input.adults)} dewasa &middot; ${esc(input.rooms)} kamar &middot; radius ${esc(input.radiusKm)} km`;
  }
  return `${esc(formatDate(input.departureStart))} sampai ${esc(formatDate(input.departureEnd))} &middot; ${esc(input.adults)} dewasa${input.childrenAges && input.childrenAges.length ? `, ${esc(input.childrenAges.length)} anak` : ""} &middot; ${esc(input.rooms)} kamar`;
}

function watchPlan(planId) {
  if (!lastResults || !lastResults.constraints) return;
  if (!sessionToken()) {
    const status = $("#watchlist-status");
    status.textContent = "Masuk atau daftar dulu untuk menyimpan pantauan (gratis, hanya email dan kata sandi).";
    document.getElementById("pantauan")?.scrollIntoView({ behavior: "smooth", block: "start" });
    const emailField = $("#authEmail");
    if (emailField) setTimeout(() => emailField.focus(), 350);
    return;
  }
  const plan = lastResults.results.find((p) => p.id === planId);
  const label = plan
    ? `Umroh ${formatDate(plan.dates.makkahCheckIn)} - ${formatDate(plan.dates.madinahCheckOut)}`
    : "Pantauan baru";
  document.querySelector(".watch-budget-form")?.remove();
  const btn = Array.from(document.querySelectorAll("[data-watch-plan]")).find(
    (b) => b.getAttribute("data-watch-plan") === planId,
  );
  const card = btn ? btn.closest(".plan-card") : null;
  const form = document.createElement("div");
  form.className = "watch-budget-form form-group";
  form.innerHTML = `
    <p class="hint" style="margin-top:0"><strong>Simpan pantauan ini?</strong> Isi budget total (opsional) agar alert muncul saat total mencapai budget Anda. Kosongkan jika hanya ingin alert saat harga turun.</p>
    <div class="form-row">
      <div class="field">
        <label for="watch-budget-input">Budget total (Rp)</label>
        <input type="text" id="watch-budget-input" inputmode="numeric" autocomplete="off" placeholder="misal 25.000.000">
      </div>
      <div class="field">
        <label>&nbsp;</label>
        <button type="button" class="btn btn-primary" id="watch-budget-save">Simpan pantauan</button>
      </div>
      <div class="field">
        <label>&nbsp;</label>
        <button type="button" class="btn btn-ghost" id="watch-budget-cancel">Batal</button>
      </div>
    </div>`;
  if (card && card.parentNode) {
    card.after(form);
  }
  form.scrollIntoView({ behavior: "smooth", block: "center" });
  const budgetInput = form.querySelector("#watch-budget-input");
  budgetInput.addEventListener("input", () => budgetInputFormatter(budgetInput));
  form.querySelector("#watch-budget-save").addEventListener("click", () =>
    saveWatchlist(label, budgetInput.value),
  );
  form.querySelector("#watch-budget-cancel").addEventListener("click", () => form.remove());
  budgetInput.focus();
}

function parseBudget(raw) {
  const n = Number(String(raw ?? "").replace(/[.\s]/g, ""));
  return Number.isInteger(n) && n > 0 ? n : null;
}

// Format angka dengan separator titik (format Rupiah) saat diketik, misal
// 25000000 menjadi 25.000.000, agar mudah memastikan jumlah nolnya benar.
function formatBudgetInput(raw) {
  const digits = String(raw ?? "").replace(/\D/g, "").slice(0, 12);
  return digits ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".") : "";
}

function budgetInputFormatter(input) {
  const digitsBeforeCaret = input.value.slice(0, input.selectionStart ?? 0).replace(/\D/g, "").length;
  const formatted = formatBudgetInput(input.value);
  if (formatted === input.value) return;
  input.value = formatted;
  let caret = formatted.length;
  let seen = 0;
  for (let i = 0; i < formatted.length; i += 1) {
    if (/\d/.test(formatted[i])) seen += 1;
    if (seen >= digitsBeforeCaret) {
      caret = i + 1;
      break;
    }
  }
  input.setSelectionRange(caret, caret);
}

async function saveWatchlist(label, rawBudget) {
  const status = $("#watchlist-status");
  const thresholdIdrMinor = parseBudget(rawBudget);
  const payload = { input: lastResults.constraints, label };
  if (thresholdIdrMinor != null) {
    payload.thresholdIdrMinor = thresholdIdrMinor;
  }
  try {
    const res = await fetch(apiUrl("/api/watchlist"), {
      method: "POST",
      headers: sessionHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      let message = "Gagal menyimpan pantauan";
      try {
        const body = await res.json();
        if (body.errors && body.errors[0] && body.errors[0].message) message = body.errors[0].message;
      } catch (_e) { /* non-JSON */ }
      status.textContent = message;
      return;
    }
    document.querySelector(".watch-budget-form")?.remove();
    await refreshWatchlist();
    status.textContent =
      thresholdIdrMinor != null
        ? `Pantauan tersimpan. Alert aktif: Anda akan diberi tahu saat total ${formatIdr(thresholdIdrMinor)} atau saat harga turun.`
        : "Pantauan tersimpan. Alert akan muncul saat harga turun dari total saat ini.";
    document.getElementById("pantauan")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (_err) {
    status.textContent = "Gagal menyimpan pantauan, coba lagi.";
  }
}

async function editWatchlistBudget(id) {
  document.querySelector(".wl-budget-form")?.remove();
  const card = document.querySelector(`[data-wl-id="${CSS.escape(id)}"]`);
  if (!card) return;
  const form = document.createElement("div");
  form.className = "wl-budget-form form-group";
  form.innerHTML = `
    <p class="hint" style="margin-top:0">Alert aktif saat total &le; budget, atau saat harga turun dari total terakhir. Kosongkan untuk menonaktifkan alert budget (alert harga turun tetap aktif).</p>
    <div class="form-row">
      <div class="field">
        <label for="wl-budget-input">Budget total (Rp)</label>
        <input type="text" id="wl-budget-input" inputmode="numeric" autocomplete="off" placeholder="misal 25.000.000">
      </div>
      <div class="field">
        <label>&nbsp;</label>
        <button type="button" class="btn btn-primary" id="wl-budget-save">Simpan budget</button>
      </div>
      <div class="field">
        <label>&nbsp;</label>
        <button type="button" class="btn btn-ghost" id="wl-budget-cancel">Batal</button>
      </div>
    </div>`;
  card.appendChild(form);
  const budgetInput = form.querySelector("#wl-budget-input");
  const currentVal = card.querySelector("[data-wl-budget]")?.getAttribute("data-wl-budget-val") || "";
  if (currentVal) {
    budgetInput.value = formatBudgetInput(currentVal);
  }
  budgetInput.addEventListener("input", () => budgetInputFormatter(budgetInput));
  budgetInput.focus();
  form.querySelector("#wl-budget-save").addEventListener("click", async () => {
    const thresholdIdrMinor = parseBudget(form.querySelector("#wl-budget-input").value);
    const status = $("#watchlist-status");
    try {
      const res = await fetch(apiUrl(`/api/watchlist/${encodeURIComponent(id)}/budget`), {
        method: "POST",
        headers: sessionHeaders(),
        body: JSON.stringify({ thresholdIdrMinor }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        status.textContent = body.errors && body.errors[0] ? body.errors[0].message : "Gagal menyimpan budget.";
        return;
      }
      form.remove();
      await refreshWatchlist();
      status.textContent =
        thresholdIdrMinor != null
          ? `Alert budget aktif di ${formatIdr(thresholdIdrMinor)}. Memeriksa ulang harga...`
          : "Alert budget dinonaktifkan. Alert saat harga turun tetap aktif.";
      await checkWatchlist(id);
    } catch (_err) {
      status.textContent = "Gagal menyimpan budget, coba lagi.";
    }
  });
  form.querySelector("#wl-budget-cancel").addEventListener("click", () => form.remove());
}

async function checkWatchlist(id) {
  const status = $("#watchlist-status");
  const btn = document.querySelector(`[data-wl-check="${CSS.escape(id)}"]`);
  if (btn) btn.disabled = true;
  status.textContent = "Memeriksa ulang harga, mohon tunggu...";
  try {
    const res = await fetch(apiUrl(`/api/watchlist/${encodeURIComponent(id)}/check`), {
      method: "POST",
      headers: sessionHeaders(),
    });
    const body = await res.json();
    if (!res.ok) {
      status.textContent = body.errors && body.errors[0] ? body.errors[0].message : "Gagal memeriksa harga.";
      return;
    }
    await refreshWatchlist();
    const newAlerts = body.createdEvents.length;
    status.textContent =
      newAlerts > 0
        ? `Ada penurunan harga: total sekarang ${formatIdr(body.currentTotalIdrMinor)}. Alert baru: ${newAlerts}.`
        : `Harga dicek ulang: ${formatIdr(body.currentTotalIdrMinor)} (belum ada penurunan baru).`;
  } catch (_err) {
    status.textContent = "Gagal memeriksa harga, coba lagi.";
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function deleteWatchlist(id) {
  const status = $("#watchlist-status");
  try {
    const res = await fetch(apiUrl(`/api/watchlist/${encodeURIComponent(id)}`), {
      method: "DELETE",
      headers: sessionHeaders(),
    });
    if (res.ok) {
      await refreshWatchlist();
      status.textContent = "Pantauan dihapus.";
    } else {
      status.textContent = "Gagal menghapus pantauan.";
    }
  } catch (_err) {
    status.textContent = "Gagal menghapus pantauan, coba lagi.";
  }
}

function renderAlerts(alerts) {
  const wrap = $("#alerts-list");
  if (alerts.length === 0) {
    wrap.innerHTML = `<p class="results-sub">Belum ada alert harga.</p>`;
    return;
  }
  wrap.innerHTML = alerts.map((a) => {
    const plan = a.payload && a.payload.plan;
    const dates = plan
      ? `${formatDate(plan.dates.makkahCheckIn)} sampai ${formatDate(plan.dates.madinahCheckOut)}`
      : "";
    return `
      <article class="alert-card">
        <p class="alert-line"><strong>Harga turun:</strong> ${formatIdr(a.previousTotalIdrMinor)} ke ${formatIdr(a.currentTotalIdrMinor)} (turun ${esc(Number(a.dropPercent || 0).toFixed(1))}%).</p>
        ${dates ? `<p class="plan-meta">${esc(dates)} &middot; ${esc(formatDateTime(a.createdAt))}</p>` : `<p class="plan-meta">${esc(formatDateTime(a.createdAt))}</p>`}
      </article>`;
  }).join("");
}

/* ---------- wiring ---------- */

function init() {
  const today = localToday();
  $("#departureStart").value = today;
  $("#departureEnd").value = addDaysLocal(today, 14);

  $("#childrenCount").addEventListener("input", renderChildrenAges);
  ["makkahNights", "madinahNights", "cityOrder"].forEach((id) => {
    document.getElementById(id).addEventListener("input", updateNightsSummary);
    document.getElementById(id).addEventListener("change", updateNightsSummary);
  });
  updateNightsSummary();

  $("#authRegister").addEventListener("click", () => {
    authRequest("/api/auth/register", { email: $("#authEmail").value, password: $("#authPassword").value });
  });
  $("#authLogin").addEventListener("click", () => {
    authRequest("/api/auth/login", { email: $("#authEmail").value, password: $("#authPassword").value });
  });
  $("#authLogout").addEventListener("click", async () => {
    try {
      await fetch(apiUrl("/api/auth/logout"), { method: "POST", headers: sessionHeaders() });
    } catch (_err) {
      /* API tidak terjangkau: tetap hapus sesi lokal */
    }
    localStorage.removeItem(SESSION_TOKEN_KEY);
    await refreshWatchlist();
  });

  $("#search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    runSearch();
  });

  const wireCalendarTriggers = () => {
    const btn = $("#calendarBtn");
    const btn2 = $("#calendarBtn2");
    if (btn && !btn.dataset.wired) {
      btn.dataset.wired = "1";
      btn.addEventListener("click", () => {
        runCalendar();
        document.getElementById("kalender")?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
    if (btn2 && !btn2.dataset.wired) {
      btn2.dataset.wired = "1";
      btn2.addEventListener("click", () => runCalendar());
    }
  };
  wireCalendarTriggers();

  document.addEventListener("click", (event) => {
    if (event.target.closest("#btn-other-date")) {
      const form = $("#search-form");
      form.scrollIntoView({ behavior: "smooth", block: "start" });
      setTimeout(() => $("#departureStart").focus(), 350);
    } else if (event.target.closest("#btn-calendar")) {
      runCalendar();
      document.getElementById("kalender")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    const bookingLink = event.target.closest("[data-booking-confirm]");
    if (bookingLink) {
      if (!window.confirm(bookingLink.getAttribute("data-booking-confirm") || "Buka halaman sumber?")) {
        event.preventDefault();
      }
      return;
    }
    const day = event.target.closest(".cal-day[data-date]");
    if (day) {
      const date = day.getAttribute("data-date");
      $("#departureStart").value = date;
      $("#departureEnd").value = date;
      runSearch();
      return;
    }
    const covDay = event.target.closest(".cov-day.clickable[data-cov-date]");
    if (covDay) {
      const date = covDay.getAttribute("data-cov-date");
      $("#departureStart").value = date;
      $("#departureEnd").value = date;
      runSearch();
      return;
    }
    const compareBtn = event.target.closest("[data-compare-plan]");
    if (compareBtn) {
      addPlanToCompare(compareBtn.getAttribute("data-compare-plan"));
      return;
    }
    const watchBtn = event.target.closest("[data-watch-plan]");
    if (watchBtn) {
      watchPlan(watchBtn.getAttribute("data-watch-plan"));
      return;
    }
    const checkBtn = event.target.closest("[data-wl-check]");
    if (checkBtn) {
      checkWatchlist(checkBtn.getAttribute("data-wl-check"));
      return;
    }
    const budgetBtn = event.target.closest("[data-wl-budget]");
    if (budgetBtn) {
      editWatchlistBudget(budgetBtn.getAttribute("data-wl-budget"));
      return;
    }
    const deleteBtn = event.target.closest("[data-wl-delete]");
    if (deleteBtn) {
      deleteWatchlist(deleteBtn.getAttribute("data-wl-delete"));
    }
  });

  document.addEventListener("change", (event) => {
    if (event.target.id === "sortPlans" || event.target.id === "filterDirect") {
      applyPlanControls();
    }
  });

  $("#how-calc-toggle").addEventListener("click", () => {
    const panel = $("#how-calc");
    const isHidden = panel.hidden;
    panel.hidden = !isHidden;
    $("#how-calc-toggle").setAttribute("aria-expanded", String(isHidden));
  });

  document.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-toggle-detail]");
    if (btn) {
      const id = btn.getAttribute("data-toggle-detail");
      const detail = document.getElementById(`detail-${id}`);
      if (detail) detail.hidden = !detail.hidden;
    }
  });

  $("#footer-disclaimer").textContent = DISCLAIMER;
  $("#about-disclaimer").textContent = DISCLAIMER;
  $("#results-disclaimer").textContent = DISCLAIMER;
  $("#hotel-reminder").textContent = HOTEL_REMINDER;

  renderApiStatus();
  wireCompare();
  wireGroupSimulation();
  restoreLastResults();
  loadReferencePrices();
  if (API_CONFIGURED) {
    loadCapabilities().then(() => {
      if (featureAvailable("watchlist")) refreshWatchlist();
      if (featureAvailable("coverageCalendar")) loadCoverageCalendar();
      updateProviderHero();
      loadQuota();
    });
  } else {
    $("#coverage-status").textContent = "Kalender cakupan perlu layanan pencarian yang belum aktif.";
    $("#watchlist-status").textContent = "Pantauan harga perlu layanan pencarian yang belum aktif.";
  }
  initHistatsCounter();
}

function initHistatsCounter() {
  if (document.querySelector("script[data-histats-counter]")) return;

  window._Hasync = window._Hasync || [];
  window._Hasync.push(["Histats.start", "1,5046661,4,119,112,33,00011001"]);
  window._Hasync.push(["Histats.fasi", "1"]);
  window._Hasync.push(["Histats.track_hits", ""]);

  const script = document.createElement("script");
  script.type = "text/javascript";
  script.async = true;
  script.src = "//s10.histats.com/js15_as.js";
  script.dataset.histatsCounter = "true";
  (document.head || document.body).appendChild(script);
}

/* ---------- auth actions ---------- */

async function authRequest(path, body) {
  const status = $("#auth-status");
  status.textContent = "";
  try {
    const res = await fetch(apiUrl(path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      status.textContent = data.errors && data.errors[0] ? data.errors[0].message : data.message || "Gagal memproses.";
      return false;
    }
    if (data.token) {
      localStorage.setItem(SESSION_TOKEN_KEY, data.token);
    } else if (path.endsWith("/register")) {
      // Register returns no session; sign in immediately with the same input.
      const loginRes = await fetch(apiUrl("/api/auth/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (loginRes.ok) {
        const loginData = await loginRes.json();
        localStorage.setItem(SESSION_TOKEN_KEY, loginData.token);
      }
    }
    await refreshWatchlist();
    status.textContent = path.endsWith("/login") ? "Berhasil masuk." : "Akun dibuat. Anda sudah masuk.";
    return true;
  } catch (_err) {
    status.textContent = API_CONFIGURED ? "Layanan akun tidak menjawab saat ini." : "Akun perlu layanan pencarian yang belum aktif.";
    return false;
  }
}

/* ---------- perbandingan skenario ---------- */

const COMPARE_KEY = "ufw_compare_v1";
const DATA_KIND_LABELS = {
  LIVE: "Data live",
  ESTIMASI: "Estimasi",
  DEMO: "Data contoh",
  TIDAK_TERSEDIA: "Tidak tersedia",
};

function loadCompare() {
  try {
    const raw = localStorage.getItem(COMPARE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (_e) {
    return [];
  }
}

function saveCompare(list) {
  try {
    localStorage.setItem(COMPARE_KEY, JSON.stringify(list));
  } catch (_e) {
    /* storage penuh: abaikan */
  }
}

function addPlanToCompare(planId) {
  const status = $("#compare-status");
  if (!lastResults || !window.UFWCompare) return;
  const all = (lastResults.results || []).concat(lastResults.partialResults || []);
  const plan = all.find((p) => p.id === planId);
  const scenario = window.UFWCompare.scenarioFromPlan(lastResults, plan, new Date().toISOString());
  if (!scenario) {
    if (status) status.textContent = "Skenario tidak dapat disimpan.";
    return;
  }
  saveCompare(window.UFWCompare.addScenario(loadCompare(), scenario));
  renderCompare();
  if (status) status.textContent = "Skenario disimpan ke perbandingan.";
}

function renderCompare() {
  const wrap = $("#compare-table");
  const insightsEl = $("#compare-insights");
  if (!wrap || !window.UFWCompare) return;
  const ranked = window.UFWCompare.rankScenarios(loadCompare());
  if (ranked.length === 0) {
    wrap.innerHTML = `<p class="results-sub">Belum ada skenario. Tekan "Simpan ke perbandingan" pada hasil pencarian.</p>`;
    insightsEl.hidden = true;
    return;
  }
  const rows = ranked
    .map((s) => `
      <tr>
        <td>${s.rank != null ? esc(String(s.rank)) : "-"}</td>
        <td>${esc(DATA_KIND_LABELS[s.dataKind] || s.dataKind)}<br><small>cek ${esc(formatDateTime(s.observedAt))}</small></td>
        <td>${esc(formatDate(s.departureDate))}<br><small>${esc(s.origin || "")} ke ${esc(s.arrivalAirport || "")}, pulang ${esc(s.returnAirport || "")}</small></td>
        <td>${esc(String(s.adults))} dewasa, ${esc(String(s.children))} anak<br><small>${esc(String(s.rooms))} kamar, ${esc(String(s.makkahNights ?? "-"))}+${esc(String(s.madinahNights ?? "-"))} malam</small></td>
        <td>${formatIdr(s.flightIdrMinor)}</td>
        <td>${formatIdr(s.makkahIdrMinor)}<br>${formatIdr(s.madinahIdrMinor)}</td>
        <td><strong>${s.complete ? formatIdr(s.totalIdrMinor) : "Belum lengkap"}</strong></td>
        <td>${s.complete ? formatIdr(s.perPersonIdrMinor) : "-"}${s.deltaPerPersonIdrMinor ? `<br><small>+${formatIdr(s.deltaPerPersonIdrMinor)}</small>` : ""}</td>
        <td>${(s.caveats || []).map((c) => `<small>${esc(c)}</small>`).join("<br>")}</td>
      </tr>`)
    .join("");
  wrap.innerHTML = `
    <div class="table-scroll">
      <table>
        <thead><tr><th>#</th><th>Sumber</th><th>Check-in kota pertama</th><th>Komposisi</th><th>Tiket</th><th>Hotel MK / MD</th><th>Total</th><th>Per orang</th><th>Catatan</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  const insights = window.UFWCompare.dateShiftInsights(loadCompare());
  if (insights.length > 0) {
    insightsEl.hidden = false;
    insightsEl.innerHTML = `<h3>Apakah menggeser tanggal benar-benar hemat?</h3><ul>${insights
      .map((i) => `<li>Untuk ${esc(String(i.pax))} orang dan ${esc(String(i.rooms))} kamar, tanggal ${esc(formatDate(i.cheapestDate))} lebih hemat ${formatIdr(i.totalSavingIdrMinor)} dibanding ${esc(formatDate(i.priciestDate))} (selisih tiket ${formatIdr(i.flightDeltaIdrMinor)}, selisih hotel ${formatIdr(i.hotelDeltaIdrMinor)}).</li>`)
      .join("")}</ul>`;
  } else {
    insightsEl.hidden = true;
  }
}

function downloadText(filename, mime, text) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function wireCompare() {
  if (!window.UFWCompare || !$("#compare-table")) return;
  $("#compareExportCsv").addEventListener("click", () => {
    downloadText("perbandingan-umrah.csv", "text/csv;charset=utf-8", window.UFWCompare.toCsv(loadCompare()));
  });
  $("#compareExportJson").addEventListener("click", () => {
    downloadText("perbandingan-umrah.json", "application/json", window.UFWCompare.toJson(loadCompare()));
  });
  $("#compareClear").addEventListener("click", () => {
    saveCompare([]);
    renderCompare();
    $("#compare-status").textContent = "Perbandingan dikosongkan.";
  });
  renderCompare();
}

document.addEventListener("DOMContentLoaded", init);

/* ---------- simulasi rombongan (2, 3, 4 orang per kamar) ---------- */

const GROUP_ROOM_SIZES = [2, 3, 4];

function wireGroupSimulation() {
  const btn = document.getElementById("btn-group-sim");
  if (!btn) return;
  btn.addEventListener("click", runGroupSimulation);
}

/** Real searches for the same trip with 2, 3 and 4 people per room. No
 * guessing: every row is a price the source gave for that composition. */
async function runGroupSimulation() {
  const status = document.getElementById("group-sim-status");
  const out = document.getElementById("group-sim-result");
  const size = Number.parseInt(document.getElementById("groupSize").value, 10);
  if (!Number.isInteger(size) || size < 2 || size > 20) {
    status.textContent = "Isi jumlah orang antara 2 dan 20.";
    return;
  }
  const base = readForm();
  const btn = document.getElementById("btn-group-sim");
  btn.disabled = true;
  out.innerHTML = "";
  status.textContent = `Mencari harga untuk ${size} orang dengan 2, 3, dan 4 orang per kamar. Ini memakai 3 kali jatah pencarian Anda.`;
  const rows = [];
  for (const perRoom of GROUP_ROOM_SIZES) {
    const rooms = Math.ceil(size / perRoom);
    const input = { ...base, adults: size, childrenAges: [], rooms, departureEnd: base.departureStart };
    let row = { perRoom, rooms, total: null, complete: false, note: "" };
    try {
      const res = await fetch(apiUrl("/api/search/trip"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) {
        row.note = data.message || (data.errors && data.errors[0] && data.errors[0].message) || "Tidak bisa dicari";
      } else {
        const plan = data.results[0] || (data.partialResults || []).find((p) => p.provisionalTotalIdrMinor != null);
        if (plan) {
          row.total = plan.tripTotalIdrMinor != null ? plan.tripTotalIdrMinor : plan.provisionalTotalIdrMinor;
          row.complete = plan.tripTotalIdrMinor != null;
          row.note = row.complete ? "" : (plan.priceNotes || [])[0] || "total sementara";
        } else {
          row.note = (data.warnings || [])[0] || "Tidak ada harga untuk semua bagian";
        }
      }
    } catch (_e) {
      row.note = API_CONFIGURED ? "Layanan pencarian tidak menjawab" : "Pencarian belum aktif";
    }
    rows.push(row);
    if (row.note && /jatah/i.test(row.note)) break;
  }
  btn.disabled = !API_CONFIGURED;
  const priced = rows.filter((r) => r.total != null);
  const best = priced.reduce((m, r) => (m == null || r.total < m.total ? r : m), null);
  out.innerHTML = `<table class="sim-table"><thead><tr><th>Per kamar</th><th>Kamar</th><th>Total</th><th>Per orang</th><th>Catatan</th></tr></thead><tbody>${rows
    .map(
      (r) => `<tr${best && r === best ? ' class="best"' : ""}><td>${r.perRoom} orang</td><td>${r.rooms}</td><td>${r.total != null ? formatIdr(r.total) + (r.complete ? "" : " (sementara)") : "-"}</td><td>${r.total != null ? formatIdr(Math.round(r.total / size)) : "-"}</td><td>${esc(r.note)}</td></tr>`,
    )
    .join("")}</tbody></table>`;
  status.textContent = best
    ? `Paling hemat: ${best.perRoom} orang per kamar, sekitar ${formatIdr(Math.round(best.total / size))} per orang. Harga kamar isi 3 atau 4 dari sumber bisa berarti kamar triple atau quad; pastikan jenis kamarnya di halaman pemesanan.`
    : "Belum ada komposisi yang punya harga lengkap.";
}
