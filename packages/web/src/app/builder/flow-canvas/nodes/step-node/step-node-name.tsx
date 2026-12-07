import { flowCanvasConsts } from '../../utils/consts';
import { useBuilderStateContext } from '@/app/builder/builder-hooks';

const StepNodeName = ({ stepName }: { stepName: string }) => {
  const readonly = useBuilderStateContext((state) => state.readonly);
  if (readonly) return null;
  return (
    <div
      className="absolute left-full bg-builder-background ml-3 text-accent-foreground text-xs opacity-0 transition-all duration-300 group-hover:opacity-100 "
      style={{
        top: `${flowCanvasConsts.AP_NODE_SIZE.STEP.height / 2 - 12}px`,
      }}
    >
      {stepName}
    </div>
  );
};

export { StepNodeName };
