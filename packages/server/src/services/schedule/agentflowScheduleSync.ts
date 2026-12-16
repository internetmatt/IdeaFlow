import { ScheduleRecord, ScheduleTriggerType } from '../../database/entities/ScheduleRecord'
import { ScheduleInputMode, StartInputType } from '../../Interface'
import { ScheduleBeat } from '../../schedule/ScheduleBeat'
import scheduleService from './index'

const START_NODE_NAME = 'startAgentflow'

interface FlowGraphNode {
    id?: string
    data?: { name?: string; inputs?: Record<string, any> }
}

/**
 * Finds the Start node of an agentflow graph. Returns undefined when the graph has none.
 */
export function findAgentflowStartNode(graph: { nodes?: unknown } | null | undefined): FlowGraphNode | undefined {
    const rawNodes = graph?.nodes
    const nodes = (Array.isArray(rawNodes) ? rawNodes : []) as FlowGraphNode[]
    return nodes.find((node) => node?.data?.name === START_NODE_NAME)
}

/**
 * Makes the schedule record and the registered job match the Start node of a saved agentflow.
 *
 * This is the same rule chatflowsService.updateChatflow applies after a save: a Start node
 * with startInputType "scheduleInput" owns one schedule; any other Start node owns none.
 * A caller that saves an agentflow without going through chatflowsService must call this,
 * or the schedule keeps its old cron, or keeps firing after the flow stopped being scheduled.
 *
 * `enabled` is only applied when the Start node can be enabled. Leave it out to keep the
 * record's current value.
 */
export async function syncAgentflowSchedule(
    flow: { id: string; flowData: string },
    workspaceId: string,
    options: { enabled?: boolean } = {}
): Promise<ScheduleRecord | undefined> {
    const startNode = findAgentflowStartNode(JSON.parse(flow.flowData))
    const inputs = startNode?.data?.inputs ?? {}
    const startInputType = inputs.startInputType as StartInputType | undefined

    if (startInputType !== 'scheduleInput') {
        const removed = await scheduleService.deleteScheduleForTarget(flow.id, ScheduleTriggerType.AGENTFLOW, workspaceId)
        if (removed) {
            await ScheduleBeat.getInstance().onScheduleChanged(removed.id, 'delete')
        }
        return undefined
    }

    const scheduleInputMode = inputs.scheduleInputMode as ScheduleInputMode | undefined
    if (!scheduleInputMode) {
        throw new Error('Schedule Input Mode is required on the Start node when Start Input Type is Schedule.')
    }

    const resolvedCron = scheduleService.resolveScheduleCron(inputs)
    const formDefaults = inputs.scheduleFormDefaults
    const canEnable = scheduleService.canScheduleEnable(inputs)
    const record = await scheduleService.createOrUpdateSchedule({
        triggerType: ScheduleTriggerType.AGENTFLOW,
        targetId: flow.id,
        nodeId: startNode?.id,
        cronExpression: resolvedCron.cronExpression || '',
        timezone: inputs.scheduleTimezone || 'UTC',
        enabled: canEnable === false ? false : options.enabled,
        scheduleInputMode,
        defaultInput: scheduleInputMode === 'text' ? inputs.scheduleDefaultInput || '' : '',
        defaultForm:
            scheduleInputMode === 'form'
                ? typeof formDefaults === 'string'
                    ? formDefaults
                    : JSON.stringify(formDefaults ?? {})
                : undefined,
        workspaceId,
        endDate: inputs.scheduleEndDate ? new Date(inputs.scheduleEndDate) : undefined
    })
    await ScheduleBeat.getInstance().onScheduleChanged(record.id, record.enabled ? 'upsert' : 'delete')
    return record
}
