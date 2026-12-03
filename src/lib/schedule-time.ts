/**
 * When a scheduled message should go, as typed after `/schedule`. Dates and times are read in the
 * timezone of the machine that runs the bot or the CLI.
 */

/**
 * Measured on 2026-12-03: the server refuses a message 60 s ahead (ack error 400) and takes one 61 s
 * ahead. WhatsApp's own apps only offer 10 minutes or more (AB prop
 * `scheduled_messages_window_duration_min_seconds`).
 */
export const SCHEDULE_MIN_SECONDS = 61
/** AB prop `scheduled_messages_window_duration_max_seconds`; the server's own ceiling was not probed. */
export const SCHEDULE_MAX_DAYS = 14

export const SCHEDULE_USAGE =
    'Usage: /schedule <when> <text>, where <when> is DD/MM HH:MM, HH:MM (today, or tomorrow if it passed) or a delay like 90s, 2m, 1h30m or 2d. As the caption of a photo or video it schedules the media, and the text is optional.'

/** `relative`: `<when>` was a delay, which may be counted from a later moment than the one it was read at. */
export type ScheduleRequest = { at: Date; text: string; relative: boolean }

const DELAY = /^(?=\d)(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?(?=\s|$)/
const CLOCK = /^(?:(\d{1,2})\/(\d{1,2})\s+)?(\d{1,2}):(\d{2})(?=\s|$)/

function delayDate([, days, hours, minutes, seconds]: RegExpExecArray, now: Date): Date {
    const total = Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0)
    // "1m" is what people type for the shortest delay, and the server refuses exactly 60 s.
    return new Date(now.getTime() + (total === 60 ? SCHEDULE_MIN_SECONDS : total) * 1000)
}

/** Undefined for a date that does not exist, which `new Date` would roll over (31/02 into March). */
function localDate(year: number, month: number, day: number, hour: number, minute: number): Date | undefined {
    const date = new Date(year, month - 1, day, hour, minute)
    const exists = date.getMonth() === month - 1 && date.getDate() === day && date.getHours() === hour && date.getMinutes() === minute
    return exists ? date : undefined
}

/** A moment that already passed means the next one: tomorrow for a time of day, next year for a date. */
function clockDate([, day, month, hour, minute]: RegExpExecArray, now: Date): Date | undefined {
    const year = now.getFullYear()
    if (day === undefined) {
        const today = localDate(year, now.getMonth() + 1, now.getDate(), Number(hour), Number(minute))
        if (today && today <= now) today.setDate(today.getDate() + 1)
        return today
    }
    const thisYear = localDate(year, Number(month), Number(day), Number(hour), Number(minute))
    if (!thisYear || thisYear > now) return thisYear
    return localDate(year + 1, Number(month), Number(day), Number(hour), Number(minute))
}

/** Reads `<when> <text>`; the text keeps its line breaks. Errors are ready to be sent to the chat. */
export function parseSchedule(input: string, now: Date, textOptional = false): ScheduleRequest | { error: string } {
    const source = input.trim()
    const delay = DELAY.exec(source)
    const clock = delay ? null : CLOCK.exec(source)
    const matched = delay?.[0] ?? clock?.[0]
    const text = matched ? source.slice(matched.length).trim() : ''
    if (!matched || (!text && !textOptional)) return { error: SCHEDULE_USAGE }

    const at = delay ? delayDate(delay, now) : clockDate(clock!, now)
    if (!at) return { error: `${matched} is not a valid date or time.` }

    const seconds = (at.getTime() - now.getTime()) / 1000
    if (seconds < SCHEDULE_MIN_SECONDS) return { error: `WhatsApp only schedules a message at least ${SCHEDULE_MIN_SECONDS} seconds ahead.` }
    // Negated so that a delay too big for a Date (NaN) is refused as well.
    if (!(seconds <= SCHEDULE_MAX_DAYS * 86_400)) {
        return { error: `That is more than ${SCHEDULE_MAX_DAYS} days ahead, WhatsApp's limit (a date that already passed counts as next year).` }
    }
    return { at, text, relative: delay !== null }
}
