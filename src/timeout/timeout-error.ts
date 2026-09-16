/** The kind of timeout that was exceeded. */
export type TimeoutErrorKind = "request" | "idle";

/** The error used when a request is aborted because `requestTimeout` or `idleTimeout` is exceeded. */
export class TimeoutError extends Error {
    override readonly name = "TimeoutError";

    /** Which timeout was exceeded. */
    readonly kind: TimeoutErrorKind;

    /** The timeout in milliseconds. */
    readonly timeout: number;

    constructor(kind: TimeoutErrorKind, timeout: number) {
        super(
            kind === "request"
                ? `The request did not finish within ${timeout} ms.`
                : `No data was received within ${timeout} ms.`,
        );

        this.kind = kind;
        this.timeout = timeout;
    }
}

/**
 * Checks whether an error is a `TimeoutError` thrown because `requestTimeout` or `idleTimeout` is
 * exceeded.
 */
export const isTimeoutError = (error: unknown): error is TimeoutError =>
    error instanceof TimeoutError;

/**
 * Checks whether an error is an `AbortError`, which is thrown when a request is aborted by an
 * `AbortSignal` without a custom reason.
 */
export const isAbortError = (error: unknown): error is Error =>
    error instanceof Error && error.name === "AbortError";
