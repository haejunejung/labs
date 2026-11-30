import {
  ApolloClient,
  ApolloLink,
  ApolloProvider,
  InMemoryCache,
  gql,
  useQuery,
  type TypedDocumentNode,
} from "@apollo/client";
import { SchemaLink } from "@apollo/client/link/schema";
import { afterEach, describe, expect, it } from "@jest/globals";
import { act, renderHook, waitFor } from "@testing-library/react";
import { buildSchema } from "graphql";
import { StrictMode, type PropsWithChildren } from "react";

import {
  useLazyRefetchableFragment,
  useRefetchableFragment,
} from "@labs/apollo-client/refetchable-fragment";

const schema = buildSchema(`
  type Query { shelf: [Book!]!, book(id: ID!): Book }
  type Book { id: ID!, title: String, available: Boolean!, label(locale: String!): String }
`);

type BookCard = { __typename?: "Book"; id: string; title: string | null; available: boolean };
type BookQueryVariables = { id: string };

const BOOK_CARD: TypedDocumentNode<BookCard> = gql`
  fragment BookCard on Book {
    id
    title
    available
  }
`;

const SHELF_QUERY = gql`
  query Shelf {
    shelf {
      ...BookCard
    }
  }
  ${BOOK_CARD}
`;

const BOOK_QUERY: TypedDocumentNode<{ book: BookCard | null }, BookQueryVariables> = gql`
  query Book($id: ID!) {
    book(id: $id) {
      ...BookCard
    }
  }
  ${BOOK_CARD}
`;

const BOOK_LABEL: TypedDocumentNode<{ __typename?: "Book"; label: string }, { locale: string }> =
  gql`
    fragment BookLabel on Book {
      label(locale: $locale)
    }
  `;

const LABEL_QUERY: TypedDocumentNode<
  { book: { id: string; label: string } | null },
  { id: string; locale: string }
> = gql`
  query Label($id: ID!, $locale: String!) {
    book(id: $id) {
      id
      ...BookLabel
    }
  }
  ${BOOK_LABEL}
`;

const book = {
  id: "1",
  title: null,
  available: false,
  label: ({ locale }: { locale: string }) => locale,
};
const bookCard = { id: "1", title: null, available: false };
const options = {
  refId: "Book:1",
  fragment: BOOK_CARD,
  query: BOOK_QUERY,
  queryOptions: { variables: { id: "1" } },
};

const clients: ApolloClient<object>[] = [];

function createFixture(
  lookup = ({ id }: BookQueryVariables): unknown => ({ ...book, id }),
  queryDeduplication = false,
) {
  const cache = new InMemoryCache();
  const operations: { name: string; variables: object }[] = [];
  const counter = new ApolloLink((operation, forward) => {
    operations.push({ name: operation.operationName, variables: operation.variables });
    return forward(operation);
  });
  const client = new ApolloClient({
    cache,
    queryDeduplication,
    link: counter.concat(
      new SchemaLink({ schema, rootValue: { shelf: () => [book], book: lookup }, validate: true }),
    ),
  });
  clients.push(client);
  function wrapper({ children }: PropsWithChildren) {
    return (
      <StrictMode>
        <ApolloProvider client={client}>{children}</ApolloProvider>
      </StrictMode>
    );
  }
  const bookCalls = () =>
    operations.filter(({ name }) => name === "Book").map((op) => op.variables);
  return { cache, client, wrapper, bookCalls, operations };
}

afterEach(() => {
  clients.splice(0).forEach((client) => client.stop());
});

function deferred() {
  let resolve!: (value: typeof book) => void;
  const promise = new Promise<typeof book>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("Apollo cache-first root path", () => {
  it("lets Apollo deduplicate reordered variables and reuse the resulting cache entry", async () => {
    const response = deferred();
    const { client, operations } = createFixture(() => response.promise, true);
    const variables = { id: "1", locale: "en" };
    const reordered = { locale: "en", id: "1" };
    const first = client.query({ query: LABEL_QUERY, variables });
    const second = client.query({ query: LABEL_QUERY, variables: reordered });
    expect(operations).toHaveLength(1);

    response.resolve(book);
    await Promise.all([first, second]);

    await expect(client.query({ query: LABEL_QUERY, variables: reordered })).resolves.toMatchObject(
      {
        data: { book: { label: "en" } },
      },
    );
    expect(operations).toHaveLength(1);
  });

  it("dispatches once even though the parent completely normalized the fragment", async () => {
    const { client, cache, wrapper, bookCalls, operations } = createFixture();
    await client.query({ query: SHELF_QUERY });
    expect(operations.map(({ name }) => name)).toEqual(["Shelf"]);
    expect(cache.readFragment({ id: "Book:1", fragment: BOOK_CARD })).toMatchObject(bookCard);
    expect(cache.extract().ROOT_QUERY?.['book({"id":"1"})']).toBeUndefined();
    expect(
      cache.diff({
        query: BOOK_QUERY,
        variables: options.queryOptions.variables,
        optimistic: false,
      }).complete,
    ).toBe(false);

    const { result } = renderHook(
      () => useQuery(BOOK_QUERY, { variables: options.queryOptions.variables }),
      {
        wrapper,
      },
    );
    await waitFor(() => expect(result.current.data?.book).toMatchObject(bookCard));
    expect(bookCalls()).toEqual([{ id: "1" }]);
    expect(cache.extract().ROOT_QUERY?.['book({"id":"1"})']).toEqual({ __ref: "Book:1" });
  });

  it("dispatches zero additional calls when the matching root path exists", async () => {
    const { client, cache, wrapper, bookCalls } = createFixture();
    await client.query({ query: SHELF_QUERY });
    cache.writeQuery({
      query: BOOK_QUERY,
      variables: options.queryOptions.variables,
      data: { book: { ...bookCard, __typename: "Book" } },
    });
    expect(cache.extract().ROOT_QUERY?.['book({"id":"1"})']).toEqual({ __ref: "Book:1" });
    expect(
      cache.diff({
        query: BOOK_QUERY,
        variables: options.queryOptions.variables,
        optimistic: false,
      }).complete,
    ).toBe(true);
    expect(
      cache.diff({ query: BOOK_QUERY, variables: { id: "2" }, optimistic: false }).complete,
    ).toBe(false);

    const { result } = renderHook(
      () => useQuery(BOOK_QUERY, { variables: options.queryOptions.variables }),
      {
        wrapper,
      },
    );
    expect(result.current.data?.book).toMatchObject(bookCard);
    expect(bookCalls()).toEqual([]);
  });
});

describe("useRefetchableFragment", () => {
  it("skips the query and subscribes to a complete parent-filled fragment", async () => {
    const { client, cache, wrapper, bookCalls } = createFixture();
    await client.query({ query: SHELF_QUERY });
    const { result } = renderHook(() => useRefetchableFragment(options), { wrapper });
    expect(result.current).toMatchObject({
      complete: true,
      data: bookCard,
      loading: false,
      called: false,
    });

    act(() => {
      cache.writeFragment({
        id: "Book:1",
        fragment: BOOK_CARD,
        data: { ...bookCard, __typename: "Book", title: "Updated" },
      });
    });
    await waitFor(() => expect(result.current.data?.title).toBe("Updated"));
    expect(bookCalls()).toEqual([]);
  });

  it("queries once for a missing field under Strict Mode and exposes the completed fragment", async () => {
    const response = deferred();
    const { cache, wrapper, bookCalls } = createFixture(() => response.promise);
    cache.writeFragment({
      id: "Book:1",
      fragment: gql`
        fragment PartialBook on Book {
          id
          title
        }
      `,
      data: { __typename: "Book", id: "1", title: null },
    });
    const { result } = renderHook(() => useRefetchableFragment(options), { wrapper });
    expect(result.current).toMatchObject({ complete: false, data: undefined, loading: true });
    expect(bookCalls()).toEqual([{ id: "1" }]);

    await act(async () => response.resolve(book));
    await waitFor(() =>
      expect(result.current).toMatchObject({
        complete: true,
        data: bookCard,
        loading: false,
      }),
    );
    expect(bookCalls()).toEqual([{ id: "1" }]);
  });

  it("honors explicit skip until the caller enables the fallback", async () => {
    const { wrapper, bookCalls } = createFixture();
    const { result, rerender } = renderHook(
      ({ skip }) =>
        useRefetchableFragment({
          ...options,
          queryOptions: { ...options.queryOptions, skip },
        }),
      { wrapper, initialProps: { skip: true } },
    );
    expect(result.current).toMatchObject({
      complete: false,
      data: undefined,
      loading: false,
      called: false,
    });
    expect(bookCalls()).toEqual([]);

    rerender({ skip: false });
    await waitFor(() => expect(result.current.data).toMatchObject(bookCard));
    expect(bookCalls()).toEqual([{ id: "1" }]);
  });

  it("returns the native refetch result and updates the fragment even while skipped", async () => {
    const { client, wrapper, bookCalls } = createFixture(() => ({ ...book, title: "From server" }));
    await client.query({ query: SHELF_QUERY });
    const { result } = renderHook(() => useRefetchableFragment(options), { wrapper });
    expect(result.current.called).toBe(false);

    await act(async () => {
      await expect(result.current.refetch()).resolves.toMatchObject({
        data: { book: { title: "From server" } },
      });
    });
    await waitFor(() => expect(result.current.data?.title).toBe("From server"));
    expect(bookCalls()).toEqual([{ id: "1" }]);
  });

  it("reports query errors while active and retries with Apollo refetch", async () => {
    let fail = true;
    const { wrapper, bookCalls } = createFixture(() => {
      if (fail) throw new Error("Temporarily unavailable");
      return book;
    });
    const { result } = renderHook(() => useRefetchableFragment(options), { wrapper });
    await waitFor(() => expect(result.current.error?.message).toBe("Temporarily unavailable"));
    expect(result.current).toMatchObject({ loading: false, complete: false });
    expect(bookCalls()).toEqual([{ id: "1" }]);

    fail = false;
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(result.current.complete).toBe(true));
    expect(bookCalls()).toEqual([{ id: "1" }, { id: "1" }]);
  });

  it("keeps fragment completeness separate from a finished query with no entity", async () => {
    const { wrapper, bookCalls } = createFixture(() => null);
    const { result } = renderHook(() => useRefetchableFragment(options), { wrapper });
    await waitFor(() =>
      expect(result.current).toMatchObject({
        complete: false,
        data: undefined,
        loading: false,
      }),
    );
    expect(result.current.error).toBeUndefined();
    expect(bookCalls()).toEqual([{ id: "1" }]);
  });
});

describe("useLazyRefetchableFragment", () => {
  it("reads complete parent-filled data, including null and false, without querying", async () => {
    const { client, wrapper, bookCalls } = createFixture();
    await client.query({ query: SHELF_QUERY });
    const { result } = renderHook(useLazyRefetchableFragment, { wrapper });
    await expect(result.current(options)).resolves.toMatchObject(bookCard);
    await expect(
      result.current({
        ...options,
        queryOptions: { ...options.queryOptions, fetchPolicy: "network-only" },
      }),
    ).resolves.toMatchObject(bookCard);
    expect(bookCalls()).toEqual([]);
  });

  it("queries only on invocation and rereads the cache by each call's identity", async () => {
    const { wrapper, bookCalls, cache } = createFixture();
    const { result } = renderHook(useLazyRefetchableFragment, { wrapper });
    expect(bookCalls()).toEqual([]);

    const forBook = (id: string) => ({
      ...options,
      refId: `Book:${id}`,
      queryOptions: { variables: { id } },
    });
    await expect(result.current(forBook("1"))).resolves.toMatchObject({ id: "1" });
    await expect(result.current(forBook("2"))).resolves.toMatchObject({ id: "2" });
    cache.writeFragment({
      id: "Book:1",
      fragment: BOOK_CARD,
      data: { ...bookCard, __typename: "Book", title: "Updated" },
    });
    await expect(result.current(forBook("1"))).resolves.toMatchObject({ title: "Updated" });
    expect(bookCalls()).toEqual([{ id: "1" }, { id: "2" }]);
  });

  it("distinguishes fragment variables and reads the named fragment in the optimistic cache", async () => {
    const { cache, wrapper, operations } = createFixture();
    const { result } = renderHook(useLazyRefetchableFragment, { wrapper });
    const labelFragments: typeof BOOK_LABEL = gql`
      ${BOOK_LABEL}
      fragment BookTitle on Book {
        title
      }
    `;
    cache.recordOptimisticTransaction((layer) => {
      layer.writeFragment({
        id: "Book:1",
        fragment: BOOK_LABEL,
        variables: { locale: "en" },
        data: { __typename: "Book", label: "Optimistic" },
      });
    }, "test-label");
    const readLabel = (locale: string) =>
      result.current({
        refId: "Book:1",
        fragment: labelFragments,
        fragmentName: "BookLabel",
        fragmentVariables: { locale },
        query: LABEL_QUERY,
        queryOptions: { variables: { id: "1", locale } },
      });

    await expect(readLabel("en")).resolves.toMatchObject({ label: "Optimistic" });
    expect(operations).toHaveLength(0);
    await expect(readLabel("ko")).resolves.toMatchObject({ label: "ko" });
    expect(operations).toEqual([{ name: "Label", variables: { id: "1", locale: "ko" } }]);
  });

  it("returns undefined when the fallback cannot populate the requested fragment", async () => {
    const { wrapper, bookCalls } = createFixture(() => book);
    const { result } = renderHook(useLazyRefetchableFragment, { wrapper });
    await expect(result.current({ ...options, refId: "Book:2" })).resolves.toBeUndefined();
    expect(bookCalls()).toEqual([{ id: "1" }]);
  });

  it("rejects a failed fallback and can retry on the next call", async () => {
    let fail = true;
    const { wrapper, bookCalls } = createFixture(() => {
      if (fail) throw new Error("Temporarily unavailable");
      return book;
    });
    const { result } = renderHook(useLazyRefetchableFragment, { wrapper });
    await expect(result.current(options)).rejects.toThrow("Temporarily unavailable");
    fail = false;
    await expect(result.current(options)).resolves.toMatchObject(bookCard);
    expect(bookCalls()).toEqual([{ id: "1" }, { id: "1" }]);
  });

  it("applies the fetch policy only after a fragment miss", async () => {
    const { client, wrapper, bookCalls } = createFixture(() => null);
    await client.query({ query: BOOK_QUERY, variables: options.queryOptions.variables });
    const { result } = renderHook(useLazyRefetchableFragment, { wrapper });
    await expect(result.current(options)).resolves.toBeUndefined();
    expect(bookCalls()).toEqual([{ id: "1" }]);

    await expect(
      result.current({
        ...options,
        queryOptions: { ...options.queryOptions, fetchPolicy: "network-only" },
      }),
    ).resolves.toBeUndefined();
    expect(bookCalls()).toEqual([{ id: "1" }, { id: "1" }]);
  });
});
