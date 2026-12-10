export class UserNotFoundError extends Error {
  override name = 'UserNotFoundError'
  constructor() {
    super('no such user')
  }
}

export class SelfDeleteError extends Error {
  override name = 'SelfDeleteError'
  constructor() {
    super('an admin cannot delete themselves')
  }
}

export class LastAdminDeleteError extends Error {
  override name = 'LastAdminDeleteError'
  constructor() {
    super('the last admin cannot be deleted')
  }
}
