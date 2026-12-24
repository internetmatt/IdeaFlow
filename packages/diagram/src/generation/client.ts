import { applyGeneratedCompletion } from '../document'
import type { DiagramDocument, DiagramNode } from '../schema'
import type { FlowDirection } from '../mermaid/flowchart'
import { readDirection } from '../mermaid/flowchart'

export const DEFAULT_GATEWAY_BASE = '/api/v1/diagram-inference'

export type GatewayConfig = {
    /** Authenticated IdeaFlow proxy for the current diagram ID. No operator credentials. */
    baseUrl?: string
}

export type GatewayModel = { id: string }

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

const SYSTEM_PROMPT = 'Return only a Mermaid flowchart. No prose. Use a flowchart TD (or LR) header and node edges.'

export function resolveGatewayConfig(overrides: GatewayConfig = {}): GatewayConfig {
    return { baseUrl: overrides.baseUrl || DEFAULT_GATEWAY_BASE }
}

export async function listModels(config: GatewayConfig, fetchImpl: FetchLike = fetch): Promise<GatewayModel[]> {
    const resolved = resolveGatewayConfig(config)
    assertGatewayBase(resolved.baseUrl || DEFAULT_GATEWAY_BASE)
    let response: Response
    try {
        response = await fetchImpl(endpoint(resolved.baseUrl || DEFAULT_GATEWAY_BASE, '/models'), {
            method: 'GET',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json', 'x-request-from': 'internal' }
        })
    } catch (error) {
        throw new Error(formatGatewayNetworkError(error))
    }
    await assertOk(response)
    const body = (await response.json()) as { data?: Array<{ id?: string }> }
    return (body.data ?? []).flatMap((model) => (model.id ? [{ id: String(model.id) }] : []))
}

export async function completeChat(
    config: GatewayConfig,
    input: { model: string; prompt: string },
    fetchImpl: FetchLike = fetch
): Promise<string> {
    const resolved = resolveGatewayConfig(config)
    const base = resolved.baseUrl || DEFAULT_GATEWAY_BASE
    assertGatewayBase(base)
    let response: Response
    try {
        response = await fetchImpl(endpoint(base, '/chat/completions'), {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json', 'x-request-from': 'internal' },
            body: JSON.stringify({
                model: input.model,
                temperature: 0,
                messages: [
                    { role: 'system', content: SYSTEM_PROMPT },
                    { role: 'user', content: input.prompt }
                ]
            })
        })
    } catch (error) {
        throw new Error(formatGatewayNetworkError(error))
    }
    await assertOk(response)
    const body = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> }
    const content = body.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) throw new Error('Gateway returned an empty completion')
    return content
}

export async function generateDiagram(options: {
    current: DiagramDocument
    prompt: string
    model: string
    gateway?: GatewayConfig
    fetchImpl?: FetchLike
    layout?: (nodes: DiagramNode[], edges: DiagramDocument['edges'], direction: FlowDirection) => Promise<DiagramNode[]>
}): Promise<{ document: DiagramDocument; error: string | null }> {
    const content = await completeChat(
        options.gateway ?? resolveGatewayConfig(),
        { model: options.model, prompt: options.prompt },
        options.fetchImpl
    )
    const applied = applyGeneratedCompletion(options.current, content)
    if (applied.error) return { document: options.current, error: applied.error }
    if (!options.layout) return applied
    try {
        const direction = readDirection(applied.document.dsl)
        const nodes = await options.layout(applied.document.nodes, applied.document.edges, direction)
        return { document: { ...applied.document, nodes }, error: null }
    } catch {
        return applied
    }
}

export function assertGatewayBase(base: string): void {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost'
    const url = new URL(base, origin)
    if (
        !['http:', 'https:'].includes(url.protocol) ||
        base.startsWith('//') ||
        url.username ||
        url.password ||
        !/^\/api\/v1\/diagram-inference\/[^/]+\/?$/.test(url.pathname) ||
        url.search ||
        url.hash
    ) {
        throw new Error('Generation requires the authenticated IdeaFlow diagram inference proxy')
    }
}

function endpoint(base: string, path: string): string {
    return `${base.replace(/\/+$/, '')}${path}`
}

export function formatGatewayError(status: number, detail = ''): string {
    const reason = extractErrorMessage(detail)
    if (status === 401 || status === 403) {
        return `Inference gateway authentication failed (HTTP ${status}). Check the operator API key configured for this host.${reason ? ` (${reason})` : ''}`
    }
    if (status === 404) {
        return `Inference gateway endpoint not found (HTTP 404).${reason ? ` (${reason})` : ''}`
    }
    if (status >= 500) {
        return `Inference gateway is unavailable (HTTP ${status}).${reason ? ` ${reason}` : ' Try again when the upstream model host is online.'}`
    }
    return `Inference gateway request failed (HTTP ${status}).${reason ? ` ${reason}` : ''}`
}

export function formatGatewayNetworkError(error: unknown): string {
    const raw = error instanceof Error ? error.message : String(error)
    if (/failed to fetch|networkerror|load failed|econnrefused|enotfound|fetch failed/i.test(raw)) {
        return 'Unable to reach the inference gateway. Ensure the gateway service is running and accessible.'
    }
    return `Inference gateway connection failed: ${raw}`
}

function extractErrorMessage(detail: string): string {
    const trimmed = detail.trim()
    if (!trimmed) return ''
    try {
        const parsed = JSON.parse(trimmed) as { error?: { message?: unknown } | string; message?: unknown }
        const msg =
            typeof parsed?.error === 'string'
                ? parsed.error
                : typeof parsed?.error?.message === 'string'
                ? parsed.error.message
                : typeof parsed?.message === 'string'
                ? parsed.message
                : ''
        return msg.trim().slice(0, 180)
    } catch {
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) return ''
        return trimmed.replace(/\s+/g, ' ').slice(0, 180)
    }
}

async function assertOk(response: Response): Promise<void> {
    if (response.ok) return
    const detail = await response.text().catch(() => '')
    throw new Error(formatGatewayError(response.status, detail))
}
