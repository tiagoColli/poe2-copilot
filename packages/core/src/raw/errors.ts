export abstract class RawStoreError extends Error {
  abstract readonly code: string
}

export class RawDatasetRefusedError extends RawStoreError {
  override name = 'RawDatasetRefusedError'
  readonly code = 'POE2_RAW_REFUSED'
  readonly source: string
  readonly kind: string

  constructor(source: string, kind: string) {
    super(
      `raw store: dataset kind ${JSON.stringify(kind)} of source ${JSON.stringify(source)} is not registered`,
    )
    this.source = source
    this.kind = kind
  }
}

export class RawObjectMissingError extends RawStoreError {
  override name = 'RawObjectMissingError'
  readonly code = 'POE2_RAW_MISSING'
  readonly hash: string
  readonly location: string

  constructor(hash: string, location: string) {
    super(`raw store: object ${hash} is missing at ${location}`)
    this.hash = hash
    this.location = location
  }
}

export class RawObjectCorruptError extends RawStoreError {
  override name = 'RawObjectCorruptError'
  readonly code = 'POE2_RAW_CORRUPT'
  readonly hash: string
  readonly location: string

  constructor(hash: string, location: string) {
    super(`raw store: object at ${location} does not hash to ${hash} (corrupt)`)
    this.hash = hash
    this.location = location
  }
}

export class RawObjectIoError extends RawStoreError {
  override name = 'RawObjectIoError'
  readonly code = 'POE2_RAW_IO'
  readonly hash: string
  readonly location: string
  readonly fsCode: string

  constructor(
    hash: string,
    location: string,
    operation: string,
    fsCode: string,
  ) {
    super(`raw store: cannot ${operation} ${location}: ${fsCode}`)
    this.hash = hash
    this.location = location
    this.fsCode = fsCode
  }
}
