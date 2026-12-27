/* Umrah Fare Watch - perbandingan skenario (jamaah dan travel).
 * Fungsi murni tanpa DOM supaya bisa diuji di Node (lihat tests/ui.compare.test.ts).
 * Tidak menyimpan data pribadi: hanya parameter pencarian dan angka harga. */
"use strict";

(function attach(root) {
  const MAX_SCENARIOS = 12;
  // Batas umum pemesanan kursi individual di banyak maskapai. Di atas ini
  // harga per kursi bukan jaminan untuk rombongan.
  const GROUP_SEAT_THRESHOLD = 9;
  const MAX_GUESTS_PER_ROOM_ASSUMED = 4;

  function dataKindFromProviders(activeProviders) {
    const active = (activeProviders || []).filter((p) => p && p.enabled);
    if (active.some((p) => p.mode === "LIVE")) return "LIVE";
    if (active.some((p) => p.mode === "INDICATIVE")) return "ESTIMASI";
    if (active.length > 0) return "DEMO";
    return "TIDAK_TERSEDIA";
  }

  function nightsBetween(checkIn, checkOut) {
    if (!checkIn || !checkOut) return null;
    const a = Date.parse(`${checkIn}T00:00:00Z`);
    const b = Date.parse(`${checkOut}T00:00:00Z`);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
    return Math.round((b - a) / 86400000);
  }

  function isInteger(value) {
    return typeof value === "number" && Number.isInteger(value);
  }

  /** Bangun satu skenario dari respons /api/search/trip dan rencana terpilih.
   * Mengembalikan null bila rencana tidak valid. */
  function scenarioFromPlan(response, plan, nowIso) {
    if (!response || !plan || !plan.flight) return null;
    const children = Array.isArray(plan.childrenAges) ? plan.childrenAges.length : 0;
    const adults = isInteger(plan.adults) ? plan.adults : 0;
    const pax = adults + children;
    const rooms = isInteger(plan.rooms) ? plan.rooms : 0;
    if (pax <= 0 || rooms <= 0) return null;
    const dates = plan.dates || {};
    const makkahNights = nightsBetween(dates.makkahCheckIn, dates.makkahCheckOut);
    const madinahNights = nightsBetween(dates.madinahCheckIn, dates.madinahCheckOut);
    const complete = plan.priceCompleteness === "COMPLETE" && isInteger(plan.tripTotalIdrMinor);
    const now = nowIso ? Date.parse(nowIso) : Date.now();
    const expiresAt = plan.flight.expiresAt ? Date.parse(plan.flight.expiresAt) : NaN;
    const caveats = [];
    if (pax > GROUP_SEAT_THRESHOLD) {
      caveats.push(
        `Rombongan ${pax} orang: harga per kursi tidak menjamin ketersediaan grup. Minta penawaran grup langsung ke maskapai.`,
      );
    }
    if (Math.ceil(pax / rooms) > MAX_GUESTS_PER_ROOM_ASSUMED) {
      caveats.push(
        `Rata-rata lebih dari ${MAX_GUESTS_PER_ROOM_ASSUMED} orang per kamar. Kapasitas kamar belum terverifikasi.`,
      );
    }
    if (!complete) {
      caveats.push("Total belum lengkap: ada biaya yang belum diketahui, tidak diurutkan sebagai termurah.");
    }
    if (Number.isFinite(expiresAt) && expiresAt < now) {
      caveats.push("Harga sudah melewati masa berlaku cek, perlu dicek ulang sebelum lanjut ke provider.");
    }
    return {
      id: `${plan.id || "plan"}@${response.observedAt || ""}`,
      savedAt: new Date(now).toISOString(),
      observedAt: response.observedAt || null,
      dataKind: dataKindFromProviders(response.activeProviders),
      departureDate: dates.makkahCheckIn && plan.firstCity === "MAKKAH" ? dates.makkahCheckIn : dates.madinahCheckIn || null,
      origin: plan.flight.airports ? plan.flight.airports.origin : null,
      arrivalAirport: plan.flight.airports ? plan.flight.airports.outbound : null,
      returnAirport: plan.flight.airports ? plan.flight.airports.returnAirport : null,
      airline: plan.flight.airline || null,
      stops: isInteger(plan.flight.stops) ? plan.flight.stops : null,
      adults,
      children,
      pax,
      rooms,
      makkahNights,
      madinahNights,
      flightIdrMinor: plan.subtotals ? plan.subtotals.flight : null,
      makkahIdrMinor: plan.subtotals ? plan.subtotals.makkah : null,
      madinahIdrMinor: plan.subtotals ? plan.subtotals.madinah : null,
      totalIdrMinor: complete ? plan.tripTotalIdrMinor : null,
      perPersonIdrMinor: complete && isInteger(plan.perPersonEquivalentIdrMinor) ? plan.perPersonEquivalentIdrMinor : null,
      complete,
      flightExpiresAt: plan.flight.expiresAt || null,
      caveats,
    };
  }

  function addScenario(list, scenario) {
    if (!scenario) return Array.isArray(list) ? list.slice() : [];
    const next = (Array.isArray(list) ? list : []).filter((s) => s && s.id !== scenario.id);
    next.push(scenario);
    return next.slice(-MAX_SCENARIOS);
  }

  /** Urutkan: hanya skenario lengkap yang diberi peringkat; selisih dihitung
   * terhadap skenario lengkap termurah per orang (beda jumlah peserta tetap adil). */
  function rankScenarios(list) {
    const items = (Array.isArray(list) ? list : []).filter(Boolean);
    const complete = items.filter((s) => s.complete && isInteger(s.perPersonIdrMinor));
    complete.sort((a, b) => a.perPersonIdrMinor - b.perPersonIdrMinor || a.totalIdrMinor - b.totalIdrMinor);
    const best = complete[0] || null;
    const ranked = complete.map((s, i) => ({
      ...s,
      rank: i + 1,
      deltaPerPersonIdrMinor: best ? s.perPersonIdrMinor - best.perPersonIdrMinor : null,
    }));
    const partial = items
      .filter((s) => !(s.complete && isInteger(s.perPersonIdrMinor)))
      .map((s) => ({ ...s, rank: null, deltaPerPersonIdrMinor: null }));
    return ranked.concat(partial);
  }

  /** Jawab "apakah menggeser tanggal benar-benar hemat setelah hotel?" untuk
   * skenario dengan komposisi sama (peserta, kamar, malam). */
  function dateShiftInsights(list) {
    const groups = new Map();
    for (const s of (Array.isArray(list) ? list : []).filter((x) => x && x.complete)) {
      const key = [s.adults, s.children, s.rooms, s.makkahNights, s.madinahNights].join("|");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(s);
    }
    const insights = [];
    for (const items of groups.values()) {
      const dates = new Set(items.map((s) => s.departureDate));
      if (dates.size < 2) continue;
      const sorted = items.slice().sort((a, b) => a.totalIdrMinor - b.totalIdrMinor);
      const cheapest = sorted[0];
      const priciest = sorted[sorted.length - 1];
      insights.push({
        cheapestDate: cheapest.departureDate,
        priciestDate: priciest.departureDate,
        totalSavingIdrMinor: priciest.totalIdrMinor - cheapest.totalIdrMinor,
        flightDeltaIdrMinor: diffOrNull(priciest.flightIdrMinor, cheapest.flightIdrMinor),
        hotelDeltaIdrMinor: diffOrNull(
          sumOrNull(priciest.makkahIdrMinor, priciest.madinahIdrMinor),
          sumOrNull(cheapest.makkahIdrMinor, cheapest.madinahIdrMinor),
        ),
        pax: cheapest.pax,
        rooms: cheapest.rooms,
      });
    }
    return insights;
  }

  function sumOrNull(a, b) {
    return isInteger(a) && isInteger(b) ? a + b : null;
  }

  function diffOrNull(a, b) {
    return isInteger(a) && isInteger(b) ? a - b : null;
  }

  function minorToRupiah(minor) {
    // IDR tidak memakai sen; minor unit = rupiah.
    return isInteger(minor) ? String(minor) : "";
  }

  function csvCell(value) {
    const text = value == null ? "" : String(value);
    // Cegah injeksi formula saat dibuka di spreadsheet.
    const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return /[",\n;]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
  }

  const CSV_COLUMNS = [
    ["peringkat", (s) => s.rank],
    ["jenis_data", (s) => s.dataKind],
    ["waktu_cek_utc", (s) => s.observedAt],
    ["checkin_kota_pertama", (s) => s.departureDate],
    ["asal", (s) => s.origin],
    ["bandara_tiba", (s) => s.arrivalAirport],
    ["bandara_pulang", (s) => s.returnAirport],
    ["maskapai", (s) => s.airline],
    ["transit", (s) => s.stops],
    ["dewasa", (s) => s.adults],
    ["anak", (s) => s.children],
    ["kamar", (s) => s.rooms],
    ["malam_makkah", (s) => s.makkahNights],
    ["malam_madinah", (s) => s.madinahNights],
    ["tiket_idr", (s) => minorToRupiah(s.flightIdrMinor)],
    ["hotel_makkah_idr", (s) => minorToRupiah(s.makkahIdrMinor)],
    ["hotel_madinah_idr", (s) => minorToRupiah(s.madinahIdrMinor)],
    ["total_idr", (s) => minorToRupiah(s.totalIdrMinor)],
    ["per_orang_idr", (s) => minorToRupiah(s.perPersonIdrMinor)],
    ["selisih_per_orang_idr", (s) => minorToRupiah(s.deltaPerPersonIdrMinor)],
    ["lengkap", (s) => (s.complete ? "ya" : "belum")],
    ["catatan", (s) => (s.caveats || []).join(" | ")],
  ];

  function toCsv(list) {
    const ranked = rankScenarios(list);
    const lines = [CSV_COLUMNS.map((c) => c[0]).join(",")];
    for (const s of ranked) {
      lines.push(CSV_COLUMNS.map((c) => csvCell(c[1](s))).join(","));
    }
    return `${lines.join("\n")}\n`;
  }

  function toJson(list) {
    return JSON.stringify(
      {
        format: "umrah-fare-watch/perbandingan@1",
        catatan:
          "Tanpa data pribadi. Harga per kursi dan per kamar bukan jaminan ketersediaan grup. Cek ulang ke provider sebelum memesan.",
        skenario: rankScenarios(list),
      },
      null,
      2,
    );
  }

  const api = {
    MAX_SCENARIOS,
    GROUP_SEAT_THRESHOLD,
    dataKindFromProviders,
    nightsBetween,
    scenarioFromPlan,
    addScenario,
    rankScenarios,
    dateShiftInsights,
    toCsv,
    toJson,
  };
  root.UFWCompare = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
