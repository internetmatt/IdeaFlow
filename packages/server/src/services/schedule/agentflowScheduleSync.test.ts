const mockCreateOrUpdateSchedule = jest.fn()
const mockDeleteScheduleForTarget = jest.fn()
const mockResolveScheduleCron = jest.fn()
const mockCanScheduleEnable = jest.fn()

jest.mock('./index', () => ({
    __esModule: true,
    default: {
        createOrUpdateSchedule: (...args: any[]) => mockCreateOrUpdateSchedule(...args),
        deleteScheduleForTarget: (...args: any[]) => mockDeleteScheduleForTarget(...args),
        resolveScheduleCron: (...args: any[]) => mockResolveScheduleCron(...args),
        canScheduleEnable: (...args: any[]) => mockCanScheduleEnable(...args)
    }
}))

const mockOnScheduleChanged = jest.fn().mockResolvedValue(undefined)
jest.mock('../../schedule/ScheduleBeat', () => ({
    ScheduleBeat: {
        getInstance: () => ({
            onScheduleChanged: (...args: any[]) => mockOnScheduleChanged(...args)
        })
    }
}))

jest.mock('../../database/entities/ScheduleRecord', () => ({
    ScheduleRecord: class ScheduleRecord {},
    ScheduleTriggerType: { AGENTFLOW: 'AGENTFLOW' }
}))

import { findAgentflowStartNode, syncAgentflowSchedule } from './agentflowScheduleSync'

const FLOW_ID = '11111111-1111-4111-8111-111111111111'
const WS_ID = '55555555-5555-4555-8555-555555555555'

const flowWithStart = (inputs: Record<string, unknown>) => ({
    id: FLOW_ID,
    flowData: JSON.stringify({
        nodes: [
            { id: 'note-1', data: { name: 'stickyNoteAgentflow', inputs: {} } },
            { id: 'start-1', data: { name: 'startAgentflow', inputs } }
        ],
        edges: []
    })
})

describe('syncAgentflowSchedule', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockResolveScheduleCron.mockReturnValue({ valid: true, cronExpression: '0 9 * * *' })
        mockCanScheduleEnable.mockReturnValue(true)
    })

    it('finds the Start node and tolerates a graph without nodes', () => {
        expect(findAgentflowStartNode(JSON.parse(flowWithStart({}).flowData))?.id).toBe('start-1')
        expect(findAgentflowStartNode({})).toBeUndefined()
        expect(findAgentflowStartNode(null)).toBeUndefined()
    })

    it('removes the schedule and its job when the Start node is not schedule input', async () => {
        mockDeleteScheduleForTarget.mockResolvedValueOnce({ id: 'sched-1' })

        const result = await syncAgentflowSchedule(flowWithStart({ startInputType: 'chatInput' }), WS_ID)

        expect(result).toBeUndefined()
        expect(mockDeleteScheduleForTarget).toHaveBeenCalledWith(FLOW_ID, 'AGENTFLOW', WS_ID)
        expect(mockOnScheduleChanged).toHaveBeenCalledWith('sched-1', 'delete')
        expect(mockCreateOrUpdateSchedule).not.toHaveBeenCalled()
    })

    it('does not notify the beat when there was no schedule to remove', async () => {
        mockDeleteScheduleForTarget.mockResolvedValueOnce(undefined)

        await syncAgentflowSchedule(flowWithStart({ startInputType: 'chatInput' }), WS_ID)

        expect(mockOnScheduleChanged).not.toHaveBeenCalled()
    })

    it('writes the schedule from the Start node and registers the job', async () => {
        mockCreateOrUpdateSchedule.mockResolvedValueOnce({ id: 'sched-1', enabled: true })
        const flow = flowWithStart({
            startInputType: 'scheduleInput',
            scheduleInputMode: 'text',
            scheduleCronExpression: '0 9 * * *',
            scheduleTimezone: 'Europe/Paris',
            scheduleDefaultInput: 'daily brief'
        })

        const result = await syncAgentflowSchedule(flow, WS_ID, { enabled: true })

        expect(result).toEqual({ id: 'sched-1', enabled: true })
        expect(mockCreateOrUpdateSchedule).toHaveBeenCalledWith(
            expect.objectContaining({
                triggerType: 'AGENTFLOW',
                targetId: FLOW_ID,
                nodeId: 'start-1',
                cronExpression: '0 9 * * *',
                timezone: 'Europe/Paris',
                enabled: true,
                scheduleInputMode: 'text',
                defaultInput: 'daily brief',
                defaultForm: undefined,
                workspaceId: WS_ID
            })
        )
        expect(mockOnScheduleChanged).toHaveBeenCalledWith('sched-1', 'upsert')
    })

    it('keeps the stored enabled value when the caller does not ask for one', async () => {
        mockCreateOrUpdateSchedule.mockResolvedValueOnce({ id: 'sched-1', enabled: true })

        await syncAgentflowSchedule(flowWithStart({ startInputType: 'scheduleInput', scheduleInputMode: 'none' }), WS_ID)

        expect(mockCreateOrUpdateSchedule.mock.calls[0][0].enabled).toBeUndefined()
    })

    it('forces the schedule off and unregisters the job when the Start node cannot be enabled', async () => {
        mockCanScheduleEnable.mockReturnValue(false)
        mockCreateOrUpdateSchedule.mockResolvedValueOnce({ id: 'sched-1', enabled: false })
        const flow = flowWithStart({ startInputType: 'scheduleInput', scheduleInputMode: 'form', scheduleFormDefaults: { topic: 'PRs' } })

        await syncAgentflowSchedule(flow, WS_ID, { enabled: true })

        expect(mockCreateOrUpdateSchedule).toHaveBeenCalledWith(expect.objectContaining({ enabled: false, defaultForm: '{"topic":"PRs"}' }))
        expect(mockOnScheduleChanged).toHaveBeenCalledWith('sched-1', 'delete')
    })

    it('refuses a schedule Start node with no input mode', async () => {
        await expect(syncAgentflowSchedule(flowWithStart({ startInputType: 'scheduleInput' }), WS_ID)).rejects.toThrow(
            /Schedule Input Mode is required/
        )
        expect(mockCreateOrUpdateSchedule).not.toHaveBeenCalled()
    })
})
