# Refetchable fragment

`useRefetchableFragment`는 정규화된 엔티티의 fragment를 구독합니다. `useLazyRefetchableFragment`는 호출 시점에 캐시를 읽는 함수를 반환합니다. 두 훅 모두 fragment가 완전하면 캐시를 사용하고, 필드가 빠졌을 때는 조회 쿼리로 캐시를 채웁니다.

## fragment가 완전해도 쿼리가 요청을 보내는 이유

상위의 `Shelf` 쿼리와 하위의 `Book` 쿼리가 같은 fragment를 선택한다고 가정합니다.

```graphql
fragment BookCard on Book {
  id
  title
  available
}

query Shelf {
  shelf {
    ...BookCard
  }
}

query Book($id: ID!) {
  book(id: $id) {
    ...BookCard
  }
}
```

`Shelf`가 책을 반환하면 `InMemoryCache`에는 정규화된 엔티티 `Book:1`과 이를 가리키는 `ROOT_QUERY.shelf`가 생깁니다. `Book` 쿼리가 같은 책을 읽을 때는 `ROOT_QUERY` 아래의 `book({"id":"1"})`에서 시작합니다. `Shelf` 응답만으로는 해당 필드와 인자의 경로가 생기지 않습니다.

Apollo의 `cache-first`는 쿼리의 모든 선택을 캐시에서 읽을 수 있을 때 캐시 결과를 반환합니다. 루트 경로가 없으면 `Book:1`의 필드가 모두 있어도 하위 쿼리를 실행합니다. 두 훅은 `Book:1`을 직접 읽으므로 완전한 fragment를 이미 갖고 있으면 하위 쿼리를 건너뜁니다. 캐시에 저장된 `null`과 `false`도 유효한 필드 값입니다. [Apollo의 fetch policy](https://www.apollographql.com/docs/react/v3/data/queries#supported-fetch-policies), [정규화](https://www.apollographql.com/docs/react/v3/caching/overview#data-normalization), [필드 인자 키](https://www.apollographql.com/docs/react/v3/pagination/key-args)

| 캐시 준비                                                           | 하위 읽기                                         | 추가 요청 |
| ------------------------------------------------------------------- | ------------------------------------------------- | --------: |
| `Shelf` 실행 후 `Book:1` 저장                                       | `useQuery`의 `cache-first`                        |       1회 |
| `Shelf` 실행 후 같은 인자의 `book` 경로도 `cache.writeQuery`로 저장 | `useQuery`의 `cache-first`                        |       0회 |
| `Shelf` 실행 후 `Book:1` 저장                                       | `useRefetchableFragment` 마운트                   |       0회 |
| `Shelf` 실행 후 `Book:1` 저장                                       | `useLazyRefetchableFragment()`가 반환한 함수 호출 |       0회 |

테스트는 실제 GraphQL 스키마와 resolver를 `SchemaLink`에서 실행하고, 앞단의 `ApolloLink`를 통과한 하위 operation만 셉니다. 표에서 캐시 준비를 위한 상위 요청은 제외합니다. [Apollo SchemaLink](https://www.apollographql.com/docs/react/v3/api/link/apollo-link-schema)

## 사용법

```tsx
import { gql } from "@apollo/client";
import {
  useLazyRefetchableFragment,
  useRefetchableFragment,
} from "@labs/apollo-client/refetchable-fragment";

const BOOK_CARD = gql`
  fragment BookCard on Book {
    id
    title
    available
  }
`;

const BOOK = gql`
  query Book($id: ID!) {
    book(id: $id) {
      ...BookCard
    }
  }
  ${BOOK_CARD}
`;

function bookOptions(id: string) {
  return {
    refId: `Book:${id}`, // InMemoryCache의 기본 키 설정
    fragment: BOOK_CARD,
    query: BOOK,
    queryOptions: { variables: { id } },
  };
}

export function useBookCard(id: string) {
  return useRefetchableFragment(bookOptions(id));
}

export function useReadBookCard() {
  const readFragment = useLazyRefetchableFragment();
  return (id: string) => readFragment(bookOptions(id));
}
```

### 자동 조회

`useRefetchableFragment`는 `useFragment`로 캐시를 구독합니다. fragment가 완전하거나 `queryOptions.skip`이 `true`이면 `useQuery`가 자동 조회를 건너뜁니다. 조회의 기본 정책은 `cache-first`이고 `notifyOnNetworkStatusChange`는 기본값이 `true`입니다. `queryOptions`에서 두 값을 바꿀 수 있습니다.

`data`는 완전한 fragment이고, 불완전하면 `undefined`입니다. `complete`는 fragment의 완전성을 나타냅니다. `loading`, `error`, `called`, `networkStatus`는 Apollo 쿼리의 상태입니다. 조회를 건너뛰거나 조회 결과에 대상 엔티티가 없으면 `loading: false`와 `complete: false`가 함께 나타날 수 있습니다.

`refetch()`는 Apollo의 함수이며 Promise는 **쿼리 결과**를 반환합니다. 캐시 변경은 fragment 구독으로 반영됩니다. 쿼리를 건너뛴 상태에서도 명시적 `refetch()`는 요청할 수 있습니다. 이때 훅의 쿼리 상태에 진행 상황이나 오류가 표시되지 않을 수 있으므로 호출부에서 Promise를 처리하세요. [Apollo 쿼리 API](https://www.apollographql.com/docs/react/v3/data/queries#usequery-api), [Apollo fragment 구독](https://www.apollographql.com/docs/react/v3/data/fragments#usefragment)

### 지연 조회

`useLazyRefetchableFragment()`가 반환하는 함수에 호출마다 `refId`, fragment, 쿼리를 넘깁니다. 함수는 캐시에서 완전한 fragment를 읽으면 즉시 반환합니다. 캐시가 불완전하면 `client.query`를 기본 `cache-first`로 실행한 뒤 같은 fragment를 다시 읽습니다. 조회 후에도 대상이 불완전하면 Promise는 `undefined`로 이행합니다. 기본 Apollo 오류 정책에서 조회가 실패하면 Promise가 거부됩니다.

`queryOptions.fetchPolicy`는 캐시에서 fragment를 찾지 못했을 때 적용됩니다. 완전한 fragment가 있으면 `network-only`를 전달해도 캐시 값을 반환합니다. 지연 조회의 API는 Promise 함수 하나이며 캐시 구독이나 `loading`, `error`, `refetch` 상태를 노출하지 않습니다. [캐시에서 fragment 읽기](https://www.apollographql.com/docs/react/v3/caching/cache-interaction#readfragment)

### 공통 전제

- `ApolloProvider` 아래에서 사용합니다. 실제 앱에서는 `cache.identify`로 구한 캐시 ID를 `refId`로 전달합니다. 조회 쿼리는 그 ID로 정규화할 수 있는 키와 필요한 필드를 반환해야 합니다.
- `queryOptions.variables`는 조회 쿼리에, `fragmentVariables`는 fragment 읽기에 전달됩니다. 문서에 fragment 정의가 여러 개 있으면 `fragmentName`을 지정합니다.
- fragment 구독과 지연 읽기는 optimistic 캐시를 포함합니다. 후속 fragment 읽기에 조회 결과가 필요하면 캐시에 기록하는 fetch policy를 사용하세요.
- 회귀 테스트는 Apollo Client 3.14.1과 React DOM 19.3.1에서 실행합니다.

### 이전 Labs API에서 바뀐 점

캐시 ID는 `from`에서 `refId`로, 조회 변수는 `variables`에서 `queryOptions.variables`로 옮겼습니다. 지연 호출은 `useLazyRefetchableFragment(options).execute()`에서 `useLazyRefetchableFragment()(options)`로 바뀌었습니다. 별도 결과 타입 대신 각 훅의 반환 타입을 사용합니다.

## 회귀 테스트 실행

저장소 루트에서 Node 22.18 이상과 pnpm 10.28.2를 사용합니다.

```sh
pnpm install --frozen-lockfile
pnpm --filter @labs/apollo-client test --runInBand RefetchableFragment
```

[회귀 테스트](./RefetchableFragment.spec.tsx)는 표의 요청 수, 실행 시점, 자동 구독과 수동 갱신, 오류 후 재시도, 지연 호출별 ID 및 fragment 변수을 확인합니다.
