const channels = require('@onkeiki/channels')

// n8n freezes Error.prototype. Give the SDK's error constructors a writable
// name on their own prototypes so instance assignments still work.
for (const ErrorType of [
  channels.KeikiSignatureError,
  channels.KeikiSigningSecretMissingError,
  channels.KeikiTurnKeysUnavailableError,
]) {
  Object.defineProperty(ErrorType.prototype, 'name', { value: ErrorType.name, writable: true })
}

module.exports = channels
