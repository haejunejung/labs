import {
  useFragment,
  useQuery,
  type OperationVariables,
  type QueryHookOptions,
  type TypedDocumentNode,
} from "@apollo/client";

export type RefetchableFragmentOptions<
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
  queryOptions?: QueryHookOptions<NoInfer<TQuery>, NoInfer<TQueryVariables>>;
};

export function useRefetchableFragment<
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
}: RefetchableFragmentOptions<TFragment, TQuery, TQueryVariables, TFragmentVariables>) {
  const snapshot = useFragment<TFragment, TFragmentVariables>({
    fragment,
    from: refId,
    ...(fragmentName === undefined ? {} : { fragmentName }),
    ...(fragmentVariables === undefined ? {} : { variables: fragmentVariables }),
    ...(queryOptions?.client === undefined ? {} : { client: queryOptions.client }),
  });
  const result = useQuery(query, {
    fetchPolicy: "cache-first",
    notifyOnNetworkStatusChange: true,
    ...queryOptions,
    skip: snapshot.complete || queryOptions?.skip === true,
  });

  return {
    ...result,
    complete: snapshot.complete,
    data: snapshot.complete ? snapshot.data : undefined,
  };
}
