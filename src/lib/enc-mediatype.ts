import type { WaClient } from 'zapo-js'

import type { MessageClientInternals, StanzaNode } from './native-flow-name.js'

/**
 * zapo names the media type on `<enc>` only for the envelopes it knows (`unwrapMessage`). For the others it
 * leaves it out, and the message does not show (a sound sticker, docs/gotchas.md #24) or reaches nobody (a
 * scheduled photo or video, #26). These put it there on the way out.
 */
export function rewriteEncMediatype(node: StanzaNode, mediatype: string): StanzaNode {
    if (node.tag === 'enc') return { ...node, attrs: { ...node.attrs, mediatype } }
    if (!Array.isArray(node.content)) return node
    return { ...node, content: (node.content as StanzaNode[]).map((child) => rewriteEncMediatype(child, mediatype)) }
}

/**
 * Patches the client's outgoing query once. A message id stays armed until the function that arming
 * returns is called: zapo sends the same node again when an attempt fails (up to 3 times), and every
 * attempt needs the fix. Only a `message` stanza with an armed id is rewritten.
 */
export function installEncMediatype(client: WaClient): (messageId: string, mediatype: string) => () => void {
    // `deps` is private in zapo's typings; it is the only seam to the outgoing stanza (same as native-flow-name.ts).
    const messageClient = (client as unknown as { deps: { messageClient: MessageClientInternals } }).deps.messageClient
    const armed = new Map<string, string>()
    const query = messageClient.query.bind(messageClient)
    messageClient.query = (node, timeoutMs) => {
        const mediatype = node.tag === 'message' && node.attrs.id ? armed.get(node.attrs.id) : undefined
        return query(mediatype ? rewriteEncMediatype(node, mediatype) : node, timeoutMs)
    }
    return (messageId, mediatype) => {
        armed.set(messageId, mediatype)
        return () => {
            armed.delete(messageId)
        }
    }
}
