import { Permission, PlatformRole } from '@activepieces/shared';
import { useQuery } from '@tanstack/react-query';

import { authenticationApi } from '@/api/authentication-api';
import { userHooks } from '@/hooks/user-hooks';
import { authenticationSession } from '@/lib/authentication-session';

export const useAuthorization = () => {
  const project = authenticationSession.getProjectId();
  const { data: projectRole, isLoading } = useQuery({
    queryKey: ['project-role', authenticationSession.getProjectId()],
    queryFn: () => {
      if (!project) throw new Error('Open a workspace to check permissions');
      return authenticationApi.getCurrentProjectRole({ projectId: project });
    },
    retry: false,
    enabled: Boolean(project),
  });

  const checkAccess = (permission: Permission) => {
    return !isLoading && Boolean(projectRole?.permissions.includes(permission));
  };

  return { checkAccess, isFetchingProjectRole: isLoading };
};

export const useIsPlatformAdmin = () => {
  const platformRole = userHooks.getCurrentUserPlatformRole();
  return platformRole === PlatformRole.ADMIN;
};
