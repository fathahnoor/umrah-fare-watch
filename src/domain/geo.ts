// Reference points for distance display. Distances are straight lines
// (haversine), never walking or driving distances.

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

/** Masjidil Haram (Makkah) and Masjid Nabawi (Madinah). Verified against the
 * real Google Hotels sample of 27 Dec 2026: with the old Madinah point, which
 * sat 7.7 km from Masjid Nabawi, 0 of 20 hotels passed a 5 km radius; with
 * this point 16 of 20 pass. */
export const HARAM_POINTS: Record<"MAKKAH" | "MADINAH", GeoPoint> = {
  MAKKAH: { latitude: 21.4225, longitude: 39.8262 },
  MADINAH: { latitude: 24.4672, longitude: 39.6111 },
};

export const HARAM_NAMES: Record<"MAKKAH" | "MADINAH", string> = {
  MAKKAH: "Masjidil Haram",
  MADINAH: "Masjid Nabawi",
};

/** Straight-line distance in km between two WGS84 points (haversine). */
export function straightLineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Distance to the city's mosque, or null when the coordinates are missing or
 * not finite. A missing coordinate never becomes the mosque itself. */
export function distanceToHaramKm(
  city: "MAKKAH" | "MADINAH",
  latitude: number | null | undefined,
  longitude: number | null | undefined,
): number | null {
  if (typeof latitude !== "number" || typeof longitude !== "number") {
    return null;
  }
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null;
  }
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    return null;
  }
  const p = HARAM_POINTS[city];
  return straightLineKm(latitude, longitude, p.latitude, p.longitude);
}
