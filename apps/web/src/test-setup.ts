import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(cleanup)

// The first render of a route loads its code, which is slow when every test project runs at once.
configure({ asyncUtilTimeout: 5000 })

/** Node's `fetch` refuses relative URLs; a browser resolves them against the page. */
const nativeFetch = globalThis.fetch
globalThis.fetch = (input, init) =>
  nativeFetch(
    typeof input === 'string' && input.startsWith('/')
      ? new URL(input, 'http://localhost').href
      : input,
    init,
  )
