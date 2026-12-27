/* Konfigurasi runtime frontend. Server Express memakai nilai default ini
 * (API di origin yang sama). Build GitHub Pages menimpa berkas ini dengan
 * apiBase HTTPS dari variabel UFW_API_BASE (lihat scripts/build-pages.mjs).
 * Jangan pernah menaruh API key atau rahasia di sini: berkas ini publik. */
window.UFW_CONFIG = Object.freeze({
  apiBase: "",
  deployTarget: "server",
});
