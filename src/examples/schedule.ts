/**
 * A scheduled message: WhatsApp itself shows the text, photo or video in the chat at the date and time
 * given. See src/lib/scheduled-message.ts for what goes on the wire.
 */
import type { proto } from 'zapo-js'

import { newMessageId } from '../lib/native-flow-name.js'
import { parseSchedule } from '../lib/schedule-time.js'
import { buildMediaMessage, type IncomingMedia } from '../lib/scheduled-media.js'
import { buildScheduledMessage } from '../lib/scheduled-message.js'
import type { Example, ExampleContext, SendContent } from './types.js'

const textMessage = (text: string): proto.IMessage => ({ extendedTextMessage: { text } })

async function sendScheduled(ctx: ExampleContext, message: proto.IMessage, at: Date): Promise<string> {
    // Rounded up: rounding down could put the time under the server's minimum.
    const { content, options, mediatype } = buildScheduledMessage(message, Math.ceil(at.getTime() / 1000))
    // The server takes a media stanza without the media type and delivers it to nobody.
    const id = mediatype ? newMessageId() : undefined
    const disarm = id && mediatype ? ctx.runtime.armMediatype(id, mediatype) : undefined
    try {
        const result = await ctx.runtime.client.message.send(ctx.chatJid, content as SendContent, id ? { ...options, id } : options)
        ctx.log(`SENT schedule id=${result.id} to=${ctx.chatJid} at=${at.toISOString()} media=${mediatype ?? 'none'}`)
        return result.id
    } finally {
        disarm?.()
    }
}

const twoDigits = (value: number) => String(value).padStart(2, '0')

/** The scheduled message is invisible until its time, so the chat that asked needs to hear it was taken. */
export function scheduledReply(at: Date): string {
    const when = `${twoDigits(at.getDate())}/${twoDigits(at.getMonth() + 1)} ${twoDigits(at.getHours())}:${twoDigits(at.getMinutes())}`
    return `• Scheduled for ${when}. WhatsApp shows it here at that time, even if the bot is off.`
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function scheduleFailureReply(error: unknown): string {
    const message = errorMessage(error)
    if (/error=400\b/.test(message)) {
        return 'The server refused the schedule (error 400), most likely because the time was too close when it got there. Try a later time.'
    }
    // The code WhatsApp Web treats as the per-chat limit; never hit here.
    if (/error=419\b/.test(message)) {
        return 'The server refused the schedule (error 419), most likely because this chat already holds up to 30 scheduled messages. Wait for one to go out.'
    }
    if (/timeout/i.test(message)) {
        return 'The server did not confirm in time. The message may still be scheduled: wait for the time before asking again.'
    }
    return `Could not schedule the message: ${message}`
}

/**
 * `/schedule` in a chat: what to answer there, plus the id when something was sent. `loadMedia`: the command
 * is the caption of a photo or video, which is what gets scheduled, with the text as its new caption.
 */
export async function runSchedule(
    ctx: ExampleContext,
    input: string,
    now: Date,
    loadMedia?: () => Promise<IncomingMedia>
): Promise<{ reply: string; id?: string }> {
    const request = parseSchedule(input, now, loadMedia !== undefined)
    if ('error' in request) return { reply: request.error }

    let message = textMessage(request.text)
    if (loadMedia) {
        try {
            message = await buildMediaMessage(ctx.runtime.client, await loadMedia(), request.text)
        } catch (error) {
            ctx.log(`ERROR schedule media: ${errorMessage(error)}`)
            return { reply: `Nothing was scheduled, the media could not be prepared: ${errorMessage(error)}` }
        }
    }
    // A delay counts from when the message is ready: uploading a video can take longer than the server's minimum leaves.
    const at = request.relative ? new Date(request.at.getTime() + (Date.now() - now.getTime())) : request.at
    try {
        const id = await sendScheduled(ctx, message, at)
        return { id, reply: scheduledReply(at) }
    } catch (error) {
        ctx.log(`ERROR schedule: ${errorMessage(error)}`)
        return { reply: scheduleFailureReply(error) }
    }
}

export const scheduleExample: Example = {
    command: 'schedule',
    title: 'Scheduled message',
    description: 'a text WhatsApp sends later: schedule <chat> <DD/MM HH:MM | HH:MM | 2m> <text>',
    requiresCatalog: false,
    async send(ctx, args) {
        const request = parseSchedule(args.join(' '), new Date())
        if ('error' in request) throw new Error(request.error)
        return [await sendScheduled(ctx, textMessage(request.text), request.at)]
    }
}
