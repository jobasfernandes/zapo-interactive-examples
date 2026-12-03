/**
 * WhatsApp's scheduled message. The chat gets the real message right away, sealed in a
 * `conditionalRevealMessage`, and only the server gets the key, in the stanza's
 * `<meta type="scheduled_message">`. At the time given the server hands the key out and the message
 * shows. zapo has no API for it; the shape is the one WhatsApp Web sends (`WAWebScheduledMsg*` in
 * vinikjkkj/wa-diff).
 */
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto'

import { proto, resolveEncMediaType, type WaSendMessageOptions } from 'zapo-js'

/** `mediatype`: what the `<enc>` nodes must name, null for a text. zapo cannot see it inside the sealed message. */
export type ScheduledMessage = { content: proto.IMessage; options: WaSendMessageOptions; mediatype: string | null }

export function buildScheduledMessage(message: proto.IMessage, sendAtSeconds: number): ScheduledMessage {
    const mediatype = resolveEncMediaType(message)
    const messageSecret = randomBytes(32)
    const revealKey = randomBytes(32)
    const iv = randomBytes(12)
    const revealKeyId = randomUUID()

    const plain = proto.Message.encode({ ...message, messageContextInfo: { messageSecret } }).finish()
    const cipher = createCipheriv('aes-256-gcm', revealKey, iv)
    const encPayload = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()])

    return {
        content: {
            conditionalRevealMessage: {
                encPayload,
                encIv: iv,
                conditionalRevealMessageType: proto.Message.ConditionalRevealMessage.ConditionalRevealMessageType.SCHEDULED_MESSAGE,
                revealKeyId
            },
            messageContextInfo: { messageSecret }
        },
        options: {
            customNodes: [
                {
                    tag: 'meta',
                    attrs: { type: 'scheduled_message', st: String(sendAtSeconds) },
                    content: [{ tag: 'key', attrs: { rkid: revealKeyId }, content: revealKey }]
                }
            ],
            // zapo would call any sealed content `media`; WhatsApp Web keeps the type of the sealed message.
            additionalAttributes: { type: mediatype ? 'media' : 'text' },
            // zapo would write the chat's disappearing settings on the envelope, where receivers do not read them.
            disableGroupEphemeralAutoInject: true,
            disableDirectEphemeralAutoInject: true,
            // A big group can take longer than the default 10 s to ack (docs/gotchas.md #11).
            ackTimeoutMs: 30_000,
            // A resend after a timeout reaches the server later, maybe under its minimum, and the 400 would
            // deny a message it already took.
            maxAttempts: 1
        } as WaSendMessageOptions,
        mediatype
    }
}
