import { type ValidationResult } from '@email-validation/sdk';
import { type ItemError } from './messages.ts';
export declare const USER_AGENT = "email-validation-trigger-dev/1.0.7 (email-validation-js/1.3.2)";
/** A browser key works only from the pages of its allowed origins, never from a server (or a Trigger.dev run). */
export declare const BROWSER_KEY: RegExp;
/** The four definite verdicts; `unknown` is an answer, not a verdict. */
export declare const DEFINITE: readonly string[];
/** The API's codes for a refusal that ran no check and passes after a wait (`auto_retry`). */
export declare const RETRY_CODES: readonly string[];
/** Seconds a 429 or 503 pauses an account when the answer has no `Retry-After`. */
export declare const DEFAULT_PAUSE_SECONDS = 30;
/** Seconds a 401, 402 or 403 (or the key's daily cap) stops further checks of the account in this process. */
export declare const STOP_SECONDS = 60;
export declare function checkedOrigin(baseUrl: string): string;
/** The transport the SDK gets: the configured origin only, our User-Agent, redirects never followed. */
export declare function taggedFetch(origin: string, base: typeof globalThis.fetch | undefined): typeof globalThis.fetch;
/** A checked item: a verdict (`checked: true`) or the reason there is none. `definite` is false for `unknown`. */
export type CheckItem = {
    email: string;
    checked: true;
    definite: boolean;
    result: ValidationResult;
} | {
    email: string | null;
    checked: false;
    error: ItemError;
};
/** What one check gives: an item, or a stop that ends every check of this account for now. */
export type CheckOutcome = {
    stop: false;
    item: CheckItem;
} | {
    stop: true;
    item: CheckItem & {
        checked: false;
    };
};
/** Test hook: forgets every pause, in-flight check and remembered verdict. */
export declare function resetAccounts(): void;
export interface ClientSettings {
    apiKey: string;
    origin: string;
    /** Seconds the service may spend on a check (5–15). */
    checkTimeout: number;
    /** Milliseconds this process waits for the answer (1–60000). */
    timeoutMs: number;
    fetch?: typeof globalThis.fetch | undefined;
}
export interface CheckSettings {
    fresh: boolean;
    /** Seconds this run may still spend waiting out 429/503 pauses; the check lowers it as it waits. */
    budget: {
        seconds: number;
    };
    /** Trigger.dev's `wait.for`: a pause of a few seconds or longer is checkpointed, not billed. */
    wait: (seconds: number) => Promise<void>;
    signal?: AbortSignal | undefined;
}
/** The account a key belongs to, as a map key: the origin and a hash of the key (never the key itself). */
export declare function accountId(origin: string, apiKey: string): string;
/** Checks one address (already checked to look like one), waiting out 429/503 pauses within the run's budget. */
export declare function checkAddress(settings: ClientSettings, email: string, options: CheckSettings): Promise<CheckOutcome>;
/**
 * The same mailbox, as far as the memo and the list's de-duplication go: the domain in lower case, the part before the
 * `@` as it is (its case may name another mailbox). A domain that then holds a final sigma or is not in NFC keeps a key
 * of its own: as typed, with a space.
 */
export declare function memoKeyOf(email: string): string;
