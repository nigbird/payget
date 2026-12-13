/**
 * A short two-note chime for the dashboard's New orders panel, synthesized with
 * Web Audio so there is no sound file to ship.
 *
 * Browsers only let a page make sound after the user has interacted with it, so
 * unlockOrderChime() is wired to the first click/tap/key on the dashboard.
 */

let ctx: AudioContext | null = null

function getContext(): AudioContext | null {
  if (typeof window === "undefined") return null
  if (!ctx) {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return null
    ctx = new Ctor()
  }
  return ctx
}

/** Call from a user gesture so later chimes are allowed to play. */
export function unlockOrderChime() {
  const c = getContext()
  if (c && c.state === "suspended") void c.resume()
}

export function playOrderChime() {
  const c = getContext()
  if (!c) return
  if (c.state === "suspended") void c.resume()

  const start = c.currentTime + 0.02
  // E6 then A6 — bright enough to cut through a busy room, soft enough not to startle.
  ;[
    { freq: 1318.5, at: 0 },
    { freq: 1760, at: 0.16 },
  ].forEach(({ freq, at }) => {
    const osc = c.createOscillator()
    const gain = c.createGain()
    osc.type = "sine"
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0, start + at)
    gain.gain.linearRampToValueAtTime(0.25, start + at + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.001, start + at + 0.6)
    osc.connect(gain).connect(c.destination)
    osc.start(start + at)
    osc.stop(start + at + 0.65)
  })
}
