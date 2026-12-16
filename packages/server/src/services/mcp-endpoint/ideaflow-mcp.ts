import crypto from 'crypto'
import { Request, Response } from 'express'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod/v3'
import { v4 as uuidv4, validate as isValidUUID } from 'uuid'
import { ChatFlow, EnumChatflowType } from '../../database/entities/ChatFlow'
import { ScheduleRecord, ScheduleTriggerType } from '../../database/entities/ScheduleRecord'
import { Workspace, WorkspaceName } from '../../enterprise/database/entities/workspace.entity'
import { ChatType, ScheduleInputMode } from '../../Interface'
import { getErrorMessage } from '../../errors/utils'
import { getRunningExpressApp } from '../../utils/getRunningExpressApp'
import { utilBuildChatflow } from '../../utils/buildChatflow'
import { createMockRequest } from '../../utils/mockRequest'
import logger from '../../utils/logger'
import { validateCronExpression } from '../schedule'
import { findAgentflowStartNode, syncAgentflowSchedule } from '../schedule/agentflowScheduleSync'
import { ScheduleBeat } from '../../schedule/ScheduleBeat'

const FLOW_TYPES = ['CHATFLOW', 'AGENTFLOW', 'MULTIAGENT', 'ASSISTANT'] as const
type NonDiagramFlowType = (typeof FLOW_TYPES)[number]

const EMPTY_CHATFLOW_GRAPH = {
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 }
}

const STARTER_AGENTFLOW_GRAPH = {
    nodes: [
        {
            id: 'starter',
            type: 'agentFlow',
            position: { x: 100, y: 100 },
            data: {
                id: 'starter',
                label: 'Start',
                name: 'startAgentflow',
                type: 'Start',
                // A Start node with no input type cannot run: executeAgentFlow rejects it.
                inputs: { startInputType: 'chatInput' }
            }
        }
    ],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 }
}

const DIAGRAM_FAMILIES = new Set([
    'flowchart',
    'architecture',
    'er',
    'class',
    'sequence',
    'state',
    'mindmap',
    'journey',
    'schematic',
    'agent'
])

export function verifyUnifiedMcpToken(suppliedToken: string, env: NodeJS.ProcessEnv = process.env): boolean {
    const expected = (env.IDEAFLOW_MCP_TOKEN || '').trim()
    const supplied = (suppliedToken || '').trim()
    if (!expected || !supplied) return false
    const left = crypto.createHash('sha256').update(supplied).digest()
    const right = crypto.createHash('sha256').update(expected).digest()
    return crypto.timingSafeEqual(left, right)
}

function jsonText(payload: unknown): { content: { type: 'text'; text: string }[] } {
    return {
        content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }]
    }
}

function errorText(message: string): { content: { type: 'text'; text: string }[]; isError: true } {
    return {
        content: [{ type: 'text' as const, text: message }],
        isError: true
    }
}

function normalizeJsonDocument(raw: string | Record<string, unknown> | undefined, fallback: Record<string, unknown>): string {
    if (raw === undefined) return JSON.stringify(fallback)
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('JSON document must be an object')
    }
    return JSON.stringify(parsed)
}

export function normalizeDiagramPayload(raw: string | Record<string, unknown>): string {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Diagram document must be a JSON object')
    }
    const doc = parsed as Record<string, unknown>
    if (doc.schema !== undefined && doc.schema !== 'ideaflow-diagram/v1') {
        throw new Error(`Unsupported diagram schema: ${String(doc.schema)}`)
    }
    if (doc.family !== undefined && (typeof doc.family !== 'string' || !DIAGRAM_FAMILIES.has(doc.family))) {
        throw new Error(`Unknown diagram family: ${String(doc.family)}`)
    }
    const family = typeof doc.family === 'string' ? doc.family : 'flowchart'
    const vp = (doc.viewport && typeof doc.viewport === 'object' ? doc.viewport : {}) as Record<string, unknown>
    const rawNodes = Array.isArray(doc.nodes) ? doc.nodes : []
    const rawEdges = Array.isArray(doc.edges) ? doc.edges : []

    const nodes = rawNodes.map((entry, index) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new Error(`Invalid diagram node at index ${index}`)
        }
        const n = entry as Record<string, unknown>
        const id = typeof n.id === 'string' && n.id.trim() ? n.id : `node-${index}`
        const pos = (n.position && typeof n.position === 'object' ? n.position : {}) as Record<string, unknown>
        const data = (n.data && typeof n.data === 'object' && !Array.isArray(n.data) ? n.data : {}) as Record<string, unknown>
        return {
            ...n,
            id,
            type: typeof n.type === 'string' && n.type ? n.type : family,
            position: {
                x: typeof pos.x === 'number' && Number.isFinite(pos.x) ? pos.x : 0,
                y: typeof pos.y === 'number' && Number.isFinite(pos.y) ? pos.y : 0
            },
            data: {
                ...data,
                label: typeof data.label === 'string' ? data.label : id,
                shape: typeof data.shape === 'string' ? data.shape : 'rect'
            }
        }
    })

    const edges = rawEdges.map((entry, index) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new Error(`Invalid diagram edge at index ${index}`)
        }
        const e = entry as Record<string, unknown>
        const source = typeof e.source === 'string' ? e.source.trim() : ''
        const target = typeof e.target === 'string' ? e.target.trim() : ''
        if (!source || !target) {
            throw new Error(`Diagram edge at index ${index} requires source and target`)
        }
        return {
            ...e,
            id: typeof e.id === 'string' && e.id.trim() ? e.id : `e-${source}-${target}-${index}`,
            source,
            target
        }
    })

    return JSON.stringify({
        ...doc,
        schema: 'ideaflow-diagram/v1',
        family,
        dsl: typeof doc.dsl === 'string' ? doc.dsl : family === 'flowchart' ? 'flowchart TD\n' : '',
        nodes,
        edges,
        viewport: {
            x: typeof vp.x === 'number' && Number.isFinite(vp.x) ? vp.x : 0,
            y: typeof vp.y === 'number' && Number.isFinite(vp.y) ? vp.y : 0,
            zoom: typeof vp.zoom === 'number' && Number.isFinite(vp.zoom) ? vp.zoom : 1
        }
    })
}

function safeParseJson(raw: string | undefined | null): unknown {
    if (!raw) return null
    try {
        return JSON.parse(raw)
    } catch {
        return raw
    }
}

async function resolveDefaultWorkspaceUuid(
    explicitWorkspaceId?: string,
    flowWorkspaceId?: string,
    requireUuid = false
): Promise<string | undefined> {
    if (explicitWorkspaceId && explicitWorkspaceId.trim()) {
        const trimmed = explicitWorkspaceId.trim()
        if (requireUuid && !isValidUUID(trimmed)) {
            throw new Error(`workspaceId must be a valid Workspace UUID (got "${trimmed}")`)
        }
        return trimmed
    }
    if (flowWorkspaceId && isValidUUID(flowWorkspaceId)) {
        return flowWorkspaceId
    }
    const envId = process.env.FLOWISE_DEFAULT_WORKSPACE_ID?.trim()
    const workspaceRepo = getRunningExpressApp().AppDataSource.getRepository(Workspace)
    if (envId && isValidUUID(envId)) {
        const found = await workspaceRepo.findOne({ where: { id: envId } })
        if (found?.id) return found.id
    }
    const defaultWs = await workspaceRepo.findOne({ where: { name: WorkspaceName.DEFAULT_WORKSPACE } })
    if (defaultWs?.id) return defaultWs.id
    const rows = await workspaceRepo.find({ take: 1, order: { createdDate: 'ASC' } })
    if (rows?.[0]?.id) return rows[0].id
    if (requireUuid) {
        throw new Error('No UUID Workspace exists in IdeaFlow database; supply a valid workspaceId UUID')
    }
    return undefined
}

/**
 * After a schedule is deleted, a Start node still set to schedule input would bring the schedule
 * back on the next save of the flow. Put it back to chat input so the deletion holds.
 */
async function returnStartNodeToChatInput(flowId: string): Promise<void> {
    const flowRepo = getRunningExpressApp().AppDataSource.getRepository(ChatFlow)
    const flow = await flowRepo.findOne({ where: { id: flowId } })
    if (!flow || flow.type !== EnumChatflowType.AGENTFLOW) return
    const graph = safeParseJson(flow.flowData) as { nodes?: unknown } | null
    const startNode = graph && typeof graph === 'object' ? findAgentflowStartNode(graph) : undefined
    const inputs = startNode?.data?.inputs
    if (!inputs || inputs.startInputType !== 'scheduleInput') return
    inputs.startInputType = 'chatInput'
    flow.flowData = JSON.stringify(graph)
    await flowRepo.save(flow)
}

/**
 * Builds Start node form fields (scheduleFormInputTypes) from a defaults object: one field per key,
 * typed by the default's value. Anything that is not a number or boolean is a string field.
 */
export function formFieldsFromDefaults(serializedDefaults: string): { type: string; label: string; name: string }[] {
    const defaults = JSON.parse(serializedDefaults) as Record<string, unknown>
    return Object.keys(defaults).map((key) => {
        const valueType = typeof defaults[key]
        return { type: valueType === 'number' || valueType === 'boolean' ? valueType : 'string', label: key, name: key }
    })
}

export function serializeScheduleRecord(row: Partial<ScheduleRecord> & { id: string; targetId: string }) {
    return {
        id: row.id,
        flowId: row.targetId,
        targetId: row.targetId,
        triggerType: row.triggerType ?? ScheduleTriggerType.AGENTFLOW,
        cronExpression: row.cronExpression ?? '',
        timezone: row.timezone ?? 'UTC',
        enabled: Boolean(row.enabled),
        scheduleInputMode: row.scheduleInputMode ?? 'none',
        defaultInput: row.defaultInput ?? null,
        defaultForm: row.defaultForm ?? null,
        nextRunAt: row.nextRunAt ?? null,
        lastRunAt: row.lastRunAt ?? null,
        workspaceId: row.workspaceId
    }
}

export function registerIdeaFlowUnifiedTools(mcpServer: McpServer, req: Request): void {
    mcpServer.tool(
        'list_flows',
        'List IdeaFlow chatflows and agentflows (excludes diagrams unless type is ALL).',
        {
            type: z.enum(['CHATFLOW', 'AGENTFLOW', 'MULTIAGENT', 'ASSISTANT', 'ALL']).optional(),
            workspaceId: z.string().optional()
        },
        async (args) => {
            try {
                const repo = getRunningExpressApp().AppDataSource.getRepository(ChatFlow)
                const where: Record<string, unknown> = {}
                if (args.workspaceId) where.workspaceId = args.workspaceId
                const rows = await repo.find({ where, order: { updatedDate: 'DESC' } })
                const filtered = rows.filter((row) => {
                    const rowType = row.type || EnumChatflowType.CHATFLOW
                    if (args.type && args.type !== 'ALL') return rowType === args.type
                    return rowType !== EnumChatflowType.DIAGRAM
                })
                return jsonText({
                    flows: filtered.map((row) => ({
                        id: row.id,
                        name: row.name,
                        type: row.type || EnumChatflowType.CHATFLOW,
                        deployed: Boolean(row.deployed),
                        workspaceId: row.workspaceId,
                        updatedDate: row.updatedDate
                    }))
                })
            } catch (error) {
                return errorText(`list_flows failed: ${getErrorMessage(error)}`)
            }
        }
    )

    mcpServer.tool(
        'get_flow',
        'Read one IdeaFlow chatflow or agentflow including its parsed graph.',
        {
            id: z.string().describe('UUID of the flow'),
            workspaceId: z.string().optional()
        },
        async (args) => {
            try {
                if (!isValidUUID(args.id)) return errorText('Invalid flow UUID')
                const repo = getRunningExpressApp().AppDataSource.getRepository(ChatFlow)
                const row = await repo.findOne({
                    where: { id: args.id, ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}) }
                })
                if (!row || row.type === EnumChatflowType.DIAGRAM) return errorText(`Flow ${args.id} not found`)
                return jsonText({
                    id: row.id,
                    name: row.name,
                    type: row.type || EnumChatflowType.CHATFLOW,
                    deployed: Boolean(row.deployed),
                    workspaceId: row.workspaceId,
                    flowData: safeParseJson(row.flowData),
                    updatedDate: row.updatedDate
                })
            } catch (error) {
                return errorText(`get_flow failed: ${getErrorMessage(error)}`)
            }
        }
    )

    mcpServer.tool(
        'run_flow',
        'Execute an IdeaFlow chatflow or agentflow and return its output.',
        {
            id: z.string().describe('UUID of the flow to run'),
            question: z.string().optional(),
            form: z.record(z.unknown()).optional(),
            overrideConfig: z.record(z.unknown()).optional()
        },
        async (args) => {
            try {
                if (!isValidUUID(args.id)) return errorText('Invalid flow UUID')
                const repo = getRunningExpressApp().AppDataSource.getRepository(ChatFlow)
                const row = await repo.findOne({ where: { id: args.id } })
                if (!row || row.type === EnumChatflowType.DIAGRAM) return errorText(`Flow ${args.id} not found`)
                const mockReq = createMockRequest({
                    chatflowId: row.id,
                    body: {
                        ...(args.form ? { form: args.form } : { question: args.question ?? '' }),
                        ...(args.overrideConfig ? { overrideConfig: args.overrideConfig } : {}),
                        chatId: uuidv4()
                    },
                    sourceRequest: req
                })
                const result = await utilBuildChatflow(mockReq, true, ChatType.MCP)
                const text =
                    typeof result === 'string'
                        ? result
                        : typeof result?.text === 'string'
                        ? result.text
                        : JSON.stringify(result?.json ?? result)
                return { content: [{ type: 'text' as const, text }] }
            } catch (error) {
                logger.error(`[IdeaFlow MCP 2.0] run_flow error for ${args.id}: ${getErrorMessage(error)}`)
                return errorText(`run_flow failed: ${getErrorMessage(error)}`)
            }
        }
    )

    mcpServer.tool(
        'create_flow',
        'Create a new IdeaFlow chatflow or agentflow.',
        {
            name: z.string().min(1),
            type: z.enum(FLOW_TYPES).optional(),
            flowData: z.union([z.string(), z.record(z.unknown())]).optional(),
            deployed: z.boolean().optional(),
            workspaceId: z.string().optional()
        },
        async (args) => {
            try {
                const flowType: NonDiagramFlowType = args.type ?? 'AGENTFLOW'
                const defaultGraph = flowType === 'AGENTFLOW' ? STARTER_AGENTFLOW_GRAPH : EMPTY_CHATFLOW_GRAPH
                const flowData = normalizeJsonDocument(args.flowData, defaultGraph)
                const workspaceId = await resolveDefaultWorkspaceUuid(args.workspaceId)
                const repo = getRunningExpressApp().AppDataSource.getRepository(ChatFlow)
                const created = repo.create({
                    name: args.name.trim(),
                    type: flowType,
                    flowData,
                    deployed: args.deployed ?? false,
                    isPublic: false,
                    ...(workspaceId ? { workspaceId } : {})
                })
                const saved = await repo.save(created)
                return jsonText({
                    id: saved.id,
                    name: saved.name,
                    type: saved.type,
                    deployed: Boolean(saved.deployed),
                    workspaceId: saved.workspaceId
                })
            } catch (error) {
                return errorText(`create_flow failed: ${getErrorMessage(error)}`)
            }
        }
    )

    mcpServer.tool(
        'edit_flow',
        'Update an existing IdeaFlow chatflow or agentflow name, graph, or deployment state.',
        {
            id: z.string().describe('UUID of the flow to update'),
            name: z.string().min(1).optional(),
            flowData: z.union([z.string(), z.record(z.unknown())]).optional(),
            deployed: z.boolean().optional(),
            workspaceId: z.string().optional()
        },
        async (args) => {
            try {
                if (!isValidUUID(args.id)) return errorText('Invalid flow UUID')
                const repo = getRunningExpressApp().AppDataSource.getRepository(ChatFlow)
                const existing = await repo.findOne({
                    where: { id: args.id, ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}) }
                })
                if (!existing || existing.type === EnumChatflowType.DIAGRAM) return errorText(`Flow ${args.id} not found`)
                if (args.name !== undefined) existing.name = args.name.trim()
                if (args.flowData !== undefined) existing.flowData = normalizeJsonDocument(args.flowData, EMPTY_CHATFLOW_GRAPH)
                if (args.deployed !== undefined) existing.deployed = args.deployed
                const saved = await repo.save(existing)
                if (saved.type === EnumChatflowType.AGENTFLOW && args.flowData !== undefined) {
                    // The graph owns the schedule: a changed Start node must update or remove it.
                    const scheduleWorkspaceId = await resolveDefaultWorkspaceUuid(undefined, saved.workspaceId, true)
                    await syncAgentflowSchedule(saved, scheduleWorkspaceId!)
                }
                return jsonText({
                    id: saved.id,
                    name: saved.name,
                    type: saved.type,
                    deployed: Boolean(saved.deployed),
                    workspaceId: saved.workspaceId
                })
            } catch (error) {
                return errorText(`edit_flow failed: ${getErrorMessage(error)}`)
            }
        }
    )

    mcpServer.tool(
        'list_schedules',
        'List scheduled flow triggers registered in IdeaFlow.',
        {
            flowId: z.string().optional(),
            workspaceId: z.string().optional()
        },
        async (args) => {
            try {
                if (args.flowId && !isValidUUID(args.flowId)) return errorText('Invalid flowId UUID')
                if (args.workspaceId && !isValidUUID(args.workspaceId)) return errorText('Invalid workspaceId UUID')
                const repo = getRunningExpressApp().AppDataSource.getRepository(ScheduleRecord)
                const where: Record<string, unknown> = {}
                if (args.flowId) where.targetId = args.flowId
                if (args.workspaceId) where.workspaceId = args.workspaceId
                const rows = await repo.find({ where, order: { createdDate: 'ASC' } })
                return jsonText({ schedules: rows.map(serializeScheduleRecord) })
            } catch (error) {
                return errorText(`list_schedules failed: ${getErrorMessage(error)}`)
            }
        }
    )

    mcpServer.tool(
        'schedule_flow',
        "Create or update a cron schedule for an IdeaFlow agentflow. This sets the flow's Start node to schedule input, so the flow then runs on the schedule and no longer from chat.",
        {
            flowId: z.string().describe('UUID of the target agentflow'),
            cronExpression: z.string().min(1),
            timezone: z.string().optional(),
            enabled: z.boolean().optional(),
            defaultInput: z.string().optional(),
            defaultForm: z.union([z.string(), z.record(z.unknown())]).optional(),
            workspaceId: z.string().optional()
        },
        async (args) => {
            try {
                if (!isValidUUID(args.flowId)) return errorText('Invalid flowId UUID')
                const timezone = args.timezone || 'UTC'
                const validation = validateCronExpression(args.cronExpression, timezone)
                if (!validation.valid) {
                    return errorText(`Invalid cron expression or timezone: ${validation.error || args.cronExpression}`)
                }
                const flowRepo = getRunningExpressApp().AppDataSource.getRepository(ChatFlow)
                const flow = await flowRepo.findOne({ where: { id: args.flowId } })
                if (!flow || flow.type === EnumChatflowType.DIAGRAM) return errorText(`Flow ${args.flowId} not found`)
                if (flow.type !== EnumChatflowType.AGENTFLOW) {
                    return errorText(`Only AGENTFLOW flows can be scheduled (flow ${args.flowId} has type ${flow.type || 'CHATFLOW'})`)
                }
                const workspaceId = await resolveDefaultWorkspaceUuid(args.workspaceId, flow.workspaceId, true)
                let serializedForm: string | undefined
                if (args.defaultForm !== undefined) {
                    serializedForm = normalizeJsonDocument(args.defaultForm, {})
                }
                const scheduleInputMode: ScheduleInputMode = serializedForm
                    ? 'form'
                    : args.defaultInput && args.defaultInput.trim()
                    ? 'text'
                    : 'none'

                // The schedule is written into the Start node first. A schedule that exists only as a
                // ScheduleRecord is deleted by the next save of the flow in the editor.
                const graph = safeParseJson(flow.flowData) as { nodes?: unknown } | null
                const startNode = graph && typeof graph === 'object' ? findAgentflowStartNode(graph) : undefined
                if (!startNode?.data) {
                    return errorText(`Flow ${args.flowId} has no Start node to schedule`)
                }
                const existingInputs = startNode.data.inputs ?? {}
                const existingFormFields = existingInputs.scheduleFormInputTypes
                const hasFormFields = Array.isArray(existingFormFields) && existingFormFields.length > 0
                startNode.data.inputs = {
                    ...existingInputs,
                    startInputType: 'scheduleInput',
                    scheduleType: 'cronExpression',
                    scheduleCronExpression: args.cronExpression,
                    scheduleTimezone: timezone,
                    scheduleInputMode,
                    scheduleDefaultInput: scheduleInputMode === 'text' ? args.defaultInput : '',
                    ...(serializedForm ? { scheduleFormDefaults: serializedForm } : {}),
                    // A form schedule can only be enabled when the Start node declares its fields.
                    // When the flow declares none, declare one per key of the defaults.
                    ...(serializedForm && !hasFormFields ? { scheduleFormInputTypes: formFieldsFromDefaults(serializedForm) } : {})
                }
                flow.flowData = JSON.stringify(graph)
                const savedFlow = await flowRepo.save(flow)

                const requestedEnabled = args.enabled ?? true
                const saved = await syncAgentflowSchedule(savedFlow, workspaceId!, { enabled: requestedEnabled })
                if (!saved) return errorText(`schedule_flow failed: no schedule was written for flow ${args.flowId}`)
                const serialized = serializeScheduleRecord(saved)
                if (requestedEnabled && !saved.enabled) {
                    return jsonText({
                        ...serialized,
                        schedule: serialized,
                        warning:
                            'The schedule was saved but left disabled: the Start node is not ready to run on a schedule (check the cron expression, any end date on the Start node, and that form or text input is not empty).'
                    })
                }
                return jsonText({ ...serialized, schedule: serialized })
            } catch (error) {
                return errorText(`schedule_flow failed: ${getErrorMessage(error)}`)
            }
        }
    )

    mcpServer.tool(
        'delete_schedule',
        "Delete a cron schedule in IdeaFlow by schedule id or target flowId. The flow's Start node goes back to chat input.",
        {
            id: z.string().optional().describe('UUID of the ScheduleRecord'),
            flowId: z.string().optional().describe('UUID of the target agentflow'),
            workspaceId: z.string().optional()
        },
        async (args) => {
            try {
                if (!args.id && !args.flowId) {
                    return errorText('delete_schedule requires id or flowId')
                }
                if (args.id && !isValidUUID(args.id)) return errorText('Invalid schedule id UUID')
                if (args.flowId && !isValidUUID(args.flowId)) return errorText('Invalid flowId UUID')
                if (args.workspaceId && !isValidUUID(args.workspaceId)) return errorText('Invalid workspaceId UUID')

                const repo = getRunningExpressApp().AppDataSource.getRepository(ScheduleRecord)
                const existing = args.id
                    ? await repo.findOne({
                          where: { id: args.id, ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}) }
                      })
                    : await repo.findOne({
                          where: {
                              targetId: args.flowId!,
                              triggerType: ScheduleTriggerType.AGENTFLOW,
                              ...(args.workspaceId ? { workspaceId: args.workspaceId } : {})
                          }
                      })
                if (!existing) {
                    return jsonText({
                        id: args.id ?? null,
                        flowId: args.flowId ?? null,
                        deleted: false
                    })
                }
                // TypeORM's remove() clears the primary key on the entity, so keep the ids first.
                const scheduleId = existing.id
                const targetId = existing.targetId
                await repo.remove(existing)
                await ScheduleBeat.getInstance().onScheduleChanged(scheduleId, 'delete')
                await returnStartNodeToChatInput(targetId)
                return jsonText({
                    id: scheduleId,
                    flowId: targetId,
                    deleted: true
                })
            } catch (error) {
                return errorText(`delete_schedule failed: ${getErrorMessage(error)}`)
            }
        }
    )

    mcpServer.tool(
        'list_diagrams',
        'List IdeaFlow diagram documents.',
        {
            workspaceId: z.string().optional()
        },
        async (args) => {
            try {
                const repo = getRunningExpressApp().AppDataSource.getRepository(ChatFlow)
                const rows = await repo.find({
                    where: {
                        type: EnumChatflowType.DIAGRAM,
                        ...(args.workspaceId ? { workspaceId: args.workspaceId } : {})
                    },
                    order: { updatedDate: 'DESC' }
                })
                return jsonText({
                    diagrams: rows.map((row) => ({
                        id: row.id,
                        name: row.name,
                        workspaceId: row.workspaceId,
                        updatedDate: row.updatedDate
                    }))
                })
            } catch (error) {
                return errorText(`list_diagrams failed: ${getErrorMessage(error)}`)
            }
        }
    )

    mcpServer.tool(
        'get_diagram',
        'Read one IdeaFlow diagram document (ideaflow-diagram/v1).',
        {
            id: z.string().describe('UUID of the diagram'),
            workspaceId: z.string().optional()
        },
        async (args) => {
            try {
                if (!isValidUUID(args.id)) return errorText('Invalid diagram UUID')
                const repo = getRunningExpressApp().AppDataSource.getRepository(ChatFlow)
                const row = await repo.findOne({
                    where: {
                        id: args.id,
                        type: EnumChatflowType.DIAGRAM,
                        ...(args.workspaceId ? { workspaceId: args.workspaceId } : {})
                    }
                })
                if (!row) return errorText(`Diagram ${args.id} not found`)
                return jsonText({
                    id: row.id,
                    name: row.name,
                    workspaceId: row.workspaceId,
                    diagram: safeParseJson(row.flowData),
                    updatedDate: row.updatedDate
                })
            } catch (error) {
                return errorText(`get_diagram failed: ${getErrorMessage(error)}`)
            }
        }
    )

    mcpServer.tool(
        'edit_diagram',
        'Create or update an IdeaFlow diagram document (ideaflow-diagram/v1). Omit id to create a new diagram.',
        {
            id: z.string().optional().describe('UUID of existing diagram to update; omit to create'),
            name: z.string().min(1).optional(),
            diagram: z.union([z.string(), z.record(z.unknown())]),
            workspaceId: z.string().optional()
        },
        async (args) => {
            try {
                const serialized = normalizeDiagramPayload(args.diagram)
                const repo = getRunningExpressApp().AppDataSource.getRepository(ChatFlow)
                if (args.id) {
                    if (!isValidUUID(args.id)) return errorText('Invalid diagram UUID')
                    const existing = await repo.findOne({
                        where: {
                            id: args.id,
                            type: EnumChatflowType.DIAGRAM,
                            ...(args.workspaceId ? { workspaceId: args.workspaceId } : {})
                        }
                    })
                    if (!existing) return errorText(`Diagram ${args.id} not found`)
                    if (args.name !== undefined) existing.name = args.name.trim()
                    existing.flowData = serialized
                    const saved = await repo.save(existing)
                    return jsonText({ id: saved.id, name: saved.name, workspaceId: saved.workspaceId, created: false })
                }
                const workspaceId = await resolveDefaultWorkspaceUuid(args.workspaceId)
                const created = repo.create({
                    name: (args.name || 'Untitled Diagram').trim(),
                    type: EnumChatflowType.DIAGRAM,
                    flowData: serialized,
                    deployed: false,
                    isPublic: false,
                    ...(workspaceId ? { workspaceId } : {})
                })
                const saved = await repo.save(created)
                return jsonText({ id: saved.id, name: saved.name, workspaceId: saved.workspaceId, created: true })
            } catch (error) {
                return errorText(`edit_diagram failed: ${getErrorMessage(error)}`)
            }
        }
    )
}

export const handleUnifiedMcpRequest = async (token: string, req: Request, res: Response): Promise<void> => {
    if (!verifyUnifiedMcpToken(token)) {
        res.status(401).json({
            jsonrpc: '2.0',
            error: { code: -32001, message: 'Unauthorized' },
            id: null
        })
        return
    }

    const mcpServer = new McpServer(
        {
            name: 'ideaflow-mcp-2.0',
            version: '2.0.0'
        },
        {
            capabilities: {
                tools: {}
            }
        }
    )

    registerIdeaFlowUnifiedTools(mcpServer, req)

    const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined
    })

    await mcpServer.connect(transport)
    res.on('close', () => {
        mcpServer.close().catch(() => {})
    })
    await transport.handleRequest(req, res, req.body)
}

export default {
    handleUnifiedMcpRequest,
    registerIdeaFlowUnifiedTools,
    verifyUnifiedMcpToken,
    normalizeDiagramPayload,
    serializeScheduleRecord
}
