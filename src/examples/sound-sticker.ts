import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'

import type { proto } from 'zapo-js'

import { uploadAudio, uploadSticker } from '../lib/media.js'
import { newMessageId } from '../lib/native-flow-name.js'
import { withSoundExif } from '../lib/sound-sticker.js'
import type { Example, SendContent } from './types.js'

/**
 * A sound sticker is an animated WebP that plays an Opus clip when tapped. On the wire it is a
 * `stickerMessage` whose `audioMessage` (field 26) holds the clip, wrapped in `audioStickerMessage`
 * (field 134). The WebP only names its sound by hash, in its EXIF (lib/sound-sticker.ts).
 */

const STICKER = new URL('../../assets/sound-sticker.webp', import.meta.url)
const SOUND = new URL('../../assets/sound-sticker.ogg', import.meta.url)
const STICKER_SIZE = 512
const SOUND_SECONDS = 2
const SOUND_MIMETYPE = 'audio/ogg; codecs=opus'

/** The secret stays on the outer message only, the shape the Android app sends. */
export function buildSoundSticker(
    sticker: proto.Message.IStickerMessage,
    audio: proto.Message.IAudioMessage,
    messageSecret: Uint8Array = randomBytes(32)
): SendContent {
    return {
        messageContextInfo: { messageSecret },
        audioStickerMessage: {
            message: {
                stickerMessage: {
                    ...sticker,
                    mimetype: 'image/webp',
                    width: STICKER_SIZE,
                    height: STICKER_SIZE,
                    isAnimated: true,
                    stickerSentTs: Date.now(),
                    audioMessage: { ...audio, mimetype: SOUND_MIMETYPE, seconds: SOUND_SECONDS }
                }
            }
        }
    } as SendContent
}

export const soundStickerExample: Example = {
    command: 'sound-sticker',
    title: 'Sound sticker',
    description: 'an animated sticker that plays a short sound when tapped',
    requiresCatalog: false,
    async send(ctx) {
        const { client, armMediatype } = ctx.runtime
        const sound = readFileSync(SOUND)
        // A fresh upload every time: a reused media reference is dropped silently (docs/gotchas.md #3).
        const sticker = await uploadSticker(client, withSoundExif(readFileSync(STICKER), sound))
        const audio = await uploadAudio(client, sound, SOUND_MIMETYPE)
        // zapo leaves the media type of this envelope empty; the stanza is fixed on its way out.
        const id = newMessageId()
        const disarm = armMediatype(id, 'sticker')
        try {
            const result = await client.message.send(ctx.chatJid, buildSoundSticker(sticker, audio), { id })
            ctx.log(`SENT sound-sticker id=${result.id}${result.ack?.error ? ` ackError=${result.ack.error}` : ''}`)
            return [result.id]
        } finally {
            disarm()
        }
    }
}
