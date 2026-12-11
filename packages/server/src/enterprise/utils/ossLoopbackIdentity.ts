/**
 * OSS / Projecto loopback has no login wall (see /auth/resolve), but internal
 * APIs still go through verifyToken. Ideas WebUI's canvas island therefore
 * 401s POST /api/v1/chatflows with "Invalid or Missing token".
 *
 * When the platform is open source and the TCP peer is loopback, attach the
 * single-tenant default workspace so create/list work without a JWT cookie.
 * Non-loopback clients and Cloud/Enterprise still require a real session.
 */
import { Request } from 'express'
import { Platform } from '../../Interface'
import { getRunningExpressApp } from '../../utils/getRunningExpressApp'
import { Organization } from '../database/entities/organization.entity'
import { GeneralRole, Role } from '../database/entities/role.entity'
import { User } from '../database/entities/user.entity'
import { Workspace, WorkspaceName } from '../database/entities/workspace.entity'
import { LoggedInUser } from '../Interface.Enterprise'

export function isLoopbackAddress(address: string | undefined): boolean {
    if (!address) return false
    const host = address.replace(/^::ffff:/i, '').replace(/^\[|\]$/g, '')
    return host === '127.0.0.1' || host === '::1' || host === 'localhost' || host === '0:0:0:0:0:0:0:1'
}

type LoopbackCandidate = {
    socket?: { remoteAddress?: string }
    headers?: Record<string, string | string[] | undefined>
}

/** Headers a reverse proxy adds. A request that carries one did not come straight from a local process. */
const PROXY_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip']

/**
 * True only for a direct TCP connection from this machine.
 *
 * Never read `req.ip`: with `trust proxy` enabled (the default) Express takes it
 * from the client-supplied X-Forwarded-For header, so any remote caller could
 * claim to be 127.0.0.1. A request that passed through a proxy is refused too,
 * because a proxy on this host makes every outside request look loopback.
 */
export function isLoopbackRequest(req: LoopbackCandidate): boolean {
    if (process.env.FLOWISE_DESKTOP_EMBEDDED === 'true') return true
    if (PROXY_HEADERS.some((name) => req.headers?.[name] !== undefined)) return false
    return isLoopbackAddress(req.socket?.remoteAddress)
}

/**
 * FLOWISE_DESKTOP_EMBEDDED treats every caller as the local owner, so the server
 * must not be reachable from other machines. Returns the host to listen on, or
 * throws when HOST names a non-loopback interface.
 */
export function resolveListenHost(env: NodeJS.ProcessEnv = process.env): string | undefined {
    const host = env.HOST?.trim() || undefined
    if (env.FLOWISE_DESKTOP_EMBEDDED !== 'true') return host
    if (!host) return '127.0.0.1'
    if (!isLoopbackAddress(host)) {
        throw new Error(`FLOWISE_DESKTOP_EMBEDDED=true requires a loopback HOST, got "${host}"`)
    }
    return host
}

function parseRolePermissions(raw: string | undefined): string[] {
    if (!raw) return []
    try {
        const parsed: unknown = JSON.parse(raw)
        return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
    } catch {
        return []
    }
}

export async function resolveOssLoopbackUser(req: Request): Promise<LoggedInUser | null> {
    const app = getRunningExpressApp()
    if (app.identityManager.getPlatformType() !== Platform.OPEN_SOURCE) return null
    if (!isLoopbackRequest(req)) return null

    const workspaceRepo = app.AppDataSource.getRepository(Workspace)
    const preferredId = process.env.FLOWISE_DEFAULT_WORKSPACE_ID
    let workspace = preferredId ? await workspaceRepo.findOne({ where: { id: preferredId } }) : null
    if (!workspace) {
        workspace = await workspaceRepo.findOne({ where: { name: WorkspaceName.DEFAULT_WORKSPACE } })
    }
    if (!workspace) {
        const [first] = await workspaceRepo.find({ take: 1, order: { createdDate: 'ASC' } })
        workspace = first ?? null
    }
    if (!workspace?.id || !workspace.organizationId) return null

    const organization = await app.AppDataSource.getRepository(Organization).findOne({
        where: { id: workspace.organizationId }
    })
    if (!organization) return null

    const roleRepo = app.AppDataSource.getRepository(Role)
    const ownerRole =
        (await roleRepo.findOne({ where: { name: GeneralRole.OWNER, organizationId: organization.id } })) ||
        (await roleRepo.findOne({ where: { name: GeneralRole.OWNER } }))

    const user = workspace.createdBy ? await app.AppDataSource.getRepository(User).findOne({ where: { id: workspace.createdBy } }) : null

    return {
        id: user?.id || workspace.createdBy || organization.createdBy || 'oss-loopback',
        email: user?.email || 'oss@localhost',
        name: user?.name || 'OpenIdeas',
        roleId: ownerRole?.id || 'owner',
        activeOrganizationId: organization.id,
        activeOrganizationSubscriptionId: organization.subscriptionId || '',
        activeOrganizationCustomerId: organization.customerId || '',
        activeOrganizationProductId: '',
        isOrganizationAdmin: true,
        activeWorkspaceId: workspace.id,
        activeWorkspace: workspace.name,
        assignedWorkspaces: [
            {
                id: workspace.id,
                name: workspace.name,
                role: GeneralRole.OWNER,
                organizationId: organization.id
            }
        ],
        permissions: parseRolePermissions(ownerRole?.permissions)
    }
}
