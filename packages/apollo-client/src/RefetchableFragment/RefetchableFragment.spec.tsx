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

const BOOK_LABEL: TypedDocumentNode<{ label: string }, { locale: string }> = gql`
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
  from: "Book:1",
  fragment: BOOK_CARD,
  query: BOOK_QUERY,
  variables: { id: "1" },
};

const clients: ApolloClient<object>[] = [];

function createFixture(lookup = ({ id }: BookQueryVariables): unknown => ({ ...book, id })) {
  const cache = new InMemoryCache();
  const operations: { name: string; variables: object }[] = [];
  const counter = new ApolloLink((operation, forward) => {
    operations.push({ name: operation.operationName, variables: operation.variables });
    return forward(operation);
  });
  const client = new ApolloClient({
    cache,
    // Count each attempted dispatch, even if Apollo would normally deduplicate it.
    queryDeduplication: false,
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
  it("dispatches once even though the parent completely normalized the fragment", async () => {
    const { client, cache, wrapper, bookCalls, operations } = createFixture();
    await client.query({ query: SHELF_QUERY });
    expect(operations.map(({ name }) => name)).toEqual(["Shelf"]);
    expect(cache.readFragment({ id: "Book:1", fragment: BOOK_CARD })).toMatchObject(bookCard);
    expect(cache.extract().ROOT_QUERY?.['book({"id":"1"})']).toBeUndefined();
    expect(
      cache.diff({ query: BOOK_QUERY, variables: options.variables, optimistic: false }).complete,
    ).toBe(false);

    const { result } = renderHook(() => useQuery(BOOK_QUERY, { variables: options.variables }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data?.book).toMatchObject(bookCard));
    expect(bookCalls()).toEqual([{ id: "1" }]);
    expect(cache.extract().ROOT_QUERY?.['book({"id":"1"})']).toEqual({ __ref: "Book:1" });
  });

  it("dispatches zero additional calls when the matching root path exists", async () => {
    const { client, cache, wrapper, bookCalls } = createFixture();
    await client.query({ query: SHELF_QUERY });
    cache.writeQuery({
      query: BOOK_QUERY,
      variables: options.variables,
      data: { book: { ...bookCard, __typename: "Book" } },
    });
    expect(cache.extract().ROOT_QUERY?.['book({"id":"1"})']).toEqual({ __ref: "Book:1" });
    expect(
      cache.diff({ query: BOOK_QUERY, variables: options.variables, optimistic: false }).complete,
    ).toBe(true);
    expect(
      cache.diff({ query: BOOK_QUERY, variables: { id: "2" }, optimistic: false }).complete,
    ).toBe(false);

    const { result } = renderHook(() => useQuery(BOOK_QUERY, { variables: options.variables }), {
      wrapper,
    });
    expect(result.current.data?.book).toMatchObject(bookCard);
    expect(bookCalls()).toEqual([]);
  });
});

describe("fragment-first hooks", () => {
  it("uses a parent-filled fragment in both hooks without dispatching, including null and false", async () => {
    const { client, wrapper, bookCalls } = createFixture();
    await client.query({ query: SHELF_QUERY });
    const { result } = renderHook(
      () => ({
        automatic: useRefetchableFragment(options),
        lazy: useLazyRefetchableFragment(options),
      }),
      { wrapper },
    );

    for (const state of [result.current.automatic, result.current.lazy]) {
      expect(state).toMatchObject({ complete: true, data: bookCard, loading: false });
    }
    await act(async () => {
      await expect(result.current.lazy.execute()).resolves.toMatchObject(bookCard);
    });
    expect(bookCalls()).toEqual([]);
  });

  it("automatically dispatches once for a missing field even under Strict Mode", async () => {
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
      expect(result.current).toMatchObject({ complete: true, data: bookCard, loading: false }),
    );
    expect(bookCalls()).toEqual([{ id: "1" }]);
  });

  it("keeps a missing lazy fragment idle until execute and reuses the completed fragment", async () => {
    const response = deferred();
    const { wrapper, bookCalls } = createFixture(() => response.promise);
    const { result } = renderHook(() => useLazyRefetchableFragment(options), { wrapper });
    expect(result.current).toMatchObject({ complete: false, data: undefined, loading: false });
    expect(bookCalls()).toEqual([]);

    let execution!: ReturnType<typeof result.current.execute>;
    act(() => {
      execution = result.current.execute();
    });
    expect(result.current.loading).toBe(true);
    expect(bookCalls()).toEqual([{ id: "1" }]);
    await act(async () => {
      response.resolve(book);
      await expect(execution).resolves.toMatchObject(bookCard);
    });
    await waitFor(() =>
      expect(result.current).toMatchObject({ complete: true, data: bookCard, loading: false }),
    );
    await act(async () => {
      await expect(result.current.execute()).resolves.toMatchObject(bookCard);
    });
    expect(bookCalls()).toEqual([{ id: "1" }]);
  });

  it("honors a cached null query result until an explicit network refetch", async () => {
    let found = false;
    const { client, wrapper, bookCalls } = createFixture(() => (found ? book : null));
    await client.query({ query: BOOK_QUERY, variables: options.variables });
    const { result } = renderHook(() => useLazyRefetchableFragment(options), { wrapper });

    await act(async () => {
      await expect(result.current.execute()).resolves.toBeUndefined();
    });
    expect(result.current).toMatchObject({ complete: false, loading: false, error: undefined });
    expect(bookCalls()).toEqual([{ id: "1" }]);

    found = true;
    await act(async () => {
      await expect(result.current.refetch()).resolves.toMatchObject(bookCard);
    });
    await waitFor(() => expect(result.current.complete).toBe(true));
    expect(bookCalls()).toEqual([{ id: "1" }, { id: "1" }]);
  });

  it("observes external fragment writes in both hooks before lazy execution", async () => {
    const { client, cache, wrapper, bookCalls } = createFixture();
    await client.query({ query: SHELF_QUERY });
    const { result } = renderHook(
      () => ({
        automatic: useRefetchableFragment(options),
        lazy: useLazyRefetchableFragment(options),
      }),
      { wrapper },
    );
    act(() => {
      cache.writeFragment({
        id: "Book:1",
        fragment: BOOK_CARD,
        data: { ...bookCard, __typename: "Book", title: "Updated" },
      });
    });

    await waitFor(() => {
      expect(result.current.automatic.data?.title).toBe("Updated");
      expect(result.current.lazy.data?.title).toBe("Updated");
    });
    expect(bookCalls()).toEqual([]);
  });

  it.each([
    ["automatic", useRefetchableFragment],
    ["lazy", useLazyRefetchableFragment],
  ])(
    "%s refetch dispatches even when both the fragment and query are cached",
    async (_, useHook) => {
      let title: string | null = null;
      const { client, wrapper, bookCalls } = createFixture(() => ({ ...book, title }));
      await client.query({ query: BOOK_QUERY, variables: options.variables });
      const { result } = renderHook(() => useHook(options), { wrapper });

      title = "From server";
      await act(async () => {
        await expect(result.current.refetch()).resolves.toMatchObject({ title });
      });
      await waitFor(() => expect(result.current.data?.title).toBe(title));
      expect(bookCalls()).toEqual([{ id: "1" }, { id: "1" }]);
    },
  );

  it("exposes automatic GraphQL errors without a retry loop and retries explicitly", async () => {
    let fail = true;
    const { wrapper, bookCalls } = createFixture(() => {
      if (fail) throw new Error("Temporarily unavailable");
      return book;
    });
    const { result, rerender } = renderHook(
      () => useRefetchableFragment({ ...options, variables: { id: "1" } }),
      { wrapper },
    );
    await waitFor(() =>
      expect(result.current.error).toMatchObject({ message: "Temporarily unavailable" }),
    );
    expect(result.current).toMatchObject({ loading: false, complete: false });
    rerender();
    expect(bookCalls()).toEqual([{ id: "1" }]);

    fail = false;
    await act(async () => {
      await expect(result.current.refetch()).resolves.toMatchObject(bookCard);
    });
    await waitFor(() => expect(result.current.complete).toBe(true));
    expect(result.current.error).toBeUndefined();
    expect(bookCalls()).toEqual([{ id: "1" }, { id: "1" }]);
  });

  it("rejects lazy execute and refetch errors and clears them on a successful retry", async () => {
    let fail = true;
    const { wrapper, bookCalls } = createFixture(() => {
      if (fail) throw new Error("Temporarily unavailable");
      return book;
    });
    const { result } = renderHook(() => useLazyRefetchableFragment(options), { wrapper });
    await act(async () => {
      await expect(result.current.execute()).rejects.toThrow("Temporarily unavailable");
    });
    expect(result.current.error).toMatchObject({ message: "Temporarily unavailable" });
    await act(async () => {
      await expect(result.current.refetch()).rejects.toThrow("Temporarily unavailable");
    });
    expect(result.current.loading).toBe(false);
    fail = false;
    await act(async () => {
      await expect(result.current.execute()).resolves.toMatchObject(bookCard);
    });
    await waitFor(() => expect(result.current.complete).toBe(true));
    expect(result.current.error).toBeUndefined();
    expect(bookCalls()).toEqual([{ id: "1" }, { id: "1" }, { id: "1" }]);
  });

  it("keeps another identity incomplete if the response returns a different entity or null", async () => {
    const { wrapper, bookCalls } = createFixture(({ id }) => (id === "2" ? book : null));
    const { result, rerender } = renderHook(
      ({ id }) => useLazyRefetchableFragment({ ...options, from: `Book:${id}`, variables: { id } }),
      { wrapper, initialProps: { id: "2" } },
    );
    await act(async () => {
      await expect(result.current.execute()).resolves.toBeUndefined();
    });
    expect(result.current).toMatchObject({
      complete: false,
      data: undefined,
      loading: false,
      error: undefined,
    });

    rerender({ id: "3" });
    await act(async () => {
      await expect(result.current.execute()).resolves.toBeUndefined();
    });
    expect(result.current.complete).toBe(false);
    expect(bookCalls()).toEqual([{ id: "2" }, { id: "3" }]);
  });

  it("does not reuse another fragment argument or query variable scope", async () => {
    const { wrapper, operations } = createFixture();
    const { result, rerender } = renderHook(
      ({ locale }) =>
        useRefetchableFragment({
          from: "Book:1",
          fragment: BOOK_LABEL,
          fragmentVariables: { locale },
          query: LABEL_QUERY,
          variables: { id: "1", locale },
        }),
      { wrapper, initialProps: { locale: "en" } },
    );
    await waitFor(() => expect(result.current.data?.label).toBe("en"));

    rerender({ locale: "ko" });
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(result.current.data?.label).toBe("ko"));
    rerender({ locale: "en" });
    expect(result.current.data?.label).toBe("en");
    expect(operations.map(({ variables }) => variables)).toEqual([
      { id: "1", locale: "en" },
      { id: "1", locale: "ko" },
    ]);
  });

  it("keeps a late response from settling a newer identity's request state", async () => {
    const first = deferred();
    const second = deferred();
    const { wrapper, bookCalls } = createFixture(({ id }) =>
      id === "1" ? first.promise : second.promise,
    );
    const { result, rerender } = renderHook(
      ({ id }) => useRefetchableFragment({ ...options, from: `Book:${id}`, variables: { id } }),
      { wrapper, initialProps: { id: "1" } },
    );
    rerender({ id: "2" });
    await act(async () => first.resolve(book));
    expect(result.current).toMatchObject({ complete: false, data: undefined, loading: true });
    await act(async () => second.resolve({ ...book, id: "2" }));
    await waitFor(() => expect(result.current.data?.id).toBe("2"));
    expect(bookCalls()).toEqual([{ id: "1" }, { id: "2" }]);
  });
});
