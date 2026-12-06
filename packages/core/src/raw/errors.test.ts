import { describe, expect, test } from 'vitest'
import {
  RawDatasetRefusedError,
  RawObjectCorruptError,
  RawObjectIoError,
  RawObjectMissingError,
  RawStoreError,
} from './errors.ts'

const HASH = 'a'.repeat(64)
const LOCATION = `file:sha256/aa/${HASH}`

describe('raw store errors', () => {
  test('RawDatasetRefusedError names source and kind', () => {
    const error = new RawDatasetRefusedError('vendor', 'transcript')
    expect(error).toBeInstanceOf(RawStoreError)
    expect(error).toMatchObject({
      name: 'RawDatasetRefusedError',
      code: 'POE2_RAW_REFUSED',
      source: 'vendor',
      kind: 'transcript',
    })
    expect(error.message).toContain('vendor')
    expect(error.message).toContain('transcript')
  })

  test('RawObjectMissingError names the hash and the location', () => {
    const error = new RawObjectMissingError(HASH, LOCATION)
    expect(error).toBeInstanceOf(RawStoreError)
    expect(error).toMatchObject({
      name: 'RawObjectMissingError',
      code: 'POE2_RAW_MISSING',
      hash: HASH,
      location: LOCATION,
    })
    expect(error.message).toContain(HASH)
    expect(error.message).toContain(LOCATION)
  })

  test('RawObjectCorruptError names the hash and the location', () => {
    const error = new RawObjectCorruptError(HASH, LOCATION)
    expect(error).toBeInstanceOf(RawStoreError)
    expect(error).toMatchObject({
      name: 'RawObjectCorruptError',
      code: 'POE2_RAW_CORRUPT',
      hash: HASH,
      location: LOCATION,
    })
    expect(error.message).toContain(HASH)
    expect(error.message).toContain(LOCATION)
  })

  test('RawObjectIoError names the hash, the location and the fs code', () => {
    const error = new RawObjectIoError(HASH, LOCATION, 'read', 'EACCES')
    expect(error).toBeInstanceOf(RawStoreError)
    expect(error).toMatchObject({
      name: 'RawObjectIoError',
      code: 'POE2_RAW_IO',
      hash: HASH,
      location: LOCATION,
      fsCode: 'EACCES',
    })
    expect(error.message).toBe(`raw store: cannot read ${LOCATION}: EACCES`)
    expect(error.cause).toBeUndefined()
  })
})
