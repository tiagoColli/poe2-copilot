import { describe, expect, test } from 'vitest'
import { httpCacheStoreContract } from './test-cache-contract.ts'
import { createMemoryHttpCacheStore } from './test-cache-store.ts'

describe('memory HTTP cache store', () => {
  httpCacheStoreContract(async fn => {
    await fn(createMemoryHttpCacheStore())
  })

  test('copies entries on the way in and out', async () => {
    const store = createMemoryHttpCacheStore()
    const key = { source: 's', method: 'GET', url: 'https://h.test/' }
    const body = Buffer.from('abc')
    await store.put(key, {
      status: 200,
      headers: {},
      body,
      etag: null,
      lastModified: null,
      fetchedAt: new Date(0),
      staleAt: new Date(1000),
      deleteAt: new Date(1000),
    })
    body.write('x')
    const got = await store.get(key, new Date(0))
    got?.body.write('y')
    expect((await store.get(key, new Date(0)))?.body.toString()).toBe('abc')
  })
})
