import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { describe, expect, it, vi } from 'vitest'
import type { proto } from 'zapo-js'

import { buildSoundSticker, soundStickerExample } from '../src/examples/sound-sticker.js'
import type { ExampleContext } from '../src/examples/types.js'
import type { Runtime } from '../src/lib/client.js'
import { parseConfig } from '../src/lib/config.js'

const CHAT = '5511999999999@s.whatsapp.net'
const STICKER_ASSET = new URL('../assets/sound-sticker.webp', import.meta.url)

type UploadOptions = { type: string; mimetype: string }

function fakeContext() {
    let uploads = 0
    const upload = vi.fn(async (_bytes: Uint8Array, options: UploadOptions) => ({
        url: `https://mmg.whatsapp.net/${uploads++}`,
        directPath: '/x',
        mediaKey: new Uint8Array(32),
        fileSha256: new Uint8Array(32),
        fileEncSha256: new Uint8Array(32),
        fileLength: 1,
        mediaKeyTimestamp: 1,
        mimetype: options.mimetype
    }))
    const send = vi.fn(async (_to: string, _content: unknown, _options?: { id: string }) => ({ id: 'SENT1' }))
    const disarm = vi.fn()
    const armSoundSticker = vi.fn(() => disarm)
    const runtime = { client: { message: { upload, send } }, armSoundSticker } as unknown as Runtime
    const ctx: ExampleContext = { runtime, config: parseConfig({}), chatJid: CHAT, log: () => undefined }
    return { ctx, upload, send, armSoundSticker, disarm }
}

function stickerOf(content: unknown): proto.Message.IStickerMessage | null | undefined {
    return (content as proto.IMessage).audioStickerMessage?.message?.stickerMessage
}

describe('buildSoundSticker', () => {
    it('puts the sticker, with the sound inside it, in the audioStickerMessage envelope', () => {
        const secret = new Uint8Array(32).fill(7)

        const content = buildSoundSticker({ url: 'https://mmg.whatsapp.net/s' }, { url: 'https://mmg.whatsapp.net/a' }, secret) as proto.IMessage

        expect(stickerOf(content)).toMatchObject({
            url: 'https://mmg.whatsapp.net/s',
            mimetype: 'image/webp',
            width: 512,
            height: 512,
            isAnimated: true,
            audioMessage: { url: 'https://mmg.whatsapp.net/a', mimetype: 'audio/ogg; codecs=opus', seconds: 2 }
        })
        expect(content.messageContextInfo?.messageSecret).toEqual(secret)
        expect(content.audioStickerMessage?.message?.messageContextInfo).toBeUndefined()
    })
})

describe('soundStickerExample', () => {
    it('uploads the sticker with the sound EXIF and the sound as Opus, then sends the 134 envelope', async () => {
        const { ctx, upload, send } = fakeContext()

        await soundStickerExample.send(ctx, [])

        const [stickerBytes, stickerOptions] = upload.mock.calls[0]
        expect(stickerOptions).toEqual({ type: 'sticker', mimetype: 'image/webp' })
        expect(Buffer.from(stickerBytes).includes('EXIF')).toBe(true)
        expect(Buffer.from(stickerBytes).equals(readFileSync(STICKER_ASSET))).toBe(false)
        const [soundBytes, soundOptions] = upload.mock.calls[1]
        expect(soundOptions).toEqual({ type: 'audio', mimetype: 'audio/ogg; codecs=opus' })
        expect(Buffer.from(soundBytes).subarray(0, 4).toString('ascii')).toBe('OggS')
        // The hash in the sticker is that of the exact bytes uploaded as the sound: any other and the client plays nothing.
        const hash = /"sound-sha256":"([^"]+)"/.exec(Buffer.from(stickerBytes).toString('latin1'))?.[1]
        expect(hash).toBe(createHash('sha256').update(soundBytes).digest('base64'))

        const [to, content] = send.mock.calls[0]
        expect(to).toBe(CHAT)
        expect(stickerOf(content)).toMatchObject({ mimetype: 'image/webp', audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 2 } })
        expect((content as proto.IMessage).messageContextInfo?.messageSecret?.length).toBe(32)
    })

    it('arms the stanza rewrite before it sends, with the id it sends with, and returns the sent id', async () => {
        const { ctx, send, armSoundSticker } = fakeContext()

        const ids = await soundStickerExample.send(ctx, [])

        const sentWith = send.mock.calls[0][2]?.id
        expect(sentWith).toMatch(/^3EB0[0-9A-F]{18}$/)
        expect(armSoundSticker).toHaveBeenCalledWith(sentWith)
        expect(armSoundSticker.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0])
        expect(ids).toEqual(['SENT1'])
    })

    it('disarms the rewrite once the send is over, also when it fails', async () => {
        const ok = fakeContext()
        await soundStickerExample.send(ok.ctx, [])
        expect(ok.disarm).toHaveBeenCalledTimes(1)
        expect(ok.disarm.mock.invocationCallOrder[0]).toBeGreaterThan(ok.send.mock.invocationCallOrder[0])

        const failing = fakeContext()
        failing.send.mockRejectedValueOnce(new Error('boom'))
        await expect(soundStickerExample.send(failing.ctx, [])).rejects.toThrow('boom')
        expect(failing.disarm).toHaveBeenCalledTimes(1)
    })

    it('uploads again on every send, with a new id and secret', async () => {
        const { ctx, upload, send } = fakeContext()

        await soundStickerExample.send(ctx, [])
        await soundStickerExample.send(ctx, [])

        expect(upload).toHaveBeenCalledTimes(4)
        const [first, second] = send.mock.calls
        expect(first[2]?.id).not.toBe(second[2]?.id)
        expect((first[1] as proto.IMessage).messageContextInfo?.messageSecret).not.toEqual((second[1] as proto.IMessage).messageContextInfo?.messageSecret)
    })
})
