// Party composition rules shared by flight and hotel adapters.

/** One group of identical rooms. */
export interface RoomGroup {
  adults: number;
  childrenAges: number[];
  /** Number of rooms with exactly this occupancy. */
  count: number;
}

/**
 * Split a party over `rooms` rooms as evenly as possible: adults first (at
 * least one adult per room), then children round-robin starting from the room
 * with the fewest guests. Returns groups of identical rooms so each distinct
 * occupancy is searched once and multiplied by its room count.
 */
export function splitRooms(adults: number, childrenAges: number[], rooms: number): RoomGroup[] {
  if (!Number.isInteger(rooms) || rooms < 1) {
    throw new Error("rooms must be a positive integer");
  }
  if (adults < rooms) {
    throw new Error("each room needs at least one adult");
  }
  const perRoom: Array<{ adults: number; childrenAges: number[] }> = [];
  for (let i = 0; i < rooms; i += 1) {
    perRoom.push({ adults: Math.floor(adults / rooms) + (i < adults % rooms ? 1 : 0), childrenAges: [] });
  }
  const sortedAges = [...childrenAges].sort((a, b) => b - a);
  for (const age of sortedAges) {
    let target = perRoom[0] as { adults: number; childrenAges: number[] };
    for (const room of perRoom) {
      const size = room.adults + room.childrenAges.length;
      const best = target.adults + target.childrenAges.length;
      if (size < best) {
        target = room;
      }
    }
    target.childrenAges.push(age);
  }
  const groups = new Map<string, RoomGroup>();
  for (const room of perRoom) {
    const ages = [...room.childrenAges].sort((a, b) => a - b);
    const key = `${room.adults}|${ages.join(",")}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      groups.set(key, { adults: room.adults, childrenAges: ages, count: 1 });
    }
  }
  return [...groups.values()];
}

/** Airline passenger types as Google Flights counts them: 12+ pays as adult,
 * 2-11 as child, under 2 as an infant on lap (one lap per adult at most). */
export interface FlightPassengers {
  adults: number;
  children: number;
  infantsOnLap: number;
  infantsInSeat: number;
}

export function flightPassengers(adults: number, childrenAges: number[]): FlightPassengers {
  let adultCount = adults;
  let children = 0;
  let infants = 0;
  for (const age of childrenAges) {
    if (age >= 12) {
      adultCount += 1;
    } else if (age >= 2) {
      children += 1;
    } else {
      infants += 1;
    }
  }
  // Each lap infant needs its own adult; extra infants need a seat.
  const infantsOnLap = Math.min(infants, adultCount);
  const infantsInSeat = infants - infantsOnLap;
  return { adults: adultCount, children, infantsOnLap, infantsInSeat };
}

export function totalTravellers(adults: number, childrenAges: number[]): number {
  return adults + childrenAges.length;
}
