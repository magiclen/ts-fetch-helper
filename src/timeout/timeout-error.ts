/** The kind of timeout that was exceeded. */
export type TimeoutErrorKind = "request" | "idle" | "response";

// Each message ends with the timeout, such as "within 1000 ms.".
const MESSAGE_PREFIXES: Readonly<Record<TimeoutErrorKind, string>> = {
    request: "The request did not finish within",
    idle: "No data was transferred within",
    response: "No response was received within",
};

/**
 * The error used when a request is aborted because `requestTimeout`, `idleTimeout`, or
 * `responseTimeout` is exceeded.
 */
export class TimeoutError extends Error {
    override readonly name = "TimeoutError";

    /** Which timeout was exceeded. */
    readonly kind: TimeoutErrorKind;

    /** The timeout in milliseconds. */
    readonly timeout: number;

    constructor(kind: TimeoutErrorKind, timeout: number) {
        super(`${MESSAGE_PREFIXES[kind]} ${timeout} ms.`);

        this.kind = kind;
        this.timeout = timeout;
    }
}

/**
 * Checks whether an error is a `TimeoutError` thrown because `requestTimeout`, `idleTimeout`, or
 * `responseTimeout` is exceeded.
 */
export const isTimeoutError = (error: unknown): error is TimeoutError =>
    error instanceof TimeoutError;

/**
 * Checks whether an error is an `AbortError`, which is thrown when a request is aborted by an
 * `AbortSignal` without a custom reason.
 */
export const isAbortError = (error: unknown): error is Error & { name: "AbortError" } =>
    error instanceof Error && error.name === "AbortError";
