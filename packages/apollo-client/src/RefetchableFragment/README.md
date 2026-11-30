# Refetchable fragment

`useRefetchableFragment`와 `useLazyRefetchableFragment`는 정규화된 엔티티의 fragment를 구독합니다. 상위 쿼리가 fragment를 모두 채웠다면 하위 쿼리 없이 캐시에서 읽습니다. 필요한 필드가 빠졌을 때는 하위 쿼리로 캐시를 채울 수 있습니다.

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

| 캐시 준비                                                           | 하위 읽기                                          | 추가 요청 |
| ------------------------------------------------------------------- | -------------------------------------------------- | --------: |
| `Shelf` 실행 후 `Book:1` 저장                                       | `useQuery`의 `cache-first`                         |       1회 |
| `Shelf` 실행 후 같은 인자의 `book` 경로도 `cache.writeQuery`로 저장 | `useQuery`의 `cache-first`                         |       0회 |
| `Shelf` 실행 후 `Book:1` 저장                                       | `useRefetchableFragment` 마운트                    |       0회 |
| `Shelf` 실행 후 `Book:1` 저장                                       | `useLazyRefetchableFragment` 마운트 및 `execute()` |       0회 |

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
    from: `Book:${id}`, // InMemoryCache의 기본 키 설정
    fragment: BOOK_CARD,
    query: BOOK,
    variables: { id },
  };
}

export function useBookCard(id: string) {
  return useRefetchableFragment(bookOptions(id));
}

export function useBookCardOnDemand(id: string) {
  const { execute, refetch, ...state } = useLazyRefetchableFragment(bookOptions(id));
  return { ...state, load: execute, refresh: refetch };
}
```

- `useRefetchableFragment`는 fragment가 불완전하면 렌더 이후 effect에서 캐시를 다시 확인하고, 여전히 불완전하면 `cache-first` 쿼리를 실행합니다. 같은 누락 상태에서 실패하면 `refetch()`로 다시 시도할 수 있습니다.
- `useLazyRefetchableFragment`는 마운트부터 캐시를 구독합니다. 필요할 때 `execute()`를 호출합니다. 호출 시점에 완전한 fragment가 있으면 이를 반환하고, 없으면 `cache-first` 쿼리를 실행합니다.
- 두 훅의 `refetch()`는 fragment가 완전해도 현재 쿼리와 변수로 `network-only`를 실행하고 응답을 캐시에 기록합니다. Apollo 설정에 따라 동시에 진행 중인 동일 요청과 합쳐질 수 있습니다.

두 훅의 `data`는 `complete`가 `true`일 때 제공됩니다. `loading`과 `error`는 현재 입력의 최신 쿼리 시도 상태입니다. `execute()`와 `refetch()`는 캐시를 다시 읽은 결과를 반환합니다. 쿼리가 성공해도 캐시에 대상 fragment가 완성되지 않으면 `undefined`를 반환합니다. 쿼리 오류가 발생하면 두 함수는 Promise를 거부하고 훅의 `error`에 오류를 기록합니다. [Apollo의 fragment 구독](https://www.apollographql.com/docs/react/v3/data/fragments#usefragment), [캐시에서 fragment 읽기](https://www.apollographql.com/docs/react/v3/caching/cache-interaction#readfragment)

## 전제

- `ApolloProvider` 아래에서 사용합니다. `from`에는 `cache.identify`로 구한 캐시 ID를 사용합니다. 조회 쿼리는 같은 ID로 정규화할 수 있는 키와 필요한 fragment 필드를 반환해야 합니다.
- `variables`는 조회 쿼리에, `fragmentVariables`는 fragment 읽기에 전달됩니다. 변수는 JSON으로 직렬화할 수 있는 GraphQL 값이어야 합니다. 문서에 fragment 정의가 여러 개 있으면 `fragmentName`을 지정합니다.
- 구독과 캐시 읽기는 optimistic 데이터를 포함합니다. 서버에 다시 요청하려면 `refetch()`를 사용합니다.
- 회귀 테스트는 Apollo Client 3.14.1과 React DOM 19.3.1에서 실행합니다.

## 회귀 테스트 실행

저장소 루트에서 Node 22.18 이상과 pnpm 10.28.2를 사용합니다.

```sh
pnpm install --frozen-lockfile
pnpm --filter @labs/apollo-client test --runInBand RefetchableFragment
```

[회귀 테스트](./RefetchableFragment.spec.tsx)는 표의 요청 수, 실행 시점, 캐시 구독, 수동 갱신, 오류 후 재시도, ID와 변수 변경을 확인합니다.
