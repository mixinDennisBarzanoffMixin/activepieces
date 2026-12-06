import { EntitySchema } from 'typeorm'
import { EncryptedObject } from '../helper/encryption'

export const BindingEntity = new EntitySchema<{ flowId: string, person: string, credential: EncryptedObject }>({
    name: 'veritly_flow_binding',
    columns: {
        flowId: { type: String, primary: true },
        person: { type: String },
        credential: { type: 'jsonb' },
    },
})
