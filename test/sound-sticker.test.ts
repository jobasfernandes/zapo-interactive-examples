import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { withSoundExif } from '../src/lib/sound-sticker.js'

type Chunk = { id: string; payload: Buffer }

const AUDIO = Buffer.from('OggS fake sound')

function riff(chunks: readonly Chunk[]): Buffer {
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

/** Reads the chunks back, honouring the pad byte, and fails if they do not end exactly at the end of the file. */
function chunksOf(webp: Uint8Array): Chunk[] {
    const buffer = Buffer.from(webp)
    const chunks: Chunk[] = []
    let at = 12
    while (at < buffer.length) {
        const size = buffer.readUInt32LE(at + 4)
        chunks.push({ id: buffer.toString('ascii', at, at + 4), payload: buffer.subarray(at + 8, at + 8 + size) })
        at += 8 + size + (size % 2)
    }
    expect(at).toBe(buffer.length)
    return chunks
}

/** An animated WebP the way libwebp writes it: VP8X (animation flag) then frames; one frame payload has an odd length. */
function animatedWebp(): Buffer {
    const vp8x = Buffer.from([0x02, 0, 0, 0, 0xff, 0x01, 0, 0xff, 0x01, 0])
    return riff([
        { id: 'VP8X', payload: vp8x },
        { id: 'ANMF', payload: Buffer.from([1, 2, 3, 4, 5]) }
    ])
}

describe('withSoundExif', () => {
    it('adds an EXIF chunk whose JSON carries the base64 SHA-256 of the sound and flags it in VP8X', () => {
        const chunks = chunksOf(withSoundExif(animatedWebp(), AUDIO))

        expect(chunks.map((chunk) => chunk.id)).toEqual(['VP8X', 'ANMF', 'EXIF'])
        expect(chunks[0].payload[0] & 0x08).toBe(0x08)
        expect(chunks[0].payload[0] & 0x02).toBe(0x02)
        const exif = chunks[2].payload
        expect([...exif.subarray(0, 14)]).toEqual([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00])
        expect([...exif.subarray(18, 22)]).toEqual([0x16, 0, 0, 0])
        const json = exif.subarray(22)
        expect(exif.readUInt32LE(14)).toBe(json.length)
        expect(JSON.parse(json.toString('utf8'))['sound-sha256']).toBe(createHash('sha256').update(AUDIO).digest('base64'))
    })

    it('keeps the RIFF size equal to the file length minus 8, padding odd-sized chunks', () => {
        const out = withSoundExif(animatedWebp(), AUDIO)

        expect(out.readUInt32LE(4)).toBe(out.length - 8)
        expect(out.length % 2).toBe(0)
    })

    it('replaces an EXIF chunk that was already there', () => {
        const other = Buffer.from('another sound')
        const out = withSoundExif(withSoundExif(animatedWebp(), AUDIO), other)

        const exifs = chunksOf(out).filter((chunk) => chunk.id === 'EXIF')
        expect(exifs).toHaveLength(1)
        expect(JSON.parse(exifs[0].payload.subarray(22).toString('utf8'))['sound-sha256']).toBe(
            createHash('sha256').update(other).digest('base64')
        )
    })

    it('refuses a WebP with no VP8X chunk', () => {
        const plain = riff([{ id: 'VP8 ', payload: Buffer.from([1, 2, 3, 4]) }])

        expect(() => withSoundExif(plain, AUDIO)).toThrow(/VP8X/)
    })
})
