/**
 * Ready-made Trigger.dev tasks that check email addresses with the email-validation.org API.
 *
 * `emailValidationTasks()` makes three tasks with `schemaTask` (Trigger.dev SDK 4.x): export all three from a
 * file in your Trigger.dev `dirs` so they are indexed.
 * - `validateEmail`: one address. One request; never retried by Trigger.dev (`retry.maxAttempts: 1`), because a check
 *   that got no answer may have been charged. A 429 or 503 (never charged) is waited out with `wait.for` and sent
 *   again. A refused key, an empty account, a key without the permission or at its daily cap ends the run with
 *   `AbortTaskRunError` (no retries).
 * - `validateList`: a list, in parts of `chunkSize` addresses, each part a `validateListChunk` run started with
 *   `triggerAndWait` and an idempotency key made from that part's addresses. A retried list run, or a new run with the
 *   same `listId`, gets the finished parts back from Trigger.dev instead of checking them again, so no address is paid
 *   twice; it checks only what is left. The list run itself sends nothing, so it may retry.
 * - `validateListChunk`: one part, address by address, on a queue of its own (`listConcurrencyLimit`, default 1), so
 *   lists wait their turn instead of tripping the rate limit. Never retried by Trigger.dev, never expired in its queue
 *   (`ttl: 0`), and a `maxDuration` long enough for every check of the part to run to its timeout, so the project's
 *   default never kills a part halfway (its checks paid, its answers lost).
 *
 * Docs used: https://trigger.dev/docs/tasks/schemaTask, /docs/errors-retrying, /docs/idempotency, /docs/wait-for,
 * /docs/triggering, /docs/queue-concurrency (the package notes, "Trigger.dev conventions").
 */
import { type Task } from '@trigger.dev/sdk';
import { type CheckItem } from './check.ts';
import { type ChunkPayload, type ValidateEmailPayload, type ValidateListPayload } from './payload.ts';
export { type CheckItem, DEFINITE, USER_AGENT } from './check.ts';
export type { ItemError } from './messages.ts';
export { type ChunkPayload, MAX_LIST, type ValidateEmailPayload, type ValidateListPayload } from './payload.ts';
export { VERSION } from './version.ts';
export interface EmailValidationTaskOptions {
    /** The tasks' ids: `<idPrefix>.validate-email`, `.validate-list`, `.validate-list-chunk` (default `email-validation`). */
    idPrefix?: string | undefined;
    /**
     * Your API key, a server key (`ev_live_…`). Default: the `EV_API_KEY` environment variable of the Trigger.dev
     * environment, read when a run starts (never at indexing time). A browser key is refused.
     */
    apiKey?: string | undefined;
    /** `us` (default) or `eu` (`https://api-eu.email-validation.org`, EU data residency; the same key works). */
    region?: 'us' | 'eu' | undefined;
    /** Instead of `region`: our US or EU origin, or plain `http://localhost…` for local testing. */
    baseUrl?: string | undefined;
    /** Seconds the service may spend on a check: a whole number from 5 to 15 (default 10). */
    checkTimeout?: number | undefined;
    /**
     * Milliseconds a run waits for one answer: a whole number up to 60000 and at least `checkTimeout` × 1000 + 2000
     * (default 15000), so an answer the service sends in time is never thrown away after it was charged.
     */
    timeoutMs?: number | undefined;
    /** Seconds one run may spend waiting out 429/503 pauses: a whole number from 0 to 86400 (default 3600). */
    maxWaitSeconds?: number | undefined;
    /** Addresses per `validateListChunk` run: a whole number from 1 to 1000 (default 50). */
    chunkSize?: number | undefined;
    /** How many `validateEmail` runs may run at once (default 10). */
    concurrencyLimit?: number | undefined;
    /** How many `validateListChunk` runs may run at once, across all lists (default 1). */
    listConcurrencyLimit?: number | undefined;
    /** Replaces the global `fetch` under the checks (a proxy, or a test's stub). */
    fetch?: typeof globalThis.fetch | undefined;
}
/** Why a list stopped early: the code of the answer that stopped it (no key, no address in it). */
export interface ListStop {
    code: string;
    message: string;
    http_status: number | null;
    request_id: string | null;
    retry_after_seconds: number | null;
}
export type ListItem = CheckItem & {
    index: number;
    input: string | null;
};
export interface ListOutput {
    list_id: string | null;
    /** Entries given (after comma lists were split). */
    total: number;
    /** Distinct addresses sent (or to be sent): the same address twice is checked once. */
    unique_addresses: number;
    /** Every address has an answer (a verdict or an error); false after a stop or a failed part. */
    complete: boolean;
    stopped: ListStop | null;
    counts: Record<'valid' | 'invalid' | 'catch_all' | 'unknown' | 'disposable' | 'not_checked' | 'not_an_address', number>;
    items: ListItem[];
}
/**
 * A part's output. Read back by later runs through a global idempotency key (up to 30 days), so a change to this shape
 * must keep `readChunk` reading the older one.
 */
export interface ChunkOutput {
    parentRunId: string;
    items: CheckItem[];
    stopped: ListStop | null;
    /** The addresses not answered because of the stop (nothing charged for them). */
    remaining: string[];
}
/** Seconds a part may run: every check to its timeout, plus a margin (waits do not count towards it). */
export declare function chunkMaxDuration(chunkSize: number, timeoutMs: number): number;
/** Seconds a single check may run: one request to its timeout, plus a margin. */
export declare function emailMaxDuration(timeoutMs: number): number;
/** Margin between the service's own check timeout and the time a run waits for its answer. */
export declare const TIMEOUT_MARGIN_MS = 2000;
/**
 * The three tasks, typed as Trigger.dev's `Task` (what every task, `schemaTask`'s included, is), so the declarations
 * name only `Task` from `@trigger.dev/sdk` and `tasks.trigger<typeof validateList>(…)` types the payload.
 */
export interface EmailValidationTasks {
    validateEmail: Task<string, ValidateEmailPayload, CheckItem>;
    validateList: Task<string, ValidateListPayload, ListOutput>;
    validateListChunk: Task<string, ChunkPayload, ChunkOutput>;
}
export declare function emailValidationTasks(options?: EmailValidationTaskOptions): EmailValidationTasks;
