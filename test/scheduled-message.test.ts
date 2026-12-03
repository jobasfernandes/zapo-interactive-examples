import { createDecipheriv } from 'node:crypto'

import { describe, expect, it } from 'vitest'
import { proto } from 'zapo-js'

import { buildScheduledMessage } from '../src/lib/scheduled-message.js'

type Node = { tag: string; attrs: Record<string, string>; content?: unknown }

const SEND_AT = 1_800_000_000

function keyNodeOf(options: ReturnType<typeof buildScheduledMessage>['options']): { meta: Node; key: Node } {
    const meta = (options.customNodes as unknown as Node[])[0]!
    return { meta, key: (meta.content as Node[])[0]! }
}

/** What a receiver does once the server hands it the key. */
function open(content: proto.IMessage, key: Uint8Array): proto.IMessage {
    const sealed = content.conditionalRevealMessage!
    const payload = Buffer.from(sealed.encPayload!)
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.encIv!)
    decipher.setAuthTag(payload.subarray(-16))
    return proto.Message.decode(Buffer.concat([decipher.update(payload.subarray(0, -16)), decipher.final()]))
}

describe('buildScheduledMessage', () => {
    it('hands the time and the key to the server in the meta node', () => {
        const { content, options } = buildScheduledMessage({ extendedTextMessage: { text: 'oi' } }, SEND_AT)
        const { meta, key } = keyNodeOf(options)

        expect(meta.tag).toBe('meta')
        expect(meta.attrs).toEqual({ type: 'scheduled_message', st: '1800000000' })
        expect(key.tag).toBe('key')
        expect(key.attrs).toEqual({ rkid: content.conditionalRevealMessage?.revealKeyId })
        expect(key.content).toHaveLength(32)
    })

    it('seals the message so that the key in the meta node opens it', () => {
        const { content, options } = buildScheduledMessage({ extendedTextMessage: { text: 'linha 1\nlinha 2' } }, SEND_AT)

        const inner = open(content, keyNodeOf(options).key.content as Uint8Array)

        expect(inner.extendedTextMessage?.text).toBe('linha 1\nlinha 2')
        expect(Buffer.from(inner.messageContextInfo!.messageSecret!)).toEqual(Buffer.from(content.messageContextInfo!.messageSecret!))
        expect(content.conditionalRevealMessage?.conditionalRevealMessageType).toBe(
            proto.Message.ConditionalRevealMessage.ConditionalRevealMessageType.SCHEDULED_MESSAGE
        )
    })

    it('puts neither the text nor the key in what the chat receives', () => {
        const { content, options } = buildScheduledMessage({ extendedTextMessage: { text: 'texto secreto' } }, SEND_AT)
        const wire = Buffer.from(proto.Message.encode(content).finish())

        expect(wire.includes('texto secreto')).toBe(false)
        expect(wire.includes(Buffer.from(keyNodeOf(options).key.content as Uint8Array))).toBe(false)
    })

    it('uses a new key and id on every call', () => {
        const first = buildScheduledMessage({ extendedTextMessage: { text: 'oi' } }, SEND_AT)
        const second = buildScheduledMessage({ extendedTextMessage: { text: 'oi' } }, SEND_AT)

        expect(keyNodeOf(first.options).key.content).not.toEqual(keyNodeOf(second.options).key.content)
        expect(keyNodeOf(first.options).key.attrs.rkid).not.toBe(keyNodeOf(second.options).key.attrs.rkid)
    })

    it('sends it as text, which zapo would not pick for this content, and keeps zapo from writing on the envelope', () => {
        const { options } = buildScheduledMessage({ extendedTextMessage: { text: 'oi' } }, SEND_AT)

        expect(options.additionalAttributes).toEqual({ type: 'text' })
        expect(options.disableGroupEphemeralAutoInject).toBe(true)
        expect(options.disableDirectEphemeralAutoInject).toBe(true)
    })

    it.each([
        ['a photo', { imageMessage: { caption: 'legenda' } }, 'image'],
        ['a video', { videoMessage: { caption: 'legenda' } }, 'video']
    ] as const)('sends %s as media and names its media type for the enc node', (_name, message, mediatype) => {
        const built = buildScheduledMessage(message, SEND_AT)

        expect(built.mediatype).toBe(mediatype)
        expect(built.options.additionalAttributes).toEqual({ type: 'media' })
        const inner = open(built.content, keyNodeOf(built.options).key.content as Uint8Array)
        expect((inner.imageMessage ?? inner.videoMessage)?.caption).toBe('legenda')
        expect(built.content.imageMessage ?? built.content.videoMessage).toBeUndefined()
    })

    it('names no media type for a text', () => {
        expect(buildScheduledMessage({ extendedTextMessage: { text: 'oi' } }, SEND_AT).mediatype).toBeNull()
    })

    // A resend after a timeout reaches the server later, maybe under its minimum, and the 400 would deny a message it already took.
    it('does not let zapo resend it', () => {
        expect(buildScheduledMessage({ extendedTextMessage: { text: 'oi' } }, SEND_AT).options.maxAttempts).toBe(1)
    })
})
