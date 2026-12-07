export class ReferenceDataError extends Error {
  override name = 'ReferenceDataError'
}

export class NoGameVersionError extends ReferenceDataError {
  override name = 'NoGameVersionError'

  constructor() {
    super('no game version: add one with pnpm game-version:set')
  }
}
