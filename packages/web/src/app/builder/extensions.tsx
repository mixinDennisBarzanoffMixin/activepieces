import { createContext, useContext, ComponentType, ReactNode } from 'react';

import { GenericPropertiesForm } from './piece-properties/generic-properties-form';

type Properties = React.ComponentProps<typeof GenericPropertiesForm>;
type Extensions = {
  actions?: ReactNode;
  identity?: ReactNode;
  notice?: ReactNode;
  output?: ReactNode;
  properties?: ComponentType<Properties>;
};

const BuilderExtensions = createContext<Extensions>({});

function BuilderProperties(props: Properties) {
  const component = useContext(BuilderExtensions).properties;
  const Component = component ? component : GenericPropertiesForm;
  return <Component {...props} />;
}

export { BuilderExtensions, BuilderProperties };
export type { Properties };
