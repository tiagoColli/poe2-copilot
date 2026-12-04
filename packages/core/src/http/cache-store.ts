export type HttpCacheKey = {
  source: string
  method: string
  url: string
}

export type HttpCacheEntry = {
  status: number
  headers: Record<string, string | string[]>
  body: Buffer
  etag: string | null
  lastModified: string | null
  fetchedAt: Date
  staleAt: Date
  deleteAt: Date
}

export type HttpCacheStore = {
  get(key: HttpCacheKey, now: Date): Promise<HttpCacheEntry | undefined>
  put(key: HttpCacheKey, entry: HttpCacheEntry): Promise<void>
}
