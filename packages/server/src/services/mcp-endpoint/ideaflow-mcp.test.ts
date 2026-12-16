const VALID_FLOW_ID = '11111111-1111-4111-8111-111111111111'
const VALID_DIAGRAM_ID = '22222222-2222-4222-8222-222222222222'
const VALID_SCHED_ID = '44444444-4444-4444-8444-444444444444'
const VALID_WS_ID = '55555555-5555-4555-8555-555555555555'

jest.mock('uuid', () => ({
    v4: () => '33333333-3333-4333-8333-333333333333',
    validate: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
}))

const mockChatflowRepo = {
    find: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn((x: any) => ({ id: VALID_FLOW_ID, ...x })),
    save: jest.fn(async (x: any) => x)
}

const mockScheduleRepo = {
    find: jest.fn(),
    findOne: jest.fn(),
    // TypeORM's remove() clears the primary key on the entity it was given.
    remove: jest.fn(async (entity: any) => {
        delete entity.id
        return entity
    })
}

const mockWorkspaceRepo = {
    find: jest.fn(),
    findOne: jest.fn()
}

jest.mock('../../utils/getRunningExpressApp', () => ({
    getRunningExpressApp: () => ({
        AppDataSource: {
            getRepository: (entity: any) => {
                if (entity?.name === 'ScheduleRecord') return mockScheduleRepo
                if (entity?.name === 'Workspace') return mockWorkspaceRepo
                return mockChatflowRepo
            }
        }
    })
}))

const mockUtilBuildChatflow = jest.fn()
jest.mock('../../utils/buildChatflow', () => ({
    utilBuildChatflow: (...args: any[]) => mockUtilBuildChatflow(...args)
}))

jest.mock('../../utils/mockRequest', () => ({
    createMockRequest: (x: any) => x
}))

jest.mock('../../utils/logger', () => ({
    __esModule: true,
    default: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
}))

const mockCreateOrUpdateSchedule = jest.fn()
const mockValidateCronExpression = jest.fn()

jest.mock('../schedule', () => ({
    __esModule: true,
    validateCronExpression: (...args: any[]) => mockValidateCronExpression(...args),
    default: {
        createOrUpdateSchedule: (...args: any[]) => mockCreateOrUpdateSchedule(...args)
    }
}))

const mockSyncAgentflowSchedule = jest.fn()
jest.mock('../schedule/agentflowScheduleSync', () => ({
    __esModule: true,
    findAgentflowStartNode: (graph: any) => (graph?.nodes || []).find((node: any) => node?.data?.name === 'startAgentflow'),
    syncAgentflowSchedule: (...args: any[]) => mockSyncAgentflowSchedule(...args)
}))

const startNodeOf = (flowData: string) => JSON.parse(flowData).nodes.find((node: any) => node.data.name === 'startAgentflow')
const agentflowGraph = (inputs: Record<string, unknown>) =>
    JSON.stringify({ nodes: [{ id: 'start-1', data: { name: 'startAgentflow', inputs } }], edges: [] })

const mockOnScheduleChanged = jest.fn().mockResolvedValue(undefined)
jest.mock('../../schedule/ScheduleBeat', () => ({
    ScheduleBeat: {
        getInstance: () => ({
            onScheduleChanged: (...args: any[]) => mockOnScheduleChanged(...args)
        })
    }
}))

const registeredTools = new Map<string, (args: any) => Promise<any>>()
const mockMcpConnect = jest.fn().mockResolvedValue(undefined)
const mockMcpClose = jest.fn().mockResolvedValue(undefined)

jest.mock('@modelcontextprotocol/sdk/server/mcp.js', () => ({
    McpServer: jest.fn().mockImplementation(() => ({
        tool: (name: string, _desc: string, _schema: any, handler: (args: any) => Promise<any>) => {
            registeredTools.set(name, handler)
        },
        connect: mockMcpConnect,
        close: mockMcpClose
    }))
}))

const mockHandleTransportRequest = jest.fn().mockResolvedValue(undefined)
jest.mock('@modelcontextprotocol/sdk/server/streamableHttp.js', () => ({
    StreamableHTTPServerTransport: jest.fn().mockImplementation(() => ({
        handleRequest: mockHandleTransportRequest
    }))
}))

import { Request, Response } from 'express'
import { isWhitelistedApiPath } from '../../utils/apiWhitelist'
import ideaflowMcpService, { formFieldsFromDefaults, normalizeDiagramPayload, verifyUnifiedMcpToken } from './ideaflow-mcp'

const SAMPLE_WHITELIST = ['/api/v1/ping', '/api/v1/mcp/', '/api/v1/prediction/']

describe('IdeaFlow 2.0 Unified MCP Server (D15)', () => {
    const savedEnv = { ...process.env }

    beforeEach(() => {
        jest.clearAllMocks()
        registeredTools.clear()
        process.env.IDEAFLOW_MCP_TOKEN = 'test-ideaflow-mcp-secret'
        mockWorkspaceRepo.findOne.mockResolvedValue({ id: VALID_WS_ID, name: 'Default Workspace' })
        mockWorkspaceRepo.find.mockResolvedValue([{ id: VALID_WS_ID, name: 'Default Workspace' }])
    })

    afterAll(() => {
        process.env = savedEnv
    })

    it('whitelists /api/v1/mcp and /api/v1/mcp/:chatflowId in App.config without matching /api/v1/mcp-server', () => {
        expect(isWhitelistedApiPath('/api/v1/mcp', SAMPLE_WHITELIST)).toBe(true)
        expect(isWhitelistedApiPath(`/api/v1/mcp/${VALID_FLOW_ID}`, SAMPLE_WHITELIST)).toBe(true)
        expect(isWhitelistedApiPath('/api/v1/mcp-server', SAMPLE_WHITELIST)).toBe(false)
        expect(isWhitelistedApiPath(`/api/v1/mcp-server/${VALID_FLOW_ID}`, SAMPLE_WHITELIST)).toBe(false)
    })

    it('verifies IDEAFLOW_MCP_TOKEN in constant time without falling back to FLOWISE_SECRETKEY_OVERWRITE', async () => {
        expect(verifyUnifiedMcpToken('test-ideaflow-mcp-secret')).toBe(true)
        expect(verifyUnifiedMcpToken('wrong-secret')).toBe(false)
        expect(verifyUnifiedMcpToken('')).toBe(false)
        expect(verifyUnifiedMcpToken('master-key', { FLOWISE_SECRETKEY_OVERWRITE: 'master-key' })).toBe(false)

        const req = { body: {} } as Request
        const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), on: jest.fn() }
        await ideaflowMcpService.handleUnifiedMcpRequest('wrong-secret', req, res as Response)
        expect(res.status).toHaveBeenCalledWith(401)
        expect(mockHandleTransportRequest).not.toHaveBeenCalled()
    })

    it('registers all 11 D15 tools (flows, schedules, diagrams) and executes them against services', async () => {
        const req = { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } } as Request
        const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), on: jest.fn() }

        await ideaflowMcpService.handleUnifiedMcpRequest('test-ideaflow-mcp-secret', req, res as Response)
        expect(mockHandleTransportRequest).toHaveBeenCalledTimes(1)
        expect([...registeredTools.keys()]).toEqual([
            'list_flows',
            'get_flow',
            'run_flow',
            'create_flow',
            'edit_flow',
            'list_schedules',
            'schedule_flow',
            'delete_schedule',
            'list_diagrams',
            'get_diagram',
            'edit_diagram'
        ])

        // 1. list_flows filters out DIAGRAM rows by default
        mockChatflowRepo.find.mockResolvedValueOnce([
            { id: VALID_FLOW_ID, name: 'Daily Brief', type: 'AGENTFLOW', deployed: true, workspaceId: VALID_WS_ID },
            { id: VALID_DIAGRAM_ID, name: 'Arch Diagram', type: 'DIAGRAM', deployed: false, workspaceId: VALID_WS_ID }
        ])
        const listed = await registeredTools.get('list_flows')!({})
        expect(JSON.parse(listed.content[0].text).flows).toHaveLength(1)

        // 2. run_flow executes AGENTFLOW and refuses DIAGRAM
        mockChatflowRepo.findOne.mockResolvedValueOnce({ id: VALID_DIAGRAM_ID, type: 'DIAGRAM' })
        const diagramRun = await registeredTools.get('run_flow')!({ id: VALID_DIAGRAM_ID, question: 'hi' })
        expect(diagramRun.isError).toBe(true)

        mockChatflowRepo.findOne.mockResolvedValueOnce({ id: VALID_FLOW_ID, type: 'AGENTFLOW' })
        mockUtilBuildChatflow.mockResolvedValueOnce({ text: 'Agent completed task' })
        const flowRun = await registeredTools.get('run_flow')!({ id: VALID_FLOW_ID, question: 'run brief' })
        expect(flowRun.content[0].text).toBe('Agent completed task')

        // 3. schedule_flow rejects non-AGENTFLOW, resolves real Workspace UUID, accepts string/object defaultForm, and returns flowId
        mockValidateCronExpression.mockReturnValue({ valid: true })
        mockChatflowRepo.findOne.mockResolvedValueOnce({ id: VALID_FLOW_ID, type: 'CHATFLOW', workspaceId: VALID_WS_ID })
        const chatflowSched = await registeredTools.get('schedule_flow')!({ flowId: VALID_FLOW_ID, cronExpression: '0 9 * * *' })
        expect(chatflowSched.isError).toBe(true)
        expect(chatflowSched.content[0].text).toMatch(/Only AGENTFLOW/)

        mockChatflowRepo.findOne.mockResolvedValueOnce({
            id: VALID_FLOW_ID,
            type: 'AGENTFLOW',
            workspaceId: undefined,
            flowData: agentflowGraph({ startInputType: 'chatInput' })
        })
        mockSyncAgentflowSchedule.mockResolvedValueOnce({
            id: VALID_SCHED_ID,
            targetId: VALID_FLOW_ID,
            cronExpression: '0 9 * * *',
            timezone: 'UTC',
            enabled: true,
            workspaceId: VALID_WS_ID
        })
        const goodSched = await registeredTools.get('schedule_flow')!({
            flowId: VALID_FLOW_ID,
            cronExpression: '0 9 * * *',
            defaultForm: '{"topic":"PRs"}'
        })
        expect(goodSched.isError).toBeUndefined()
        const schedPayload = JSON.parse(goodSched.content[0].text)
        expect(schedPayload).toMatchObject({ id: VALID_SCHED_ID, flowId: VALID_FLOW_ID, workspaceId: VALID_WS_ID })
        // The schedule is written into the Start node, so a later save in the editor keeps it.
        const [scheduledFlow, scheduledWorkspaceId, scheduleOptions] = mockSyncAgentflowSchedule.mock.calls[0]
        expect(scheduledWorkspaceId).toBe(VALID_WS_ID)
        expect(scheduleOptions).toEqual({ enabled: true })
        expect(startNodeOf(scheduledFlow.flowData).data.inputs).toMatchObject({
            startInputType: 'scheduleInput',
            scheduleType: 'cronExpression',
            scheduleCronExpression: '0 9 * * *',
            scheduleTimezone: 'UTC',
            scheduleInputMode: 'form',
            scheduleFormDefaults: '{"topic":"PRs"}',
            // The flow declared no form fields, so one is declared per default. Without it the schedule cannot be enabled.
            scheduleFormInputTypes: [{ type: 'string', label: 'topic', name: 'topic' }]
        })
        expect(mockChatflowRepo.save).toHaveBeenCalledWith(scheduledFlow)

        // 4. list_schedules validates flowId UUID and maps targetId -> flowId
        expect((await registeredTools.get('list_schedules')!({ flowId: 'not-a-uuid' })).isError).toBe(true)
        mockScheduleRepo.find.mockResolvedValueOnce([
            { id: VALID_SCHED_ID, targetId: VALID_FLOW_ID, cronExpression: '0 9 * * *', enabled: true, workspaceId: VALID_WS_ID }
        ])
        const listedScheds = JSON.parse((await registeredTools.get('list_schedules')!({})).content[0].text)
        expect(listedScheds.schedules[0]).toMatchObject({ id: VALID_SCHED_ID, flowId: VALID_FLOW_ID })

        // 5. delete_schedule supports deleting by schedule id (Wave B1 wire contract) or flowId
        mockScheduleRepo.findOne.mockResolvedValueOnce({ id: VALID_SCHED_ID, targetId: VALID_FLOW_ID, workspaceId: VALID_WS_ID })
        mockChatflowRepo.findOne.mockResolvedValueOnce({
            id: VALID_FLOW_ID,
            type: 'AGENTFLOW',
            flowData: agentflowGraph({ startInputType: 'scheduleInput', scheduleCronExpression: '0 9 * * *' })
        })
        mockChatflowRepo.save.mockClear()
        const delById = JSON.parse((await registeredTools.get('delete_schedule')!({ id: VALID_SCHED_ID })).content[0].text)
        expect(delById).toEqual({ id: VALID_SCHED_ID, flowId: VALID_FLOW_ID, deleted: true })
        // The id is read before remove() clears it, so the registered job is really unregistered.
        expect(mockOnScheduleChanged).toHaveBeenCalledWith(VALID_SCHED_ID, 'delete')
        // The Start node leaves schedule input, or the next save in the editor would bring the schedule back.
        expect(startNodeOf(mockChatflowRepo.save.mock.calls[0][0].flowData).data.inputs.startInputType).toBe('chatInput')

        // 6. edit_diagram validates diagram family and normalizes nodes/edges compatibly with @openideas/diagram
        expect(() => normalizeDiagramPayload({ family: 'unknown-family', nodes: [], edges: [] })).toThrow(/Unknown diagram family/)
        const createdDiag = await registeredTools.get('edit_diagram')!({
            name: 'System Map',
            diagram: {
                schema: 'ideaflow-diagram/v1',
                family: 'agent',
                nodes: [{ id: 'n1', position: { x: 10, y: 20 }, data: { label: 'Start', shape: 'rect' } }],
                edges: [{ id: 'e1', source: 'n1', target: 'n1', sourceHandle: 'out-0', targetHandle: 'in-0' }]
            }
        })
        expect(JSON.parse(createdDiag.content[0].text)).toMatchObject({ name: 'System Map', created: true, workspaceId: VALID_WS_ID })
    })

    it('keeps flows runnable and schedules in step with the graph', async () => {
        const req = { body: {} } as Request
        const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), on: jest.fn() }
        await ideaflowMcpService.handleUnifiedMcpRequest('test-ideaflow-mcp-secret', req, res as Response)

        // create_flow without flowData: the starter Start node has an input type, so the flow can run.
        mockChatflowRepo.save.mockClear()
        await registeredTools.get('create_flow')!({ name: 'Fresh flow', workspaceId: VALID_WS_ID })
        expect(startNodeOf(mockChatflowRepo.save.mock.calls[0][0].flowData).data.inputs.startInputType).toBe('chatInput')

        // edit_flow with a new graph on an agentflow syncs its schedule.
        mockSyncAgentflowSchedule.mockClear()
        mockChatflowRepo.findOne.mockResolvedValueOnce({
            id: VALID_FLOW_ID,
            type: 'AGENTFLOW',
            workspaceId: VALID_WS_ID,
            flowData: agentflowGraph({ startInputType: 'scheduleInput', scheduleCronExpression: '0 9 * * *' })
        })
        const newGraph = agentflowGraph({ startInputType: 'chatInput' })
        const edited = await registeredTools.get('edit_flow')!({ id: VALID_FLOW_ID, flowData: newGraph })
        expect(edited.isError).toBeUndefined()
        expect(mockSyncAgentflowSchedule).toHaveBeenCalledTimes(1)
        expect(mockSyncAgentflowSchedule.mock.calls[0][0]).toMatchObject({ id: VALID_FLOW_ID, flowData: newGraph })
        expect(mockSyncAgentflowSchedule.mock.calls[0][1]).toBe(VALID_WS_ID)

        // edit_flow that only renames leaves the schedule alone.
        mockSyncAgentflowSchedule.mockClear()
        mockChatflowRepo.findOne.mockResolvedValueOnce({
            id: VALID_FLOW_ID,
            type: 'AGENTFLOW',
            workspaceId: VALID_WS_ID,
            flowData: newGraph
        })
        await registeredTools.get('edit_flow')!({ id: VALID_FLOW_ID, name: 'Renamed' })
        expect(mockSyncAgentflowSchedule).not.toHaveBeenCalled()

        // schedule_flow on a flow with no Start node is refused and writes nothing.
        mockValidateCronExpression.mockReturnValue({ valid: true })
        mockChatflowRepo.save.mockClear()
        mockChatflowRepo.findOne.mockResolvedValueOnce({
            id: VALID_FLOW_ID,
            type: 'AGENTFLOW',
            workspaceId: VALID_WS_ID,
            flowData: JSON.stringify({ nodes: [], edges: [] })
        })
        const noStart = await registeredTools.get('schedule_flow')!({ flowId: VALID_FLOW_ID, cronExpression: '0 9 * * *' })
        expect(noStart.isError).toBe(true)
        expect(noStart.content[0].text).toMatch(/no Start node/)
        expect(mockChatflowRepo.save).not.toHaveBeenCalled()

        // schedule_flow keeps form fields the flow already declares, and types new ones by their default.
        expect(formFieldsFromDefaults('{"count":3,"dryRun":true,"team":"eng","tags":["a"]}')).toEqual([
            { type: 'number', label: 'count', name: 'count' },
            { type: 'boolean', label: 'dryRun', name: 'dryRun' },
            { type: 'string', label: 'team', name: 'team' },
            { type: 'string', label: 'tags', name: 'tags' }
        ])
        const declaredFields = [{ type: 'options', label: 'Team', name: 'team' }]
        mockSyncAgentflowSchedule.mockClear()
        mockChatflowRepo.findOne.mockResolvedValueOnce({
            id: VALID_FLOW_ID,
            type: 'AGENTFLOW',
            workspaceId: VALID_WS_ID,
            flowData: agentflowGraph({ startInputType: 'chatInput', scheduleFormInputTypes: declaredFields })
        })
        mockSyncAgentflowSchedule.mockResolvedValueOnce({
            id: VALID_SCHED_ID,
            targetId: VALID_FLOW_ID,
            enabled: true,
            workspaceId: VALID_WS_ID
        })
        await registeredTools.get('schedule_flow')!({ flowId: VALID_FLOW_ID, cronExpression: '0 9 * * *', defaultForm: { team: 'eng' } })
        expect(startNodeOf(mockSyncAgentflowSchedule.mock.calls[0][0].flowData).data.inputs.scheduleFormInputTypes).toEqual(declaredFields)

        // schedule_flow says so when the schedule could not be enabled.
        mockSyncAgentflowSchedule.mockClear()
        mockChatflowRepo.findOne.mockResolvedValueOnce({
            id: VALID_FLOW_ID,
            type: 'AGENTFLOW',
            workspaceId: VALID_WS_ID,
            flowData: agentflowGraph({ startInputType: 'chatInput' })
        })
        mockSyncAgentflowSchedule.mockResolvedValueOnce({
            id: VALID_SCHED_ID,
            targetId: VALID_FLOW_ID,
            enabled: false,
            workspaceId: VALID_WS_ID
        })
        const disabled = await registeredTools.get('schedule_flow')!({ flowId: VALID_FLOW_ID, cronExpression: '0 9 * * *' })
        expect(JSON.parse(disabled.content[0].text).warning).toMatch(/left disabled/)
    })
})
