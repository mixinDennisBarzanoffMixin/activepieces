import * as Sentry from '@sentry/node'
import { clean } from '@veritly/report/scrub'
import { FastifyBaseLogger } from 'fastify'

let sentryInitialized = false

export const exceptionHandler = {
    initializeSentry: (sentryDsn: string | undefined) => {
        if (!sentryDsn) {
            return
        }
        sentryInitialized = true
        Sentry.init({
            dsn: sentryDsn,
            // Breadcrumbs would carry the URLs and console lines of unrelated requests.
            maxBreadcrumbs: 0,
            // The default integrations add tracing headers to requests to other services.
            defaultIntegrations: false,
            integrations: [
                // Keeps Node's behaviour: the process still ends after the event is sent.
                Sentry.onUncaughtExceptionIntegration({ exitEvenIfOtherHandlersAreRegistered: false }),
                Sentry.onUnhandledRejectionIntegration({ mode: 'strict' }),
                Sentry.linkedErrorsIntegration(),
            ],
            beforeSend: (event) => {
                if (event?.exception?.values?.[0].type === 'AxiosError') {
                    return null
                }
                const value = event?.exception?.values?.[0]?.value
                if (value && ['EXECUTION_TIMEOUT', 'ENTITY_NOT_FOUND'].includes(value)) {
                    return null
                }
                // Credentials are cut as in Veritly's other services.
                return clean(event)
            },
        })
    },
    handle: (e: unknown, log: FastifyBaseLogger): void => {
        log.error({ err: e }, 'Unhandled exception')
        if (sentryInitialized) {
            Sentry.captureException(e)
        }
    },
}
