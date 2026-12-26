import { describe, expect, it } from 'vitest'
import { emptyFlowchartDocument } from '../schema'
import { exportFigmaSvg, listFigmaLayerNames } from './figmaSvg'

describe('Figma SVG layers', () => {
    it('names layers for a two-node flowchart', () => {
        const document = {
            ...emptyFlowchartDocument(),
            dsl: 'flowchart TD\n  A[Start] --> B[End]',
            nodes: [
                { id: 'A', type: 'flowchart', position: { x: 40, y: 40 }, data: { label: 'Start', shape: 'rect' } },
                { id: 'B', type: 'flowchart', position: { x: 40, y: 160 }, data: { label: 'End', shape: 'rect' } }
            ],
            edges: [{ id: 'e-A-B', source: 'A', target: 'B' }]
        }
        const svg = exportFigmaSvg(document)
        const layers = listFigmaLayerNames(svg)
        expect(layers).toEqual(expect.arrayContaining(['Background', 'Edges', 'Nodes', 'node-A', 'node-B', 'edge-A-B']))
        expect(svg).toContain('data-name="node-A"')
        expect(svg).toContain('data-name="node-B"')
        expect(svg).not.toContain('api.figma.com')
    })

    it('wraps long node labels into tspans matching the 240px width cap and expanded height', () => {
        const document = {
            ...emptyFlowchartDocument(),
            nodes: [
                {
                    id: 'Long',
                    type: 'flowchart',
                    position: { x: 40, y: 40 },
                    data: {
                        label: 'This is a much longer flowchart node label that wraps across multiple lines inside the capped width',
                        shape: 'rect'
                    }
                }
            ],
            edges: []
        }
        const svg = exportFigmaSvg(document)
        expect(svg).toContain('width="240"')
        const heightMatch = /<g id="node-Long"[^>]*><rect [^>]*height="(\d+)"/.exec(svg)
        expect(Number(heightMatch?.[1])).toBeGreaterThan(48)
        expect((svg.match(/<tspan /g) ?? []).length).toBeGreaterThan(1)
    })
})
