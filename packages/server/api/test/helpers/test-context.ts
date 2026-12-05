import {
    DefaultProjectRole,
    Platform,
    PlatformPlan,
    PlatformRole,
    PrincipalType,
    Project,
    ProjectRole,
    User,
    UserIdentity,
} from '@activepieces/shared'
import { FastifyInstance, InjectOptions } from 'fastify'
import { generateMockToken } from './auth'
import { db } from './db'
import { membership } from '../../src/app/veritly/membership'
import { system } from '../../src/app/helper/system/system'
import {
    mockAndSaveBasicSetup,
    mockBasicUser,
} from './mocks'

export async function createTestContext(app: FastifyInstance, params?: TestContextParams): Promise<TestContext> {
    const { mockUserIdentity, mockOwner, mockPlatform, mockProject } = await mockAndSaveBasicSetup({
        platform: params?.platform,
        plan: params?.plan,
        project: params?.project,
    })

    const token = await generateMockToken({
        id: mockOwner.id,
        type: PrincipalType.USER,
        platform: { id: mockPlatform.id },
    })

    return buildContext(app, {
        userIdentity: mockUserIdentity,
        user: mockOwner,
        platform: mockPlatform,
        project: mockProject,
        token,
    })
}

export async function createMemberContext(
    app: FastifyInstance,
    parentCtx: TestContext,
    params: MemberContextParams,
): Promise<TestContext> {
    const { mockUser, mockUserIdentity } = await mockBasicUser({
        user: {
            platformId: parentCtx.platform.id,
            platformRole: PlatformRole.MEMBER,
        },
    })

    await membership(system.globalLogger()).upsert({
        userId: mockUser.id,
        projectId: parentCtx.project.id,
        projectRoleName: params.projectRole,
    })

    const token = await generateMockToken({
        id: mockUser.id,
        type: PrincipalType.USER,
        platform: { id: parentCtx.platform.id },
    })

    return buildContext(app, {
        userIdentity: mockUserIdentity,
        user: mockUser,
        platform: parentCtx.platform,
        project: parentCtx.project,
        token,
    })
}


function buildContext(app: FastifyInstance, data: ContextData): TestContext {
    const makeRequest = (method: string) => {
        return (url: string, bodyOrQuery?: Record<string, unknown>, opts?: RequestOptions) => {
            const inject: InjectOptions = {
                method: method as InjectOptions['method'],
                url: `/api${url}`,
                headers: {
                    authorization: `Bearer ${data.token}`,
                },
            }
            if (method === 'GET' || method === 'DELETE') {
                if (bodyOrQuery) {
                    inject.query = bodyOrQuery as Record<string, string>
                }
            }
            else {
                inject.body = bodyOrQuery
            }
            if (opts?.query) {
                inject.query = opts.query as Record<string, string>
            }
            return app.inject(inject)
        }
    }

    return {
        userIdentity: data.userIdentity,
        user: data.user,
        platform: data.platform,
        project: data.project,
        token: data.token,
        get: makeRequest('GET'),
        post: makeRequest('POST'),
        put: makeRequest('PUT'),
        delete: makeRequest('DELETE'),
        inject: (opts: InjectOptions) => {
            return app.inject({
                ...opts,
                headers: {
                    authorization: `Bearer ${data.token}`,
                    ...opts.headers,
                },
            })
        },
    }
}

export type TestContextParams = {
    platform?: Partial<Platform>
    plan?: Partial<PlatformPlan>
    project?: Partial<Project>
}

type MemberContextParams = {
    projectRole: DefaultProjectRole | string
}

type RequestOptions = {
    query?: Record<string, string>
}

type ContextData = {
    userIdentity: UserIdentity
    user: User
    platform: Platform
    project: Project
    token: string
}

export type TestContext = {
    userIdentity: UserIdentity
    user: User
    platform: Platform
    project: Project
    token: string
    get: (url: string, query?: Record<string, unknown>, opts?: RequestOptions) => ReturnType<FastifyInstance['inject']>
    post: (url: string, body?: Record<string, unknown>, opts?: RequestOptions) => ReturnType<FastifyInstance['inject']>
    put: (url: string, body?: Record<string, unknown>, opts?: RequestOptions) => ReturnType<FastifyInstance['inject']>
    delete: (url: string, query?: Record<string, unknown>, opts?: RequestOptions) => ReturnType<FastifyInstance['inject']>
    inject: (opts: InjectOptions) => ReturnType<FastifyInstance['inject']>
}
