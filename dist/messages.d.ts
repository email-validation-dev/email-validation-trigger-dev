/**
 * What a run's output says when an address got no verdict: our own fixed text per code, never the API's message, the
 * key or the address. An item without `status` is never a verdict: a timeout, a lost connection or a refusal says
 * nothing about whether the address can receive mail.
 */
/** Why an address has no verdict. */
export interface ItemError {
    code: string;
    message: string;
    /** Sending it again later may give an answer, and this try cost nothing (our tasks never send it again by themselves). */
    can_retry: boolean;
    /** The request may have reached the service and used a credit (a timeout, a lost connection, a 5xx). */
    may_have_used_credit: boolean;
    retry_after_seconds: number | null;
    http_status: number | null;
    request_id: string | null;
}
export declare function itemError(code: string, extra?: {
    httpStatus?: number | null;
    requestId?: string | null;
    retryAfterSeconds?: number | null;
}): ItemError;
