// Thirty-five hours of real use of four Claude accounts, made anonymous: names made up, times counted in minutes from a
// made-up start, and only the readings where a percentage changed. Accounts are used one at a time: a until it is empty,
// then b (after its refill at minute 1134), then c. At minute 1454 a and c were refilled early, without a new refill time.
// forecast.test.ts replays it.
import type { Sample } from "./burn.ts";

const MIN = 60_000;
/** Minute 0 of the recording. */
export const START = Date.parse("2026-03-02T00:00:00Z");
const EVERY = 5;
const LAST = 2098;

/** [refill minute, [minute, percent used from then on]...] for each week seen of each account. */
const WEEKS: Readonly<Record<string, readonly (readonly [number, readonly (readonly [number, number])[]])[]>> = {
  "claude:a": [
    [7554, [
      [0, 43], [10, 44], [15, 45], [25, 46], [31, 47], [41, 48], [51, 49], [56, 50], [66, 51], [76, 52], [86, 53],
      [99, 54], [114, 55], [129, 56], [145, 57], [155, 58], [165, 59], [180, 60], [190, 61], [201, 62], [216, 63],
      [231, 64], [251, 65], [276, 66], [292, 67], [312, 68], [327, 69], [357, 70], [372, 71], [408, 72], [433, 73],
      [448, 74], [479, 75], [499, 76], [509, 77], [525, 78], [530, 79], [536, 80], [550, 81], [555, 82], [565, 83],
      [581, 84], [596, 85], [626, 86], [646, 87], [656, 88], [661, 89], [666, 90], [671, 91], [686, 92], [697, 93],
      [706, 94], [722, 95], [738, 96], [748, 97], [764, 98], [774, 99], [809, 100], [1454, 0],
    ]],
  ],
  "claude:b": [
    [1134, [
      [0, 96], [819, 97], [908, 98], [1112, 99],
    ]],
    [11214, [
      [1138, 2], [1143, 3], [1148, 4], [1178, 5], [1219, 6], [1249, 7], [1284, 8], [1335, 9], [1398, 10],
      [1444, 11], [1465, 12], [1475, 13], [1490, 14], [1504, 15], [1510, 16], [1515, 17], [1520, 18], [1526, 19],
      [1531, 20], [1536, 21], [1541, 22], [1546, 23], [1551, 24], [1562, 25], [1567, 27], [1572, 28], [1580, 29],
      [1588, 30], [1590, 31], [1598, 32], [1603, 33], [1608, 34], [1619, 35], [1624, 36], [1629, 37], [1635, 38],
      [1639, 39], [1649, 40], [1655, 41], [1661, 42], [1665, 43], [1671, 44], [1680, 45], [1685, 46], [1690, 47],
      [1695, 48], [1706, 49], [1711, 50], [1716, 51], [1726, 52], [1731, 53], [1736, 54], [1746, 55], [1751, 56],
      [1761, 57], [1766, 58], [1777, 59], [1782, 60], [1787, 61], [1797, 62], [1802, 63], [1809, 64], [1817, 65],
      [1822, 66], [1829, 67], [1838, 68], [1845, 69], [1850, 70], [1855, 71], [1863, 72], [1870, 73], [1878, 74],
      [1883, 75], [1890, 76], [1901, 77], [1909, 78], [1919, 79], [1924, 80], [1934, 81], [1941, 82], [1949, 83],
      [1959, 84], [1967, 85], [1977, 86], [1987, 87], [1995, 88], [2002, 89], [2012, 90], [2030, 91], [2048, 92],
      [2058, 93], [2066, 94], [2071, 95], [2076, 96],
    ]],
  ],
  "claude:c": [
    [6174, [
      [0, 100], [1454, 0], [2083, 1], [2086, 2], [2091, 3], [2098, 4],
    ]],
  ],
  "claude:d": [
    [4134, [
      [2081, 98],
    ]],
  ],
};

/** The recording as readings every 5 minutes, as samples.ts would give them. */
export function recording(): Sample[] {
  const out: Sample[] = [];
  for (const [id, weeks] of Object.entries(WEEKS)) {
    const points = weeks.flatMap(([refill, list]) => list.map(([min, usedPct]) => ({ min, usedPct, refill })));
    for (let min = 0; min <= LAST; min += EVERY) {
      const p = points.findLast((x) => x.min <= min);
      if (p !== undefined) out.push({ at: START + min * MIN, id, window: "week", usedPct: p.usedPct, resetsAt: START + p.refill * MIN });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
