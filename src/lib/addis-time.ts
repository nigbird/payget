// Calendar days as merchants in Ethiopia see them, independent of the time zone
// the browser or server happens to run in. Safe to import from client code.

export const ADDIS_TIME_ZONE = "Africa/Addis_Ababa"

// Ethiopia has no DST, so the offset is fixed.
const OFFSET_MS = 3 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

/** The Addis Ababa calendar date of an instant, as YYYY-MM-DD. */
export const addisDateKey = (ms: number) => new Date(ms + OFFSET_MS).toISOString().slice(0, 10)

/** The instant a YYYY-MM-DD day starts in Addis Ababa. */
export const addisDayStart = (key: string) => new Date(`${key}T00:00:00.000+03:00`)

/** The last millisecond of a YYYY-MM-DD day in Addis Ababa. */
export const addisDayEnd = (key: string) => new Date(addisDayStart(key).getTime() + DAY_MS - 1)

/** A YYYY-MM-DD day as a browser-local Date, for calendars and date-fns formatting. */
export const localDateFromKey = (key: string) => {
  const [year, month, day] = key.split("-").map(Number)
  return new Date(year, month - 1, day)
}

export const SALES_RANGES = ["today", "week", "month", "year"] as const
export type SalesRange = (typeof SALES_RANGES)[number]

/**
 * The current day, week (from Monday), month or year in Addis Ababa, and the one
 * before it: [from, to) is the current period, [prevFrom, from) the previous one.
 */
export function addisSalesPeriod(range: SalesRange, nowMs: number) {
  // Addis wall-clock fields, carried in a Date's UTC fields.
  const now = new Date(nowMs + OFFSET_MS)
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth()
  const day = now.getUTCDate()
  const monday = day - ((now.getUTCDay() + 6) % 7)

  const bounds = {
    today: [Date.UTC(year, month, day - 1), Date.UTC(year, month, day), Date.UTC(year, month, day + 1)],
    week: [Date.UTC(year, month, monday - 7), Date.UTC(year, month, monday), Date.UTC(year, month, monday + 7)],
    month: [Date.UTC(year, month - 1, 1), Date.UTC(year, month, 1), Date.UTC(year, month + 1, 1)],
    year: [Date.UTC(year - 1, 0, 1), Date.UTC(year, 0, 1), Date.UTC(year + 1, 0, 1)],
  }[range]
  const [prevFrom, from, to] = bounds.map((ms) => new Date(ms - OFFSET_MS))
  return { prevFrom, from, to }
}
