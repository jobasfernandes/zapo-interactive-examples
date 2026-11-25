import { createHash } from 'node:crypto'

import type { WaClient } from 'zapo-js'

import type { MessageClientInternals, StanzaNode } from './native-flow-name.js'

/**
 * A sound sticker is an animated WebP plus an Opus clip sent in one message. The WebP does not
 * carry the sound: it carries the SHA-256 of it in its EXIF, which is how the receiving client
 * pairs the two (docs/gotchas.md #24).
 */

type Chunk = { id: string; payload: Buffer }

/** VP8X flag that says the file has an EXIF chunk. */
const EXIF_FLAG = 0x08

/** Little-endian TIFF header with one IFD entry: tag 0x5741 ("WA"), type 7 (undefined), count at 14, value at offset 22. */
const TIFF_HEAD = [0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]
const TIFF_COUNT_AT = 14

function readChunks(webp: Uint8Array): Chunk[] {
    const buffer = Buffer.from(webp)
    const chunks: Chunk[] = []
    for (let at = 12; at < buffer.length; ) {
        const size = buffer.readUInt32LE(at + 4)
        chunks.push({ id: buffer.toString('ascii', at, at + 4), payload: Buffer.from(buffer.subarray(at + 8, at + 8 + size)) })
        at += 8 + size + (size % 2)
    }
    return chunks
}

function writeRiff(chunks: readonly Chunk[]): Buffer {
    const parts: Buffer[] = [Buffer.from('WEBP')]
    for (const { id, payload } of chunks) {
        const header = Buffer.alloc(8)
        header.write(id, 0, 'ascii')
        header.writeUInt32LE(payload.length, 4)
        parts.push(header, payload, ...(payload.length % 2 ? [Buffer.alloc(1)] : []))
    }
    const body = Buffer.concat(parts)
    const head = Buffer.alloc(8)
    head.write('RIFF', 0, 'ascii')
    head.writeUInt32LE(body.length, 4)
    return Buffer.concat([head, body])
}

/** Returns the WebP with the EXIF the client reads to find its sound. Needs the extended format (VP8X), which every animated WebP has. */
export function withSoundExif(webp: Uint8Array, audio: Uint8Array): Buffer {
    const chunks = readChunks(webp)
    const vp8x = chunks.find((chunk) => chunk.id === 'VP8X')
    if (!vp8x) throw new Error('the WebP has no VP8X chunk, so it cannot carry EXIF: encode it as an animated WebP')
    vp8x.payload[0] |= EXIF_FLAG

    const json = Buffer.from(
        JSON.stringify({
            'sticker-pack-id': 'zapo-interactive-examples',
            'sticker-pack-name': 'Sound stickers',
            'sticker-pack-publisher': 'zapo-interactive-examples',
            emojis: ['🔊'],
            'sound-sha256': createHash('sha256').update(audio).digest('base64')
        })
    )
    const head = Buffer.from(TIFF_HEAD)
    head.writeUInt32LE(json.length, TIFF_COUNT_AT)
    return writeRiff([...chunks.filter((chunk) => chunk.id !== 'EXIF'), { id: 'EXIF', payload: Buffer.concat([head, json]) }])
}

/**
 * zapo only names the media type of the envelopes it knows (`unwrapMessage`), and `audioStickerMessage`
 * is not one of them, so the `<enc>` goes out with no `mediatype`. The type of the `message` is already `media`.
 */
export function rewriteStickerMediatype(node: StanzaNode): StanzaNode {
    if (node.tag === 'enc') return { ...node, attrs: { ...node.attrs, mediatype: 'sticker' } }
    if (!Array.isArray(node.content)) return node
    return { ...node, content: (node.content as StanzaNode[]).map(rewriteStickerMediatype) }
}

/**
 * Patches the client's outgoing query once. A message id stays armed until the function that arming
 * returns is called: zapo sends the same node again when an attempt fails (up to 3 times), and every
 * attempt needs the fix. Only a `message` stanza with an armed id is rewritten.
 */
export function installSoundStickerStanza(client: WaClient): (messageId: string) => () => void {
    // `deps` is private in zapo's typings; it is the only seam to the outgoing stanza (same as native-flow-name.ts).
    const messageClient = (client as unknown as { deps: { messageClient: MessageClientInternals } }).deps.messageClient
    const armed = new Set<string>()
    const query = messageClient.query.bind(messageClient)
    messageClient.query = (node, timeoutMs) => {
        if (node.tag !== 'message' || !armed.has(node.attrs.id)) return query(node, timeoutMs)
        return query(rewriteStickerMediatype(node), timeoutMs)
    }
    return (messageId) => {
        armed.add(messageId)
        return () => {
            armed.delete(messageId)
        }
    }
}
