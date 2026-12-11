import { createHash } from 'crypto'
import { StatusCodes } from 'http-status-codes'
import { IAgentflowExecutedData, IReactFlowEdge, IReactFlowNode, IReactFlowObject } from '../Interface'
import { InternalFlowiseError } from '../errors/internalFlowiseError'

/**
 * Execution graph revisions for agentflows.
 *
 * A run reads its graph once, when it starts. A run that pauses for human input
 * is resumed later from whatever graph is saved at that moment, so a draft edit
 * made while the run was paused would silently change the rest of that run.
 * The revision recorded on each executed node lets a resume detect that and stop.
 *
 * Only the parts of the graph that change execution are hashed: node ids, types,
 * parent nodes and node data, plus edge endpoints, handles and the human-input flag.
 * Canvas position, selection, size, edge colours and viewport are left out so panning or tidying the canvas does
 * not block a paused run. Sticky notes are left out because the engine ignores them.
 *
 * This is an integrity check, not a signature. It is a different digest from the
 * graph-skill export revision, which covers the complete native JSON.
 */

/** Canvas-only nodes. The engine drops them before running, so they need no executor and do not affect a run. */
const IGNORED_NODE_NAMES = new Set(['stickyNoteAgentflow'])

const canonicalJson = (value: unknown, path = '$'): string => {
    if (value === null) return 'null'
    switch (typeof value) {
        case 'string':
        case 'boolean':
            return JSON.stringify(value)
        case 'number':
            if (!Number.isFinite(value)) throw new Error(`Cannot compute graph revision: non-finite number at ${path}`)
            return JSON.stringify(value)
        case 'undefined':
            // Matches JSON.stringify, which drops undefined object members.
            return 'null'
        case 'object': {
            if (Array.isArray(value)) {
                return `[${value.map((item, index) => canonicalJson(item === undefined ? null : item, `${path}[${index}]`)).join(',')}]`
            }
            const record = value as Record<string, unknown>
            const keys = Object.keys(record)
                .filter((key) => record[key] !== undefined)
                .sort()
            return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key], `${path}.${key}`)}`).join(',')}}`
        }
        default:
            throw new Error(`Cannot compute graph revision: unsupported ${typeof value} at ${path}`)
    }
}

/** Node data keys the canvas rewrites without changing what the node does. */
const CANVAS_ONLY_DATA_KEYS = new Set(['selected'])

const executableNode = (node: IReactFlowNode) => ({
    id: node.id,
    type: node.type,
    parentNode: node.parentNode,
    data: Object.fromEntries(Object.entries(node.data ?? {}).filter(([key]) => !CANVAS_ONLY_DATA_KEYS.has(key)))
})

const executableEdge = (edge: IReactFlowEdge) => ({
    source: edge.source,
    sourceHandle: edge.sourceHandle,
    target: edge.target,
    targetHandle: edge.targetHandle,
    type: edge.type,
    // Edge colours are display-only; the human-input flag changes routing.
    isHumanInput: (edge.data as { isHumanInput?: unknown } | undefined)?.isHumanInput
})

/**
 * Returns `sha256:<hex>` over the executable part of an agentflow graph.
 * Node and edge order is normalised by id, so reordering the saved arrays
 * does not change the revision.
 */
export const computeAgentflowRevision = (flowData: string | IReactFlowObject): string => {
    const parsed: IReactFlowObject = typeof flowData === 'string' ? JSON.parse(flowData) : flowData
    const nodes = (parsed.nodes || [])
        .filter((node) => !IGNORED_NODE_NAMES.has(node.data?.name))
        .map(executableNode)
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const nodeIds = new Set(nodes.map((node) => node.id))
    const edges = (parsed.edges || [])
        .filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target))
        .map(executableEdge)
        .sort((a, b) => {
            const left = canonicalJson(a)
            const right = canonicalJson(b)
            return left < right ? -1 : left > right ? 1 : 0
        })
    const digest = createHash('sha256').update(canonicalJson({ nodes, edges }), 'utf8').digest('hex')
    return `sha256:${digest}`
}

/** Lists node names in the graph that have no registered executor. */
export const findMissingExecutors = (nodes: IReactFlowNode[], componentNodes: Record<string, unknown>): string[] => {
    const missing = new Set<string>()
    for (const node of nodes) {
        const name = node.data?.name
        if (IGNORED_NODE_NAMES.has(name)) continue
        if (!name || !componentNodes[name]) missing.add(name || `(unnamed node ${node.id})`)
    }
    return [...missing].sort()
}

/**
 * Rejects a graph before any execution record is created or any node runs,
 * instead of failing partway through when the engine reaches the missing node.
 */
export const assertExecutorsAvailable = (nodes: IReactFlowNode[], componentNodes: Record<string, unknown>): void => {
    const missing = findMissingExecutors(nodes, componentNodes)
    if (missing.length) {
        throw new InternalFlowiseError(
            StatusCodes.BAD_REQUEST,
            `This flow uses node types with no executor on this server: ${missing.join(', ')}. ` +
                `Nothing was run. Install or enable those nodes, or remove them from the flow.`
        )
    }
}

/** Records the graph revision on every executed node that does not have one yet. */
export const stampGraphRevision = (executedData: IAgentflowExecutedData[], revision: string): IAgentflowExecutedData[] =>
    executedData.map((item) => (item.graphRevision ? item : { ...item, graphRevision: revision }))

/**
 * Stops a resume when the saved graph changed since the paused run started.
 * Executions recorded before revisions existed carry none and are allowed,
 * so existing paused runs keep working after an upgrade.
 */
export const assertResumeMatchesRevision = (executedData: IAgentflowExecutedData[], currentRevision: string, executionId: string): void => {
    const recorded = new Set(executedData.map((item) => item.graphRevision).filter((value): value is string => !!value))
    if (!recorded.size) return
    if (recorded.size > 1 || !recorded.has(currentRevision)) {
        throw new InternalFlowiseError(
            StatusCodes.CONFLICT,
            `Cannot resume execution ${executionId}: the flow was edited after this run started. ` +
                `The run used ${[...recorded].join(', ')} and the saved flow is now ${currentRevision}. ` +
                `Start a new run to use the edited flow.`
        )
    }
}
