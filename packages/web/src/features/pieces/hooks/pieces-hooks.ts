import {
  PieceMetadataModel,
  PieceMetadataModelSummary,
  PropertyType,
  ExecutePropsResult,
} from '@activepieces/pieces-framework';
import {
  AddPieceRequestBody,
  ApEdition,
  FlowActionType,
  flowPieceUtil,
  LocalesEnum,
  PieceOptionRequest,
  FlowTriggerType,
  ApFlagId,
} from '@activepieces/shared';
import { useMutation, useQueries, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import semver from 'semver';

import { appConnectionsApi } from '@/features/connections/api/app-connections';
import {
  StepMetadataWithSuggestions,
  CategorizedStepMetadataWithSuggestions,
} from '@/features/pieces/types';
import { flagsHooks } from '@/hooks/flags-hooks';
import { authenticationSession } from '@/lib/authentication-session';

import { piecesApi } from '../api/pieces-api';

import { stepsHooks } from './steps-hooks';

type UsePieceModelForStepSettings = {
  name: string;
  version: string | undefined;
  enabled?: boolean;
};

type UsePieceProps = {
  name: string;
  version?: string;
  enabled?: boolean;
};

type UseMultiplePiecesProps = {
  names: string[];
};

type UsePiecesProps = {
  searchQuery?: string;
  includeHidden?: boolean;
  includeTags?: boolean;
  isTableQuery?: boolean;
};
type UsePiecesSearchProps = {
  searchQuery: string;
  enabled?: boolean;
  type: 'action' | 'trigger';
  shouldCaptureEvent: boolean;
};

export const piecesHooks = {
  usePiece: ({ name, version, enabled = true }: UsePieceProps) => {
    const { i18n } = useTranslation();
    const query = useQuery<PieceMetadataModel, Error>({
      queryKey: ['piece', name, version],
      queryFn: () =>
        piecesApi.get({ name, version, locale: i18n.language as LocalesEnum }),
      staleTime: Infinity,
      enabled,
    });
    return {
      pieceModel: query.data,
      isLoading: query.isLoading,
      isSuccess: query.isSuccess,
      refetch: query.refetch,
    };
  },
  usePieceModelForStepSettings: ({
    name,
    version,
    enabled = true,
  }: UsePieceModelForStepSettings) => {
    const exactVersion = version
      ? flowPieceUtil.getExactVersion(version)
      : undefined;
    const pieceQuery = piecesHooks.usePiece({
      name,
      version: exactVersion,
      enabled,
    });
    return {
      pieceModel: pieceQuery.pieceModel,
      isLoading: pieceQuery.isLoading,
      isSuccess: pieceQuery.isSuccess,
      refetch: pieceQuery.refetch,
    };
  },
  useMultiplePieces: ({ names }: UseMultiplePiecesProps) => {
    const { i18n } = useTranslation();
    return useQueries({
      queries: names.map((name) => ({
        queryKey: ['piece', name, undefined],
        queryFn: () =>
          piecesApi.get({
            name,
            version: undefined,
            locale: i18n.language as LocalesEnum,
          }),
        staleTime: Infinity,
      })),
    });
  },
  usePieceSummariesByNames: ({ names }: UseMultiplePiecesProps) => {
    const { pieces, isLoading } = piecesHooks.usePieces({});
    const summaries = useMemo(() => {
      if (!pieces) return [];
      const byName = new Map(pieces.map((p) => [p.name, p]));
      return names
        .map((name) => byName.get(name))
        .filter((p): p is PieceMetadataModelSummary => !!p);
    }, [pieces, names]);
    return { summaries, isLoading };
  },
  usePieceSummary: ({ name }: { name: string }) => {
    const { pieces, isLoading } = piecesHooks.usePieces({});
    const summary = useMemo(
      () => pieces?.find((p) => p.name === name),
      [pieces, name],
    );
    return { summary, isLoading };
  },
  usePieces: ({
    searchQuery,
    includeHidden = false,
    includeTags = false,
    isTableQuery = false,
  }: UsePiecesProps) => {
    const { i18n } = useTranslation();
    const query = useQuery<PieceMetadataModelSummary[], Error>({
      queryKey: [
        isTableQuery ? 'pieces-table' : 'pieces',
        searchQuery,
        includeHidden,
      ],
      queryFn: () =>
        piecesApi.list({
          projectId: authenticationSession.getProjectId()!,
          searchQuery,
          includeHidden,
          includeTags,
          locale: i18n.language as LocalesEnum,
        }),
      staleTime: searchQuery ? 0 : Infinity,
      meta: isTableQuery
        ? { showErrorDialog: true, loadSubsetOptions: {} }
        : undefined,
    });
    return {
      pieces: query.data,
      isLoading: query.isLoading,
      refetch: query.refetch,
    };
  },
  usePiecesSearch: (
    props: UsePiecesSearchProps,
  ): {
    isLoading: boolean;
    data: CategorizedStepMetadataWithSuggestions[];
  } => {
    const { metadata, isLoading: isLoadingPieces } =
      stepsHooks.useAllStepsMetadata(props);
    if (!metadata || isLoadingPieces) {
      return {
        isLoading: true,
        data: [],
      };
    }
    const piecesMetadataWithoutEmptySuggestions =
      filterOutPiecesWithNoSuggestions(metadata);

    const native = piecesMetadataWithoutEmptySuggestions.filter(
      (piece) =>
        'pieceName' in piece &&
        piece.pieceName.startsWith('@activepieces/piece-veritly-'),
    );
    const community = piecesMetadataWithoutEmptySuggestions.filter(
      (piece) => !native.includes(piece),
    );
    return {
      isLoading: false,
      data: [
        { title: 'Veritly', metadata: native },
        { title: 'Community', metadata: community },
      ].filter((group) => group.metadata.length > 0),
    };
  },
  usePieceOptions: <
    T extends
      | PropertyType.DYNAMIC
      | PropertyType.DROPDOWN
      | PropertyType.MULTI_SELECT_DROPDOWN,
  >({
    onSuccess,
    onError,
    onMutate,
  }: {
    onSuccess: (data: ExecutePropsResult<T>) => void;
    onError: (error: Error) => void;
    onMutate: () => void;
  }) => {
    return useMutation<
      ExecutePropsResult<T>,
      Error,
      { request: PieceOptionRequest; propertyType: T }
    >({
      mutationFn: async ({ request, propertyType }) => {
        onMutate();
        return piecesApi.options(request, propertyType);
      },
      onSuccess,
      onError,
      retry: 1,
      retryDelay: 1000,
    });
  },
  usePieceVersions: (pieceName: string) => {
    const { data: release } = flagsHooks.useFlag<string>(
      ApFlagId.CURRENT_VERSION,
    );
    const { data: edition } = flagsHooks.useFlag<ApEdition>(ApFlagId.EDITION);
    const query = useQuery({
      queryKey: ['pieces-registry', release, edition],
      queryFn: () => piecesApi.registry(release!, edition!),
      staleTime: Infinity,
      enabled: !!pieceName && !!release && !!edition,
      select: (registry) =>
        registry
          .filter((entry) => entry.name === pieceName)
          .map((entry) => ({ version: entry.version }))
          .sort((a, b) => semver.rcompare(a.version, b.version)),
    });
    return {
      pieceVersions: query.data,
      isLoading: query.isLoading,
    };
  },
  usePieceForEmbeddingConnection: ({
    pieceName,
    connectionExternalId,
  }: {
    pieceName: string;
    connectionExternalId: string;
  }) => {
    return useQuery<PieceMetadataModel, Error>({
      queryKey: ['piece', pieceName, connectionExternalId],
      queryFn: async () => {
        const appConnection = (
          await appConnectionsApi.list({
            pieceName,
            limit: 1,
            projectId: authenticationSession.getProjectId()!,
          })
        ).data.find(
          (connection) => connection.externalId === connectionExternalId,
        );
        if (!appConnection) {
          return piecesApi.get({ name: pieceName });
        }
        return piecesApi.get({
          name: appConnection.pieceName,
          version: appConnection.pieceVersion,
        });
      },
      staleTime: Infinity,
    });
  },
};

export const piecesMutations = {
  useInstallPiece: ({
    onSuccess,
    onError,
  }: {
    onSuccess: () => void;
    onError: (error: unknown) => void;
  }) => {
    return useMutation({
      mutationFn: (data: AddPieceRequestBody) => piecesApi.install(data),
      onSuccess,
      onError,
    });
  },
};

const filterOutPiecesWithNoSuggestions = (
  stepsMetadata: StepMetadataWithSuggestions[],
) => {
  return stepsMetadata.filter((metadata) => {
    const isActionWithSuggestions =
      metadata.type === FlowActionType.PIECE &&
      metadata.suggestedActions &&
      metadata.suggestedActions.length > 0;

    const isTriggerWithSuggestions =
      metadata.type === FlowTriggerType.PIECE &&
      metadata.suggestedTriggers &&
      metadata.suggestedTriggers.length > 0;

    const isNotPieceType =
      metadata.type !== FlowActionType.PIECE &&
      metadata.type !== FlowTriggerType.PIECE;
    return (
      isActionWithSuggestions || isTriggerWithSuggestions || isNotPieceType
    );
  });
};
