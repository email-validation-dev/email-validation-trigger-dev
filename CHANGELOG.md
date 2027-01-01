# Changelog

All notable changes to the Trigger.dev tasks. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package uses [Semantic Versioning](https://semver.org/).

## [1.0.8] - 2027-01-01

- The instructions in the download now install the package from npm. No change in the code. Please update to
  1.0.8.

## [1.0.7] - 2026-12-31

- Built with the types of our JavaScript SDK 1.3.2. No change in the code.

## [1.0.6] - 2026-12-31

- Security fixes. Please update to 1.0.6.

## [1.0.5] - 2026-12-31

- Built with the types of our JavaScript SDK 1.3.1. No change in the code.

## [1.0.4] - 2026-12-28

- Built with the types of our JavaScript SDK 1.3.0. No change in the code.

## [1.0.3] - 2026-12-26

- A check without an answer, or with one that cannot be read, has `can_retry` false: it may have used a credit.

## [1.0.2] - 2026-12-23

### Fixed

- A check is sent again only after a `429` or `503` of the API itself, with its error code and its request id: then
  nothing was charged. The error page of a proxy or gateway in between does not say whether the check ran, and a check
  sent twice can be charged twice. Such an address gets the error `unexpected_response`, and a list goes on with the
  next one.

## [1.0.1] - 2026-12-23

### Security

- Security fixes. Please update to 1.0.1.

## [1.0.0] - 2026-12-06

### Added

- Built ESM JavaScript with type declarations; the three tasks typed as Trigger.dev's `Task` (`EmailValidationTasks`),
  so `tasks.trigger<typeof validateList>(…)` types the payload.
- `emailValidationTasks()`: three `schemaTask`s for Trigger.dev SDK 4.x: `validateEmail` (one address), `validateList`
  (up to 10,000, in parts, retry-safe and resumable with a `listId`) and `validateListChunk` (one part, on its own
  queue).
- One attempt per check; 401/402/403 and the daily cap end the run with `AbortTaskRunError` (or stop the list);
  429/503 waited out with `wait.for` within `maxWaitSeconds`; idempotency keys made from a hash of each part, so no
  address is paid twice across retries and resumed runs.
- Per account (origin + key hash) and process: shared pauses, one request at a time per address, a short memo of
  definite verdicts that an `unknown` or a timeout never replaces.
- Payload checks value by value (arrays, comma lists, `null`, numbers, objects, links); a browser key refused; the key
  never in outputs, logs, metadata, idempotency keys or errors.
- `maxDuration` on the paying tasks (a part: `chunkSize` × `timeoutMs` + 60 s; one check: `timeoutMs` + 30 s) and
  `ttl: 0` on the parts, so neither the project's default `maxDuration` nor a queue ttl cuts a part short; `timeoutMs`
  below `checkTimeout` × 1000 + 2000 refused.
- A part that did not finish stops the list (one that never started is `not_sent`, nothing charged); a part cancelled
  in an earlier run of a `listId` is checked again under a key of its own; addresses sorted before they are cut into
  parts, so the order of a resumed list does not matter.
- A part's output (`ChunkOutput`) is read back through global idempotency keys for up to 30 days: a later change to
  its shape keeps reading this one.
