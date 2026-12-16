import { readFileSync } from 'fs'
import path from 'path'
// The engine module pulls in every node package; only the preflight path is exercised here.
// The mock must not be `virtual`: flowise-components resolves in CI, and a virtual mock of a module that
// resolves is registered under a different path and never used.
jest.mock('flowise-components', () => {
    // Every export is a callable stub so module-level setup code can load without node packages.
    const stub: any = new Proxy(function () {}, {
        get: (_target, property) => (property === '__esModule' ? true : property === 'then' ? undefined : stub),
        apply: () => stub,
        construct: () => stub
    })
    return stub
})
jest.mock('./buildChatflow', () => ({}))
// addChatMesage imports the running server (src/index.ts) and with it every route and node package.
jest.mock('./addChatMesage', () => ({ utilAddChatMessage: jest.fn() }))
jest.mock('./logger', () => ({ __esModule: true, default: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } }))

import { executeAgentFlow } from './buildAgentflow'

const translator = readFileSync(path.join(__dirname, '../../marketplaces/agentflowsv2/Translator.json'), 'utf8')

// Any database access fails the test: the preflight must reject before an execution record exists.
const untouchableDataSource = new Proxy(
    {},
    {
        get: (_target, property) => {
            throw new Error(`database was touched: ${String(property)}`)
        }
    }
)

describe('executeAgentFlow executor preflight', () => {
    it('rejects a flow with a missing executor before creating an execution', async () => {
        await expect(
            executeAgentFlow({
                componentNodes: { startAgentflow: {} } as any,
                incomingInput: { question: 'hello' } as any,
                chatflow: { id: 'flow-1', flowData: translator } as any,
                chatId: 'chat-1',
                appDataSource: untouchableDataSource as any,
                telemetry: {} as any,
                usageCacheManager: {} as any,
                cachePool: {} as any,
                sseStreamer: undefined as any,
                baseURL: '',
                isInternal: true,
                uploadedFilesContent: '',
                fileUploads: [],
                orgId: 'org',
                workspaceId: 'ws',
                subscriptionId: 'sub',
                productId: 'prod'
            } as any)
        ).rejects.toThrow(/no executor on this server: llmAgentflow\. Nothing was run/)
    })
})
