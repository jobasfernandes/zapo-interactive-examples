import { createHash } from 'node:crypto'

import { describe, expect, it, vi } from 'vitest'
import type { WaClient } from 'zapo-js'

import type { StanzaNode } from '../src/lib/native-flow-name.js'
import { installSoundStickerStanza, rewriteStickerMediatype, withSoundExif } from '../src/lib/sound-sticker.js'

type Chunk = { id: string; payload: Buffer }

const AUDIO = Buffer.from('OggS fake sound')
const bytes = new Uint8Array([1, 2, 3])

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

function encNodes(node: StanzaNode): StanzaNode[] {
    if (node.tag === 'enc') return [node]
    return Array.isArray(node.content) ? (node.content as StanzaNode[]).flatMap(encNodes) : []
}

function messageStanza(id: string): StanzaNode {
    return {
        tag: 'message',
        attrs: { id, to: '222222222222222@lid', type: 'media' },
        content: [
            {
                tag: 'participants',
                attrs: {},
                content: [
                    { tag: 'to', attrs: { jid: '222222222222222@lid' }, content: [{ tag: 'enc', attrs: { v: '2', type: 'pkmsg' }, content: bytes }] },
                    { tag: 'to', attrs: { jid: '333333333333333@lid' }, content: [{ tag: 'enc', attrs: { v: '2', type: 'msg' }, content: bytes }] }
                ]
            },
            { tag: 'device-identity', attrs: {} }
        ]
    }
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

describe('rewriteStickerMediatype', () => {
    it('sets mediatype="sticker" on every nested enc node and leaves the rest alone', () => {
        const input = messageStanza('A')
        const before = JSON.stringify(input)

        const output = rewriteStickerMediatype(input)

        expect(encNodes(output).map((node) => node.attrs)).toEqual([
            { v: '2', type: 'pkmsg', mediatype: 'sticker' },
            { v: '2', type: 'msg', mediatype: 'sticker' }
        ])
        expect(output.attrs).toEqual(input.attrs)
        expect(encNodes(output)[0].content).toBe(bytes)
        expect(JSON.stringify(input)).toBe(before)
    })
})

describe('installSoundStickerStanza', () => {
    function setup() {
        const query = vi.fn(async (node: StanzaNode) => node)
        const client = { deps: { messageClient: { query } } } as unknown as WaClient
        const arm = installSoundStickerStanza(client)
        const messageClient = (client as unknown as { deps: { messageClient: { query: (n: StanzaNode, t: number) => Promise<StanzaNode> } } }).deps.messageClient
        return { query, arm, send: (node: StanzaNode) => messageClient.query(node, 1000) }
    }

    it('rewrites every attempt at the armed message until it is disarmed, and nothing else', async () => {
        const { query, arm, send } = setup()
        const iq: StanzaNode = { tag: 'iq', attrs: { id: 'A' }, content: [{ tag: 'enc', attrs: { v: '2' }, content: bytes }] }
        const disarm = arm('A')

        await send(messageStanza('A'))
        await send(messageStanza('A'))
        await send(messageStanza('B'))
        await send(iq)
        disarm()
        await send(messageStanza('A'))

        const sent = query.mock.calls.map(([node]) => node)
        expect(encNodes(sent[0]).every((node) => node.attrs.mediatype === 'sticker')).toBe(true)
        expect(encNodes(sent[1]).every((node) => node.attrs.mediatype === 'sticker')).toBe(true)
        expect(encNodes(sent[2]).some((node) => 'mediatype' in node.attrs)).toBe(false)
        expect(sent[3]).toBe(iq)
        expect(encNodes(sent[4]).some((node) => 'mediatype' in node.attrs)).toBe(false)
    })
})
