import { ApErrorParams, ErrorCode, isNil } from '@activepieces/shared';
import axios, {
  AxiosError,
  AxiosRequestConfig,
  AxiosResponse,
  HttpStatusCode,
  isAxiosError,
} from 'axios';
import { t } from 'i18next';
import qs from 'qs';
import { z } from 'zod';

import { authenticationSession } from '@/lib/authentication-session';
export const isRunningCloudInDevMode = import.meta.env.MODE === 'cloud';

let veritlyProjectId: string | undefined;

export function setVeritlyProjectId(projectId: string) {
  veritlyProjectId = projectId;
}

export const API_BASE_URL = isRunningCloudInDevMode
  ? 'https://cloud.activepieces.com'
  : `${window.location.origin}/activepieces`;
export const API_URL = `${API_BASE_URL}/api`;

const disallowedRoutes = [
  '/v1/managed-authn/external-token',
  '/v1/authentication/sign-in',
  '/v1/authentication/sign-up',
  '/v1/authn/local/verify-email',
  '/v1/authn/federated/login',
  '/v1/authn/federated/claim',
  '/v1/otp',
  '/v1/human-input',
  '/v1/authn/local/reset-password',
  '/v1/user-invitations/accept',
  '/v1/webhooks',
];
//This is important to avoid redirecting to sign-in page when the user is deleted for embedding scenarios
const ignroedGlobalErrorHandlerRoutes = ['/v1/users/me'];
function isUrlRelative(url: string) {
  return !url.startsWith('http') && !url.startsWith('https');
}

export function apiBaseUrl() {
  const cfg = (
    window as Window & {
      __VERITLY_RUNTIME_CONFIG__?: { activepiecesApiUrl?: string };
    }
  ).__VERITLY_RUNTIME_CONFIG__?.activepiecesApiUrl?.trim();
  if (cfg) return cfg;
  const env = import.meta.env.VITE_ACTIVEPIECES_API_URL?.trim();
  return env || API_BASE_URL;
}

function apiUrl() {
  return `${apiBaseUrl().replace(/\/+$/, '')}/api`;
}

function globalErrorHandler(error: AxiosError) {
  if (api.isError(error)) {
    const errorCode: ErrorCode | undefined = (
      error.response?.data as { code: ErrorCode }
    )?.code;
    if (
      errorCode === ErrorCode.SESSION_EXPIRED ||
      errorCode === ErrorCode.INVALID_BEARER_TOKEN
    ) {
      authenticationSession.logOut();
      console.log(errorCode);
      window.location.href = '/sign-in';
    }
  }
}

// The server wrote these messages for the person reading them.
const written = z.object({
  code: z.enum([
    ErrorCode.AUTHORIZATION,
    ErrorCode.FLOW_OPERATION_INVALID,
    ErrorCode.FLOW_OPERATION_IN_PROGRESS,
  ]),
  params: z.object({ message: z.string().min(1) }),
});

const unloaded = z.object({
  code: z.literal(ErrorCode.PIECE_LOAD_FAILED),
  params: z.object({ pieceName: z.string() }),
});

const plain = (pieceName: string) =>
  pieceName.replace('@activepieces/piece-', '').replaceAll('-', ' ');

export const unloadedMessage = (pieceName: string) =>
  t('pieceLoadFailed', { piece: plain(pieceName) });

export const unloadedRunMessage = (pieceName: string) =>
  t('pieceRunFailed', { piece: plain(pieceName) });

// Every caller shows `error.message`, so say here what happened and what to do.
function explain(error: AxiosError) {
  const body = written.safeParse(error.response?.data);
  if (body.success) return body.data.params.message;
  const broken = unloaded.safeParse(error.response?.data);
  if (broken.success) return unloadedMessage(broken.data.params.pieceName);
  const status = error.response?.status;
  if (isNil(status))
    return t(
      'Could not reach the server. Check your connection and try again.',
    );
  if (status === HttpStatusCode.Unauthorized)
    return t('Your session has ended. Reload the page and try again.');
  if (status === HttpStatusCode.PaymentRequired)
    return t(
      'Your plan does not allow this. Ask a workspace admin to change the plan.',
    );
  if (status === HttpStatusCode.Forbidden)
    return t(
      'You do not have permission to do this. Ask a workspace admin for edit access.',
    );
  if (status === HttpStatusCode.NotFound)
    return t(
      'This no longer exists. Reload the page to see what is there now.',
    );
  if (status === HttpStatusCode.PayloadTooLarge)
    return t('This is too large to send. Use less data and try again.');
  if (status === HttpStatusCode.TooManyRequests)
    return t('Too many requests. Wait a minute and try again.');
  if (
    status === HttpStatusCode.BadGateway ||
    status === HttpStatusCode.ServiceUnavailable ||
    status === HttpStatusCode.GatewayTimeout
  )
    return t('The server is not answering. Wait a minute and try again.');
  if (status >= HttpStatusCode.InternalServerError)
    return t(
      'The server could not finish this. Try again, and reload the page if it keeps failing.',
    );
  return t(
    'The server did not accept this. Check what you entered and try again.',
  );
}

function request<TResponse>(
  url: string,
  config: AxiosRequestConfig = {},
): Promise<TResponse> {
  const root = apiUrl();
  const resolvedUrl = !isUrlRelative(url) ? url : `${root}${url}`;
  const isApWebsite = resolvedUrl.startsWith(root);
  const unAuthenticated = disallowedRoutes.some((route) =>
    resolvedUrl.replace(root, '').startsWith(route),
  );

  return axios({
    url: resolvedUrl,
    withCredentials: isApWebsite,
    ...config,
    headers: {
      ...config.headers,
      ...(veritlyProjectId && isApWebsite
        ? { 'x-veritly-project-id': veritlyProjectId }
        : {}),
      Authorization: veritlyProjectId
        ? undefined
        : getToken(
            unAuthenticated,
            isApWebsite,
            authenticationSession.getToken(),
          ),
    },
  })
    .then((response) =>
      config.responseType === 'blob'
        ? response.data
        : (response.data as TResponse),
    )
    .catch((error) => {
      if (
        isAxiosError(error) &&
        !ignroedGlobalErrorHandlerRoutes.includes(url)
      ) {
        globalErrorHandler(error);
      }
      if (isAxiosError(error) && !axios.isCancel(error))
        error.message = explain(error);
      throw error;
    });
}

function getToken(
  unAuthenticated: boolean,
  isApWebsite: boolean,
  token: string | null,
) {
  if (unAuthenticated || !isApWebsite) {
    return undefined;
  }
  if (isNil(token)) {
    return undefined;
  }
  return `Bearer ${token}`;
}

export type HttpError = AxiosError<unknown, AxiosResponse<unknown>>;

export const api = {
  isApError(error: unknown, errorCode: ErrorCode): error is HttpError {
    if (!isAxiosError(error)) {
      return false;
    }
    const responseData = error.response?.data as ApErrorParams;
    return responseData?.code === errorCode;
  },
  isError(error: unknown): error is HttpError {
    return isAxiosError(error);
  },
  any: <TResponse>(url: string, config?: AxiosRequestConfig) =>
    request<TResponse>(url, config),
  get: <TResponse>(url: string, query?: unknown, config?: AxiosRequestConfig) =>
    request<TResponse>(url, {
      params: query,
      paramsSerializer: (params) => {
        return qs.stringify(params, {
          arrayFormat: 'repeat',
        });
      },
      ...config,
    }),
  delete: <TResponse>(
    url: string,
    query?: Record<string, string>,
    body?: unknown,
  ) =>
    request<TResponse>(url, {
      method: 'DELETE',
      params: query,
      data: body,
      paramsSerializer: (params) => {
        return qs.stringify(params, {
          arrayFormat: 'repeat',
        });
      },
    }),
  post: <TResponse, TBody = unknown, TParams = unknown>(
    url: string,
    body?: TBody,
    params?: TParams,
    headers?: Record<string, string>,
  ) =>
    request<TResponse>(url, {
      method: 'POST',
      data: body,
      headers: { 'Content-Type': 'application/json', ...headers },
      params: params,
    }),

  patch: <TResponse, TBody = unknown, TParams = unknown>(
    url: string,
    body?: TBody,
    params?: TParams,
  ) =>
    request<TResponse>(url, {
      method: 'PATCH',
      data: body,
      headers: { 'Content-Type': 'application/json' },
      params: params,
    }),
  httpStatus: HttpStatusCode,
};
