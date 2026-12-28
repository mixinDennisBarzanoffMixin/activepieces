import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { engineLease } from '../authentication/lib/engine-lease'
import { jobBroker } from '../workers/job-queue/job-broker'
import { activities } from './activity'
import { audit } from './audit'
import { erasure } from './erasure'
import { expiries } from './expiry'
import { ingress } from './ingress/controller'
import { ingressOutbox } from './ingress/enqueue'
import { lifecycle } from './lifecycle'
import { officeLease } from './office/office-inbox-service'
import { officeOutbox } from './office/office-outbox'
import { officeRegistrationCleanup } from './office/office-registration-cleanup'
import { restores } from './project-restore'
import { projects } from './projects'
import { questions } from './questions'
import { veritlyAutomationController } from './veritly-automation.controller'
import { veritlyDataController } from './veritly-data.controller'
import { veritlyOfficeController } from './veritly-office.controller'

export const veritlyModule: FastifyPluginAsyncZod = async (app) => {
    await app.register(projects)
    await app.register(restores, { prefix: '/v1/veritly' })
    await app.register(lifecycle, { prefix: '/v1/veritly' })
    await app.register(activities, { prefix: '/v1/veritly' })
    await app.register(questions, { prefix: '/v1/veritly' })
    await app.register(ingress, { prefix: '/v1/veritly' })
    engineLease.use((principal) => officeLease(principal))
    engineLease.use((principal) => jobBroker(app.log).valid(principal))
    officeOutbox.start(app.log)
    ingressOutbox.start(app.log)
    audit.start(app.log)
    expiries.start(app.log)
    officeRegistrationCleanup.start(app.log)
    erasure.start(app.log)
    await app.register(veritlyAutomationController, { prefix: '/v1/veritly' })
    await app.register(veritlyOfficeController, { prefix: '/v1/veritly' })
    await app.register(veritlyDataController, { prefix: '/v1/veritly' })
    app.addHook('onClose', async () => {
        await officeOutbox.close()
        await ingressOutbox.close()
        await audit.close()
        await expiries.close()
        await officeRegistrationCleanup.close()
        await erasure.close()
    })
}
