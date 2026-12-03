import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { COMMANDS, EXAMPLES } from '../src/examples/index.js'
import { runSchedule, scheduledReply, scheduleExample, scheduleFailureReply } from '../src/examples/schedule.js'
import type { ExampleContext } from '../src/examples/types.js'
import type { Runtime } from '../src/lib/client.js'
import { parseConfig } from '../src/lib/config.js'
import { SCHEDULE_USAGE } from '../src/lib/schedule-time.js'

const NOW = new Date(2026, 11, 3, 8, 30, 10)

function context() {
    const send = vi.fn(async () => ({ id: 'SENT1' }))
    const log = vi.fn()
    const ctx: ExampleContext = {
        runtime: { client: { message: { send } } } as unknown as Runtime,
        config: parseConfig({}),
        chatJid: '120363000000000000@g.us',
        log
    }
    return { ctx, send, log }
}

describe('schedule example', () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: NOW })
    })
    afterEach(() => {
        vi.useRealTimers()
    })

    it('sends the sealed text to the chat with the time asked', async () => {
        const { ctx, send, log } = context()

        const ids = await scheduleExample.send(ctx, ['2m', 'Olá', 'mundo'])

        const st = String(NOW.getTime() / 1000 + 120)
        expect(send).toHaveBeenCalledWith(
            '120363000000000000@g.us',
            expect.objectContaining({ conditionalRevealMessage: expect.anything() }),
            expect.objectContaining({ customNodes: [expect.objectContaining({ attrs: { type: 'scheduled_message', st } })] })
        )
        expect(ids).toEqual(['SENT1'])
        expect(log).toHaveBeenCalledWith(expect.stringContaining('SENT schedule id=SENT1'))
    })

    // Rounding down could put a delay of 61 s under the server's minimum.
    it('rounds the time up to the next whole second', async () => {
        vi.setSystemTime(new Date(NOW.getTime() + 400))
        const { ctx, send } = context()

        await scheduleExample.send(ctx, ['2m', 'Olá'])

        const st = String(NOW.getTime() / 1000 + 121)
        expect(send).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            expect.objectContaining({ customNodes: [expect.objectContaining({ attrs: { type: 'scheduled_message', st } })] })
        )
    })

    it('confirms /schedule and hands back the id of what it sent', async () => {
        const { ctx } = context()

        await expect(runSchedule(ctx, '2m Olá', new Date())).resolves.toEqual({
            id: 'SENT1',
            reply: scheduledReply(new Date(NOW.getTime() + 120_000))
        })
    })

    it('answers the reason instead of confirming when the server refuses', async () => {
        const { ctx, send, log } = context()
        send.mockRejectedValueOnce(new Error('negative publish ack: tag=ack class=message error=400'))

        const result = await runSchedule(ctx, '2m Olá', new Date())

        expect(result).toEqual({ reply: expect.stringContaining('refused') })
        expect(result.reply).not.toContain('Scheduled for')
        expect(log).toHaveBeenCalledWith(expect.stringContaining('ERROR schedule'))
    })

    it('answers /schedule without sending when it cannot read the input', async () => {
        const { ctx, send } = context()

        await expect(runSchedule(ctx, 'amanhã Olá', new Date())).resolves.toEqual({ reply: SCHEDULE_USAGE })
        expect(send).not.toHaveBeenCalled()
    })

    function mediaContext() {
        const upload = vi.fn(async () => {
            // A big video takes a while to upload.
            vi.setSystemTime(Date.now() + 5_000)
            return { url: 'u', directPath: '/d', mediaKey: new Uint8Array(32), fileSha256: new Uint8Array(32), fileEncSha256: new Uint8Array(32), fileLength: 1, mediaKeyTimestamp: 1 }
        })
        const send = vi.fn(async (_to: string, _content: unknown, _options: { id?: string; customNodes?: Array<{ attrs: Record<string, string> }>; additionalAttributes?: object }) => ({ id: 'SENT1' }))
        const disarm = vi.fn()
        const armMediatype = vi.fn(() => disarm)
        const log = vi.fn()
        const ctx: ExampleContext = {
            runtime: { client: { message: { upload, send } }, armMediatype } as unknown as Runtime,
            config: parseConfig({}),
            chatJid: '120363000000000000@g.us',
            log
        }
        const load = vi.fn(async () => ({ kind: 'image' as const, source: { mimetype: 'image/jpeg' }, bytes: new Uint8Array([1]) }))
        return { ctx, upload, send, armMediatype, disarm, load }
    }

    it('schedules the media of /schedule, with the stanza naming its media type', async () => {
        const { ctx, send, armMediatype, disarm, load } = mediaContext()

        const result = await runSchedule(ctx, '2m legenda', new Date(), load)

        const options = send.mock.calls[0]![2]
        expect(result.id).toBe('SENT1')
        expect(options.additionalAttributes).toEqual({ type: 'media' })
        expect(options.id).toMatch(/^3EB0[0-9A-F]{18}$/)
        expect(armMediatype).toHaveBeenCalledWith(options.id, 'image')
        expect(armMediatype.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]!)
        expect(disarm.mock.invocationCallOrder[0]).toBeGreaterThan(send.mock.invocationCallOrder[0]!)
    })

    it('disarms the stanza rewrite when the send fails too', async () => {
        const { ctx, send, disarm, load } = mediaContext()
        send.mockRejectedValueOnce(new Error('boom'))

        await expect(runSchedule(ctx, '2m', new Date(), load)).resolves.toEqual({ reply: 'Could not schedule the message: boom' })
        expect(disarm).toHaveBeenCalledTimes(1)
    })

    it('counts a delay from when the upload ended, and leaves a time of day as asked', async () => {
        const delayed = mediaContext()
        const fromDelay = await runSchedule(delayed.ctx, '1m', new Date(), delayed.load)
        vi.setSystemTime(NOW)
        const timed = mediaContext()
        await runSchedule(timed.ctx, '18:30', new Date(), timed.load)

        const st = (sent: typeof delayed.send) => Number(sent.mock.calls[0]![2].customNodes![0]!.attrs.st)
        expect(st(delayed.send)).toBe(NOW.getTime() / 1000 + 5 + 61)
        expect(fromDelay.reply).toBe(scheduledReply(new Date(NOW.getTime() + 66_000)))
        expect(st(timed.send)).toBe(new Date(2026, 11, 3, 18, 30).getTime() / 1000)
    })

    it('says nothing was scheduled when the media cannot be read', async () => {
        const { ctx, send, load } = mediaContext()
        load.mockRejectedValueOnce(new Error('download timeout'))

        const result = await runSchedule(ctx, '2m', new Date(), load)

        expect(result).toEqual({ reply: 'Nothing was scheduled, the media could not be prepared: download timeout' })
        expect(send).not.toHaveBeenCalled()
    })

    it('does not download the media for input it cannot read', async () => {
        const { ctx, load } = mediaContext()

        await expect(runSchedule(ctx, 'legenda', new Date(), load)).resolves.toEqual({ reply: SCHEDULE_USAGE })
        expect(load).not.toHaveBeenCalled()
    })

    it('sends nothing without a time and a text', async () => {
        const { ctx, send } = context()

        await expect(scheduleExample.send(ctx, [])).rejects.toThrow(SCHEDULE_USAGE)
        expect(send).not.toHaveBeenCalled()
    })

    it('is a CLI command and stays out of the menu, which has no room and no arguments', () => {
        expect(COMMANDS).toContain(scheduleExample)
        expect(EXAMPLES).not.toContain(scheduleExample)
    })

    it('confirms with the date and time the message will show', () => {
        expect(scheduledReply(new Date(2026, 11, 5, 9, 5))).toBe('• Scheduled for 05/12 09:05. WhatsApp shows it here at that time, even if the bot is off.')
    })

    it('explains a refusal, a missing ack and any other failure', () => {
        expect(scheduleFailureReply(new Error('negative publish ack: tag=ack class=message error=400'))).toContain('refused')
        expect(scheduleFailureReply(new Error('negative publish ack: tag=ack class=message error=419'))).toMatch(/most likely.*up to 30 scheduled messages/)
        expect(scheduleFailureReply(new Error('query timeout'))).toContain('may still be scheduled')
        expect(scheduleFailureReply(new Error('boom'))).toBe('Could not schedule the message: boom')
    })
})
