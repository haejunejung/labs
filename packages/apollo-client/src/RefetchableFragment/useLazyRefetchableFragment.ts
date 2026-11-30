import {
  useApolloClient,
  type OperationVariables,
  type QueryOptions,
  type TypedDocumentNode,
} from "@apollo/client";
import { useCallback } from "react";

export type LazyRefetchableFragmentOptions<
  TFragment,
  TQuery,
  TQueryVariables extends OperationVariables,
  TFragmentVariables extends OperationVariables,
> = {
  refId: string;
  fragment: TypedDocumentNode<TFragment, TFragmentVariables>;
  fragmentName?: string;
  fragmentVariables?: NoInfer<TFragmentVariables>;
  query: TypedDocumentNode<TQuery, TQueryVariables>;
  queryOptions?: Omit<QueryOptions<NoInfer<TQueryVariables>, NoInfer<TQuery>>, "query">;
};

export function useLazyRefetchableFragment() {
  const client = useApolloClient();

  return useCallback(
    async <
      TFragment,
      TQuery,
      TQueryVariables extends OperationVariables,
      TFragmentVariables extends OperationVariables,
    >({
      refId,
      fragment,
      fragmentName,
      fragmentVariables,
      query,
      queryOptions,
    }: LazyRefetchableFragmentOptions<TFragment, TQuery, TQueryVariables, TFragmentVariables>) => {
      const fragmentOptions = {
        id: refId,
        fragment,
        ...(fragmentName === undefined ? {} : { fragmentName }),
        ...(fragmentVariables === undefined ? {} : { variables: fragmentVariables }),
      };
      const cached = client.cache.readFragment<TFragment, TFragmentVariables>(
        fragmentOptions,
        true,
      );
      if (cached !== null) return cached;

      await client.query({ fetchPolicy: "cache-first", ...queryOptions, query });
      return (
        client.cache.readFragment<TFragment, TFragmentVariables>(fragmentOptions, true) ?? undefined
      );
    },
    [client],
  );
}
