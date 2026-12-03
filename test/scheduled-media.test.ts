import { Readable } from 'node:stream'

import { describe, expect, it, vi } from 'vitest'
import type { WaClient, WaIncomingMessageEvent } from 'zapo-js'

import { buildMediaMessage, readIncomingMedia } from '../src/lib/scheduled-media.js'

const eventWith = (message: object) => ({ key: { id: 'IMG' }, message }) as unknown as WaIncomingMessageEvent
const download = async () => Readable.from([Uint8Array.from([1, 2]), Uint8Array.from([3])])

function uploader() {
    const upload = vi.fn(async (_bytes: Uint8Array, options: { type: string; mimetype: string }) => ({
        url: 'https://mmg.whatsapp.net/new',
        directPath: '/new',
        mediaKey: new Uint8Array(32).fill(2),
        fileSha256: new Uint8Array(32),
        fileEncSha256: new Uint8Array(32),
        fileLength: 3,
        mediaKeyTimestamp: 7,
        mimetype: options.mimetype,
        streamingSidecar: options.type === 'image' ? undefined : new Uint8Array([9])
    }))
    return { upload, client: { message: { upload } } as unknown as WaClient }
}

const oldRefs = { url: 'https://mmg.whatsapp.net/old', directPath: '/old', mediaKey: new Uint8Array(32).fill(1) }

describe('readIncomingMedia', () => {
    it('downloads the photo or the video of the message', async () => {
        const photo = await readIncomingMedia(eventWith({ imageMessage: { mimetype: 'image/png' } }), download)
        const video = await readIncomingMedia(eventWith({ ephemeralMessage: { message: { videoMessage: { seconds: 3 } } } }), download)

        expect([photo.kind, [...photo.bytes]]).toEqual(['image', [1, 2, 3]])
        expect([video.kind, video.source]).toEqual(['video', { seconds: 3 }])
    })

    // Scheduling it would turn something meant to be seen once into a message that stays.
    it.each([
        ['the viewOnce flag', { imageMessage: { viewOnce: true } }],
        ['a view-once wrapper', { viewOnceMessageV2: { message: { videoMessage: {} } } }],
        ['a view-once wrapper in a disappearing chat', { ephemeralMessage: { message: { viewOnceMessage: { message: { imageMessage: {} } } } } }],
        ['the viewOnce flag of a video', { videoMessage: { viewOnce: true } }],
        ['a wrapper under deviceSentMessage', { deviceSentMessage: { message: { viewOnceMessage: { message: { imageMessage: {} } } } } }],
        ['a wrapper three levels down', { ephemeralMessage: { message: { deviceSentMessage: { message: { viewOnceMessageV2: { message: { videoMessage: {} } } } } } } }],
        ['a wrapper under documentWithCaptionMessage', { documentWithCaptionMessage: { message: { viewOnceMessage: { message: { imageMessage: {} } } } } }]
    ])('refuses view once marked by %s, without downloading', async (_name, message) => {
        const spy = vi.fn(download)

        await expect(readIncomingMedia(eventWith(message), spy)).rejects.toThrow('view once')
        expect(spy).not.toHaveBeenCalled()
    })

    // Not tried live, and a type the apps do not take is delivered and never shown.
    it('refuses a GIF, without downloading', async () => {
        const spy = vi.fn(download)

        await expect(readIncomingMedia(eventWith({ videoMessage: { gifPlayback: true } }), spy)).rejects.toThrow('GIF')
        expect(spy).not.toHaveBeenCalled()
    })

    it('throws when the message has no photo or video', async () => {
        await expect(readIncomingMedia(eventWith({ documentMessage: {} }), download)).rejects.toThrow('no photo or video')
    })
})

describe('buildMediaMessage', () => {
    const received = {
        ...oldRefs,
        fileSha256: new Uint8Array(32).fill(1),
        contextInfo: { stanzaId: 'X' },
        viewOnce: true,
        caption: '/schedule 2m',
        width: 10,
        height: 20,
        jpegThumbnail: new Uint8Array([5])
    }
    /** Everything the new message may carry: the upload's references and what describes the file. */
    const fresh = {
        url: 'https://mmg.whatsapp.net/new',
        directPath: '/new',
        mediaKey: new Uint8Array(32).fill(2),
        fileSha256: new Uint8Array(32),
        fileEncSha256: new Uint8Array(32),
        fileLength: 3,
        mediaKeyTimestamp: 7,
        width: 10,
        height: 20,
        jpegThumbnail: new Uint8Array([5])
    }

    it('uploads a photo again, with the new caption and nothing else from the one received', async () => {
        const { client, upload } = uploader()

        const message = await buildMediaMessage(client, { kind: 'image', source: { ...received, mimetype: 'image/png' }, bytes: new Uint8Array([1]) }, 'oi')

        expect(upload).toHaveBeenCalledWith(new Uint8Array([1]), { type: 'image', mimetype: 'image/png' })
        expect(message).toStrictEqual({ imageMessage: { ...fresh, mimetype: 'image/png', caption: 'oi' } })
    })

    it('uploads a video with its duration and sidecar, and drops the command when there is no caption', async () => {
        const { client, upload } = uploader()

        const message = await buildMediaMessage(client, { kind: 'video', source: { ...received, seconds: 3 }, bytes: new Uint8Array([1]) }, '')

        expect(upload).toHaveBeenCalledWith(new Uint8Array([1]), { type: 'video', mimetype: 'video/mp4' })
        expect(message).toStrictEqual({
            videoMessage: { ...fresh, mimetype: 'video/mp4', seconds: 3, streamingSidecar: new Uint8Array([9]), caption: undefined }
        })
    })
})
