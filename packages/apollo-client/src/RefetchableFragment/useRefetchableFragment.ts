import {
  useApolloClient,
  useFragment,
  type OperationVariables,
  type TypedDocumentNode,
  type Unmasked,
  type UseFragmentResult,
} from "@apollo/client";
import { canonicalStringify } from "@apollo/client/utilities";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type RefetchableFragmentOptions<
  TFragment,
  TQuery,
  TQueryVariables extends OperationVariables,
  TFragmentVariables extends OperationVariables,
> = {
  from: string;
  fragment: TypedDocumentNode<TFragment, TFragmentVariables>;
  fragmentName?: string;
  fragmentVariables?: NoInfer<TFragmentVariables>;
  query: TypedDocumentNode<TQuery, TQueryVariables>;
  variables?: NoInfer<TQueryVariables>;
};

type ReadFragment<T> = () => Promise<Unmasked<T> | undefined>;

export type RefetchableFragmentResult<T> = {
  data: Extract<UseFragmentResult<T>, { complete: true }>["data"] | undefined;
  complete: boolean;
  loading: boolean;
  error: unknown;
  refetch: ReadFragment<T>;
};

export type LazyRefetchableFragmentResult<T> = RefetchableFragmentResult<T> & {
  execute: ReadFragment<T>;
};

type RequestState = {
  scope: object;
  pending?: symbol;
  error?: unknown;
};

function useFragmentRequest<
  TFragment,
  TQuery,
  TQueryVariables extends OperationVariables,
  TFragmentVariables extends OperationVariables,
>(
  {
    from,
    fragment,
    fragmentName,
    fragmentVariables,
    query,
    variables,
  }: RefetchableFragmentOptions<TFragment, TQuery, TQueryVariables, TFragmentVariables>,
  automatic: boolean,
): LazyRefetchableFragmentResult<TFragment> {
  const client = useApolloClient();
  const queryVariablesKey = canonicalStringify(variables ?? {});
  const fragmentVariablesKey = canonicalStringify(fragmentVariables ?? {});

  const scope = useMemo(
    () => ({
      client,
      query,
      variables: JSON.parse(queryVariablesKey) as TQueryVariables,
      fragmentOptions: {
        fragment,
        ...(fragmentName === undefined ? {} : { fragmentName }),
        variables: JSON.parse(fragmentVariablesKey) as TFragmentVariables,
      },
      from,
    }),
    [client, query, queryVariablesKey, fragment, fragmentName, fragmentVariablesKey, from],
  );

  const snapshot = useFragment<TFragment, TFragmentVariables>({
    ...scope.fragmentOptions,
    from,
    optimistic: true,
  });
  const [request, setRequest] = useState<RequestState>();
  const autoAttempt = useRef<typeof scope | undefined>(undefined);

  const run = useCallback(
    async (fetchPolicy: "cache-first" | "network-only") => {
      const read = () =>
        scope.client.cache.readFragment<TFragment, TFragmentVariables>(
          { ...scope.fragmentOptions, id: scope.from },
          true,
        ) ?? undefined;

      if (fetchPolicy === "cache-first") {
        const cached = read();
        if (cached !== undefined) {
          setRequest((current) =>
            current?.scope === scope && current.error !== undefined ? undefined : current,
          );
          return cached;
        }
      }

      const pending = Symbol();
      setRequest({ scope, pending });
      try {
        await scope.client.query<TQuery, TQueryVariables>({
          query: scope.query,
          variables: scope.variables,
          fetchPolicy,
          errorPolicy: "none",
        });
        const data = read();
        setRequest((current) => (current?.pending === pending ? undefined : current));
        return data;
      } catch (error) {
        setRequest((current) => (current?.pending === pending ? { scope, error } : current));
        throw error;
      }
    },
    [scope],
  );

  const execute = useCallback(() => run("cache-first"), [run]);
  const refetch = useCallback(() => run("network-only"), [run]);

  useEffect(() => {
    if (!automatic || snapshot.complete) {
      autoAttempt.current = undefined;
      return;
    }
    if (autoAttempt.current === scope) return;

    autoAttempt.current = scope;
    void execute().catch(() => {
      // The request exposes the error and refetch can retry.
    });
  }, [automatic, execute, scope, snapshot.complete]);

  const current = request?.scope === scope ? request : undefined;
  return {
    data: snapshot.complete ? snapshot.data : undefined,
    complete: snapshot.complete,
    loading: current?.pending !== undefined,
    error: current?.error,
    execute,
    refetch,
  };
}

export function useRefetchableFragment<
  TFragment,
  TQuery,
  TQueryVariables extends OperationVariables,
  TFragmentVariables extends OperationVariables,
>(
  options: RefetchableFragmentOptions<TFragment, TQuery, TQueryVariables, TFragmentVariables>,
): RefetchableFragmentResult<TFragment> {
  const { execute: _execute, ...result } = useFragmentRequest(options, true);
  return result;
}

export function useLazyRefetchableFragment<
  TFragment,
  TQuery,
  TQueryVariables extends OperationVariables,
  TFragmentVariables extends OperationVariables,
>(
  options: RefetchableFragmentOptions<TFragment, TQuery, TQueryVariables, TFragmentVariables>,
): LazyRefetchableFragmentResult<TFragment> {
  return useFragmentRequest(options, false);
}
