/**
 * The tasks' payloads, checked value by value. These are `schemaTask` custom parsers (Trigger.dev docs, "schemaTask":
 * a function that returns the parsed payload or throws): `.trigger()` throws at once on a bad payload, and a run whose
 * payload does not parse fails with `TaskPayloadParsedError` and is not retried, so nothing is sent.
 */
/** The most entries one list run takes (after comma lists are split). Larger lists: our bulk API. */
export declare const MAX_LIST = 10000;
export interface ValidateEmailPayload {
    /** The address to check. */
    email: string;
    /** Check again even when the address was checked in the last 12 months (costs 1 credit either way). */
    fresh?: boolean | undefined;
}
export interface ValidateListPayload {
    /**
     * The addresses: an array, or one string of addresses separated by commas, semicolons or line breaks (an array
     * entry holding several is split too). Entries that are not text, or not an address, are answered `not_an_address`
     * and never sent. At most {@link MAX_LIST}.
     */
    emails: string | readonly unknown[];
    /** Makes the list resumable across runs: a later run with the same listId reuses every finished part. */
    listId?: string | null | undefined;
    fresh?: boolean | undefined;
}
export interface ChunkPayload {
    emails: string[];
    fresh?: boolean | undefined;
    parentRunId: string;
}
/** The address as sent: trimmed; `null` when the value is not one (not text, empty, a link, no single @). */
export declare function asAddress(value: unknown): string | null;
export declare function parseValidateEmail(data: unknown): ValidateEmailPayload;
/** The entries of a parsed list payload: one per value given, in order, `null` for a value that is not text. */
export declare function listEntries(payload: ValidateListPayload): (string | null)[];
export declare function parseValidateList(data: unknown): ValidateListPayload;
export declare function parseChunk(data: unknown): ChunkPayload;
