import { describe, expect, it } from "vitest";
import { flightPassengers, splitRooms } from "../src/domain/occupancy.js";
import { distanceToHaramKm } from "../src/domain/geo.js";

describe("room split", () => {
  it("even split gives one group", () => {
    expect(splitRooms(4, [], 2)).toEqual([{ adults: 2, childrenAges: [], count: 2 }]);
    expect(splitRooms(9, [], 3)).toEqual([{ adults: 3, childrenAges: [], count: 3 }]);
  });
  it("uneven split gives two groups that add up to the party", () => {
    const groups = splitRooms(5, [8], 2);
    const adults = groups.reduce((a, g) => a + g.adults * g.count, 0);
    const kids = groups.reduce((a, g) => a + g.childrenAges.length * g.count, 0);
    expect(adults).toBe(5);
    expect(kids).toBe(1);
    expect(groups.reduce((a, g) => a + g.count, 0)).toBe(2);
  });
  it("needs an adult per room", () => {
    expect(() => splitRooms(1, [], 2)).toThrow();
  });
});

describe("flight passenger types", () => {
  it("12+ adult, 2-11 child, under 2 lap infant", () => {
    expect(flightPassengers(2, [15, 7, 1])).toEqual({ adults: 3, children: 1, infantsOnLap: 1, infantsInSeat: 0 });
  });
  it("more infants than adults need seats", () => {
    expect(flightPassengers(1, [0, 1])).toEqual({ adults: 1, children: 0, infantsOnLap: 1, infantsInSeat: 1 });
  });
});

describe("distance to the mosques", () => {
  it("missing coordinates are unknown, not zero", () => {
    expect(distanceToHaramKm("MADINAH", undefined, 39.6)).toBeNull();
    expect(distanceToHaramKm("MAKKAH", Number.NaN, 39.8)).toBeNull();
  });
  it("Masjid Nabawi to Pullman Zamzam is about 0.3 km", () => {
    expect(distanceToHaramKm("MADINAH", 24.464483, 39.611375)).toBeCloseTo(0.3, 1);
  });
});
