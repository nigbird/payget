/**
 * Pure loyalty-program rules: day arithmetic on Addis Ababa date keys
 * (YYYY-MM-DD) and run counting. No database access, so it is shared by the
 * settlement processor, the APIs and the dashboard, and is safe in client code.
 */

export type LoyaltyGoal = "CONSECUTIVE_DAYS" | "VISIT_DAYS"

export type LoyaltyRewardKind = "FREE_ITEM" | "PERCENT_DISCOUNT"

export const LOYALTY_PERCENT_MIN = 1
/** 100% off would be a payment of 0; that is what a free item is for. */
export const LOYALTY_PERCENT_MAX = 99
export const LOYALTY_TARGET_MIN = 2
export const LOYALTY_TARGET_MAX = 60
export const LOYALTY_VALID_DAYS_MAX = 365
export const LOYALTY_NAME_MAX = 80
export const LOYALTY_REWARD_ITEMS_MAX = 20
/** Most visits before a reward that the "close" SMS can be set to. */
export const LOYALTY_NOTIFY_MAX = 5
/** On the dashboard, customers this many visits (or fewer) from a reward are "close". */
export const LOYALTY_CLOSE_THRESHOLD = 3

const DAY_MS = 24 * 60 * 60 * 1000
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/

export function isDateKey(value: unknown): value is string {
  return typeof value === "string" && DATE_KEY.test(value)
}

/** The date key `days` days after `key` (negative goes back). */
export function addDays(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

/** 0 = Sunday … 6 = Saturday, for a calendar date key. */
export function weekdayOf(key: string): number {
  return new Date(`${key}T00:00:00Z`).getUTCDay()
}

/** True when every day strictly between `from` and `to` is a closed weekday. */
export function onlyClosedDaysBetween(from: string, to: string, closedWeekdays: readonly number[]): boolean {
  if (to <= from) return true
  for (let day = addDays(from, 1); day < to; day = addDays(day, 1)) {
    if (!closedWeekdays.includes(weekdayOf(day))) return false
  }
  return true
}

/**
 * Visit days in the current cycle that count towards the goal.
 * CONSECUTIVE_DAYS: the length of the run ending at the latest visit, where a
 * gap made only of closed days does not break the run. VISIT_DAYS: every day.
 */
export function countTowardsGoal(goal: LoyaltyGoal, visitDates: readonly string[], closedWeekdays: readonly number[]): number {
  const days = [...new Set(visitDates)].sort()
  if (days.length === 0) return 0
  if (goal === "VISIT_DAYS") return days.length

  let run = 1
  for (let i = days.length - 1; i > 0; i--) {
    if (!onlyClosedDaysBetween(days[i - 1], days[i], closedWeekdays)) break
    run++
  }
  return run
}

/**
 * Whether a consecutive run whose latest visit was `lastVisitDate` can still
 * continue on `todayKey`: the customer visited today, or every day since the
 * last visit (before today) was a closed day.
 */
export function isRunAlive(lastVisitDate: string | null, todayKey: string, closedWeekdays: readonly number[]): boolean {
  if (!lastVisitDate) return false
  if (lastVisitDate >= todayKey) return true
  return onlyClosedDaysBetween(lastVisitDate, todayKey, closedWeekdays)
}

/** The count to show today: a broken consecutive run shows as 0. */
export function effectiveCount(
  goal: LoyaltyGoal,
  currentCount: number,
  lastVisitDate: string | null,
  todayKey: string,
  closedWeekdays: readonly number[]
): number {
  if (goal === "VISIT_DAYS") return currentCount
  return isRunAlive(lastVisitDate, todayKey, closedWeekdays) ? currentCount : 0
}

/** ETB taken off a bill, to the cent and never above the cap. */
export function calculateDiscount(amount: number, percent: number, maxDiscount: number | null): number {
  if (!(amount > 0) || !(percent > 0)) return 0
  const off = Math.round(amount * percent) / 100
  return maxDiscount != null && maxDiscount > 0 ? Math.min(off, maxDiscount) : off
}

/** Normalizes closed weekdays: unique integers 0–6, sorted. Null when invalid. */
export function normalizeClosedWeekdays(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null
  const days = [...new Set(value)]
  if (!days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return null
  // A business open no day of the week has no runs to count.
  if (days.length > 6) return null
  return (days as number[]).sort((a, b) => a - b)
}
