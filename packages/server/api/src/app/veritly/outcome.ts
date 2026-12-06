import type { RouteErrorFor, RouteName, RouteStatusFor, RouteValueFor } from '@veritly/contracts/client'
import type { ApiService } from '@veritly/contracts/zod'

export type Outcome<Service extends ApiService, Name extends RouteName<Service>> =
    | {
        kind: 'response'
        status: RouteStatusFor<Service, Name>
        value: RouteValueFor<Service, Name>
    }
    | {
        kind: 'error'
        status: number
        error: RouteErrorFor<Service, Name>
    }
