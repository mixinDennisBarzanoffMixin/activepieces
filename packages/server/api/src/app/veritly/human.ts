import { FlowActionType, flowStructureUtil } from '@activepieces/shared'

export function human(step: ReturnType<typeof flowStructureUtil.getStep>): step is Extract<NonNullable<typeof step>, { type: FlowActionType.PIECE }> {
    return step?.type === FlowActionType.PIECE && step.settings.pieceName === '@activepieces/piece-veritly-data' && (step.settings.actionName === 'ask_person' || step.settings.actionName === 'ai_agent')
}
