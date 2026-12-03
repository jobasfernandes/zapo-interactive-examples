import { downloadMediaMessage, type proto, type WaClient, type WaIncomingMessageEvent } from 'zapo-js'

import { isViewOnce, unwrap } from './commands.js'
import { uploadImage, uploadVideo } from './media.js'

type Download = (source: WaIncomingMessageEvent) => Promise<AsyncIterable<Uint8Array>>

export type IncomingMedia =
    | { kind: 'image'; source: proto.Message.IImageMessage; bytes: Uint8Array }
    | { kind: 'video'; source: proto.Message.IVideoMessage; bytes: Uint8Array }

/** The photo or video of a message, with its bytes. Only these two: audio and documents do not show when scheduled. */
export async function readIncomingMedia(event: WaIncomingMessageEvent, download: Download = downloadMediaMessage): Promise<IncomingMedia> {
    const message = unwrap(event.message)
    const image = message?.imageMessage
    const video = message?.videoMessage
    if (!image && !video) throw new Error('the message has no photo or video')
    // Scheduling it would turn something meant to be seen once into a message that stays.
    if (isViewOnce(event.message)) throw new Error('a view once photo or video cannot be scheduled')
    // Not tried live, and a type the apps do not take is delivered and never shown.
    if (video?.gifPlayback) throw new Error('a GIF cannot be scheduled')

    const parts: Uint8Array[] = []
    for await (const part of await download(event)) parts.push(part)
    const bytes = Buffer.concat(parts)
    return image ? { kind: 'image', source: image, bytes } : { kind: 'video', source: video!, bytes }
}

/**
 * The message to seal: a fresh upload, since a reused media reference is dropped silently (docs/gotchas.md #3),
 * with what describes the file copied over and `caption` as its caption.
 */
export async function buildMediaMessage(client: WaClient, media: IncomingMedia, caption: string): Promise<proto.IMessage> {
    const { width, height, jpegThumbnail } = media.source
    const described = { width, height, jpegThumbnail, caption: caption || undefined }
    if (media.kind === 'image') {
        const uploaded = await uploadImage(client, media.bytes, media.source.mimetype ?? 'image/jpeg')
        return { imageMessage: { ...uploaded, ...described } }
    }
    const uploaded = await uploadVideo(client, media.bytes, media.source.mimetype ?? 'video/mp4')
    return { videoMessage: { ...uploaded, ...described, seconds: media.source.seconds } }
}
