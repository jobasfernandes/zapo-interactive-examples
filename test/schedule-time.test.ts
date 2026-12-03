import { describe, expect, it } from 'vitest'

import { parseSchedule, SCHEDULE_USAGE } from '../src/lib/schedule-time.js'

// Local time on purpose: the command is typed in the timezone of the machine that runs the bot.
const NOW = new Date(2026, 11, 3, 8, 30, 10)
const secondsAhead = (seconds: number) => new Date(NOW.getTime() + seconds * 1000)

describe('parseSchedule', () => {
    it.each([
        ['61s', 61],
        ['90s', 90],
        ['2m', 120],
        ['1h30m', 5_400],
        ['2d', 172_800]
    ])('reads the delay %s', (delay, seconds) => {
        expect(parseSchedule(`${delay} Olá`, NOW)).toEqual({ at: secondsAhead(seconds), text: 'Olá', relative: true })
    })

    it('reads a time of day as today', () => {
        expect(parseSchedule('18:30 Olá', NOW)).toEqual({ at: new Date(2026, 11, 3, 18, 30), text: 'Olá', relative: false })
    })

    it('reads a time of day that already passed as tomorrow', () => {
        expect(parseSchedule('8:00 Olá', NOW)).toEqual({ at: new Date(2026, 11, 4, 8, 0), text: 'Olá', relative: false })
    })

    it('reads a date and a time', () => {
        expect(parseSchedule('10/12 09:00 Olá', NOW)).toEqual({ at: new Date(2026, 11, 10, 9, 0), text: 'Olá', relative: false })
    })

    it('takes a date earlier in the calendar as next year', () => {
        expect(parseSchedule('02/01 09:00 Olá', new Date(2026, 11, 30, 12, 0))).toEqual({ at: new Date(2027, 0, 2, 9, 0), text: 'Olá', relative: false })
    })

    it('keeps the line breaks of the text', () => {
        expect(parseSchedule('2m linha 1\nlinha 2', NOW)).toEqual({ at: secondsAhead(120), text: 'linha 1\nlinha 2', relative: true })
        expect(parseSchedule('10/12 09:00\nlinha 1\n\nlinha 2', NOW)).toEqual({ at: new Date(2026, 11, 10, 9, 0), text: 'linha 1\n\nlinha 2', relative: false })
    })

    it.each(['', '2m', '10/12 09:00', 'amanhã Olá', '2min Olá', 'Olá 2m'])('answers the usage to "%s"', (input) => {
        expect(parseSchedule(input, NOW)).toEqual({ error: SCHEDULE_USAGE })
    })

    it.each(['31/02 10:00 Olá', '10/13 10:00 Olá', '25:00 Olá', '10:61 Olá'])('refuses the impossible "%s" instead of rolling it over', (input) => {
        expect(parseSchedule(input, NOW)).toEqual({ error: expect.stringContaining('not a valid date or time') })
    })

    // The server refuses exactly 60 s, and "1m" is what people type for the shortest delay.
    it.each(['1m Olá', '60s Olá'])('sends "%s" one second later, the shortest the server takes', (input) => {
        expect(parseSchedule(input, NOW)).toEqual({ at: secondsAhead(61), text: 'Olá', relative: true })
    })

    it.each(['59s Olá', '0m Olá', '08:31 Olá'])('refuses "%s", too close for the server', (input) => {
        expect(parseSchedule(input, NOW)).toEqual({ error: expect.stringContaining('at least 61 seconds ahead') })
    })

    it.each(['15d Olá', '02/12 09:00 Olá'])('refuses "%s", more than 14 days ahead', (input) => {
        expect(parseSchedule(input, NOW)).toEqual({ error: expect.stringContaining('more than 14 days ahead') })
    })

    it('takes exactly 14 days and not a second more', () => {
        expect(parseSchedule('14d Olá', NOW)).toEqual({ at: secondsAhead(14 * 86_400), text: 'Olá', relative: true })
        expect(parseSchedule('14d1s Olá', NOW)).toEqual({ error: expect.stringContaining('more than 14 days ahead') })
    })

    it('refuses a delay too big for a date', () => {
        expect(parseSchedule('999999999999d Olá', NOW)).toEqual({ error: expect.stringContaining('more than 14 days ahead') })
    })

    it('takes a time with no text when the text is optional, as the caption of a media', () => {
        expect(parseSchedule('2m', NOW, true)).toEqual({ at: secondsAhead(120), text: '', relative: true })
        expect(parseSchedule('18:30', NOW, true)).toEqual({ at: new Date(2026, 11, 3, 18, 30), text: '', relative: false })
        expect(parseSchedule('', NOW, true)).toEqual({ error: SCHEDULE_USAGE })
        expect(parseSchedule('legenda', NOW, true)).toEqual({ error: SCHEDULE_USAGE })
    })

    it('never answers with something that would run as a command', () => {
        for (const input of ['', '30s Olá', '15d Olá', '25:00 Olá']) {
            const result = parseSchedule(input, NOW)
            expect('error' in result && result.error.startsWith('/')).toBe(false)
        }
    })
})
