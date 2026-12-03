import { describe, expect, it, vi } from 'vitest'
import type { WaClient } from 'zapo-js'

import { installEncMediatype, rewriteEncMediatype } from '../src/lib/enc-mediatype.js'
import type { StanzaNode } from '../src/lib/native-flow-name.js'

const bytes = new Uint8Array([1, 2, 3])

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

describe('rewriteEncMediatype', () => {
    it('sets the media type on every nested enc node and leaves the rest alone', () => {
        const input = messageStanza('A')
        const before = JSON.stringify(input)

        const output = rewriteEncMediatype(input, 'sticker')

        expect(encNodes(output).map((node) => node.attrs)).toEqual([
            { v: '2', type: 'pkmsg', mediatype: 'sticker' },
            { v: '2', type: 'msg', mediatype: 'sticker' }
        ])
        expect(output.attrs).toEqual(input.attrs)
        expect(encNodes(output)[0].content).toBe(bytes)
        expect(JSON.stringify(input)).toBe(before)
    })
})

describe('installEncMediatype', () => {
    function setup() {
        const query = vi.fn(async (node: StanzaNode) => node)
        const client = { deps: { messageClient: { query } } } as unknown as WaClient
        const arm = installEncMediatype(client)
        const messageClient = (client as unknown as { deps: { messageClient: { query: (n: StanzaNode, t: number) => Promise<StanzaNode> } } }).deps.messageClient
        return { query, arm, send: (node: StanzaNode) => messageClient.query(node, 1000) }
    }

    it('rewrites every attempt at the armed message until it is disarmed, and nothing else', async () => {
        const { query, arm, send } = setup()
        const iq: StanzaNode = { tag: 'iq', attrs: { id: 'A' }, content: [{ tag: 'enc', attrs: { v: '2' }, content: bytes }] }
        const disarm = arm('A', 'sticker')

        await send(messageStanza('A'))
        await send(messageStanza('A'))
        await send(messageStanza('B'))
        await send(iq)
        disarm()
        await send(messageStanza('A'))
        arm('C', 'image')
        await send(messageStanza('C'))

        const sent = query.mock.calls.map(([node]) => node)
        expect(encNodes(sent[0]).every((node) => node.attrs.mediatype === 'sticker')).toBe(true)
        expect(encNodes(sent[1]).every((node) => node.attrs.mediatype === 'sticker')).toBe(true)
        expect(encNodes(sent[2]).some((node) => 'mediatype' in node.attrs)).toBe(false)
        expect(sent[3]).toBe(iq)
        expect(encNodes(sent[4]).some((node) => 'mediatype' in node.attrs)).toBe(false)
        expect(encNodes(sent[5]).every((node) => node.attrs.mediatype === 'image')).toBe(true)
    })
})
