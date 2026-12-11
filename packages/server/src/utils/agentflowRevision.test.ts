import { readFileSync } from 'fs'
import path from 'path'
import { IAgentflowExecutedData } from '../Interface'
import {
    assertExecutorsAvailable,
    assertResumeMatchesRevision,
    computeAgentflowRevision,
    findMissingExecutors,
    stampGraphRevision
} from './agentflowRevision'

const translatorPath = path.join(__dirname, '../../marketplaces/agentflowsv2/Translator.json')
// Typed loosely: tests reach into node payloads that INodeData does not declare.
const loadTranslator = (): any => JSON.parse(readFileSync(translatorPath, 'utf8'))

const executed = (nodeId: string, graphRevision?: string): IAgentflowExecutedData => ({
    nodeId,
    nodeLabel: nodeId,
    data: {} as any,
    previousNodeIds: [],
    status: 'FINISHED',
    ...(graphRevision ? { graphRevision } : {})
})

describe('computeAgentflowRevision', () => {
    it('is a stable sha256 over the saved string or parsed object', () => {
        const raw = readFileSync(translatorPath, 'utf8')
        const revision = computeAgentflowRevision(raw)
        expect(revision).toMatch(/^sha256:[0-9a-f]{64}$/)
        expect(computeAgentflowRevision(JSON.parse(raw))).toBe(revision)
    })

    it('ignores canvas-only changes', () => {
        const base = loadTranslator()
        const revision = computeAgentflowRevision(base)

        const moved = loadTranslator()
        moved.nodes[0].position = { x: 999, y: -42 }
        moved.nodes[0].positionAbsolute = { x: 999, y: -42 }
        moved.nodes[0].selected = true
        ;(moved.nodes[0].data as any).selected = true
        moved.nodes[0].width = 1
        moved.viewport = { x: 5, y: 6, zoom: 2 }
        ;(moved.edges[0].data as any).sourceColor = '#000000'
        moved.nodes.reverse()
        moved.edges.reverse()
        moved.nodes.push({ id: 'stickyNoteAgentflow_9', data: { name: 'stickyNoteAgentflow', inputs: { note: 'hi' } } } as any)

        expect(computeAgentflowRevision(moved)).toBe(revision)
    })

    it('changes when a draft edit changes what runs', () => {
        const base = loadTranslator()
        const revision = computeAgentflowRevision(base)

        const promptEdit = loadTranslator()
        const llm = promptEdit.nodes.find((node: any) => node.data.name === 'llmAgentflow')!
        llm.data.inputs = { ...llm.data.inputs, llmMessages: [{ role: 'system', content: 'Translate to French' }] }
        expect(computeAgentflowRevision(promptEdit)).not.toBe(revision)

        const rewired = loadTranslator()
        rewired.edges[0].targetHandle = 'somewhere-else'
        expect(computeAgentflowRevision(rewired)).not.toBe(revision)

        const humanInputEdge = loadTranslator()
        ;(humanInputEdge.edges[0].data as any).isHumanInput = true
        expect(computeAgentflowRevision(humanInputEdge)).not.toBe(revision)

        const versionBump = loadTranslator()
        versionBump.nodes[0].data.version = 99
        expect(computeAgentflowRevision(versionBump)).not.toBe(revision)
    })

    it('rejects values JSON cannot store instead of dropping them', () => {
        const bad = loadTranslator()
        bad.nodes[0].data.inputs = { ...bad.nodes[0].data.inputs, broken: Number.NaN }
        expect(() => computeAgentflowRevision(bad)).toThrow(/non-finite number/)
    })
})

describe('executor preflight', () => {
    const componentNodes = { startAgentflow: {}, llmAgentflow: {} }

    it('passes when every node type has an executor', () => {
        const { nodes } = loadTranslator()
        expect(findMissingExecutors(nodes, componentNodes)).toEqual([])
        expect(() => assertExecutorsAvailable(nodes, componentNodes)).not.toThrow()
    })

    it('rejects unknown node types before anything runs and names them', () => {
        const { nodes } = loadTranslator()
        nodes.push({ id: 'x_0', data: { name: 'imaginaryAgentflow' } } as any)
        nodes.push({ id: 'x_1', data: { name: 'imaginaryAgentflow' } } as any)
        nodes.push({ id: 'y_0', data: {} } as any)
        expect(findMissingExecutors(nodes, componentNodes)).toEqual(['(unnamed node y_0)', 'imaginaryAgentflow'])
        expect(() => assertExecutorsAvailable(nodes, componentNodes)).toThrow(
            /no executor on this server: .*imaginaryAgentflow.*Nothing was run/
        )
    })

    it('does not require an executor for sticky notes', () => {
        const nodes = [{ id: 's', data: { name: 'stickyNoteAgentflow' } } as any]
        expect(findMissingExecutors(nodes, {})).toEqual([])
    })
})

describe('resume isolation', () => {
    const original = computeAgentflowRevision(loadTranslator())
    const edited = (() => {
        const flow = loadTranslator()
        flow.nodes[1].data.inputs = { ...flow.nodes[1].data.inputs, llmMessages: [] }
        return computeAgentflowRevision(flow)
    })()

    it('stamps only entries that have no revision yet', () => {
        const stamped = stampGraphRevision([executed('a'), executed('b', 'sha256:older')], original)
        expect(stamped.map((item) => item.graphRevision)).toEqual([original, 'sha256:older'])
    })

    it('does not mutate the run history it is given', () => {
        const history = [executed('a')]
        stampGraphRevision(history, original)
        expect(history[0].graphRevision).toBeUndefined()
    })

    it('allows resuming a paused run when the saved flow is unchanged', () => {
        const paused = stampGraphRevision([executed('start'), executed('human')], original)
        expect(() => assertResumeMatchesRevision(paused, original, 'exec-1')).not.toThrow()
    })

    it('refuses to resume a paused run after a draft edit', () => {
        const paused = stampGraphRevision([executed('start'), executed('human')], original)
        expect(() => assertResumeMatchesRevision(paused, edited, 'exec-1')).toThrow(/flow was edited after this run started/)
    })

    it('refuses a history that already mixes revisions', () => {
        const mixed = [executed('start', original), executed('human', edited)]
        expect(() => assertResumeMatchesRevision(mixed, original, 'exec-1')).toThrow(/edited after this run started/)
    })

    it('keeps resuming runs recorded before revisions existed', () => {
        expect(() => assertResumeMatchesRevision([executed('start'), executed('human')], edited, 'exec-legacy')).not.toThrow()
    })
})
