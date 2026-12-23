import { keepAliveWith } from "./timeout/keep-alive.ts";
import { TimeoutAbort } from "./timeout/timeout-abort.ts";
import {
    convertsStreamToText,
    createRequestBodyStream,
    createResponseBodyStream,
    createStreamFromAsyncIterable,
    hasBody,
} from "./timeout/timeout-readable-stream.ts";
import { TimeoutResponse } from "./timeout/timeout-response.ts";

export { TimeoutError, isAbortError, isTimeoutError } from "./timeout/timeout-error.ts";
export type { TimeoutErrorKind } from "./timeout/timeout-error.ts";

/**
 * Timeout options for `timeoutFetch`.
 *
 * Use `null` or `undefined` to disable a timeout. `responseTimeout` is the exception, because
 * `undefined` lets `idleTimeout` cover its wait.
 */
export interface TimeoutOptions {
    /** The maximum time in milliseconds for the whole request, including reading the response body. */
    requestTimeout?: number | null | undefined;

    /**
     * The maximum time in milliseconds to wait for the next progress, such as sending a chunk of
     * the request body, receiving the response headers, or receiving a chunk of the response body.
     *
     * Upload progress is only seen when `fetch` takes the next chunk of a stream body, so use a
     * larger value for uploads. It does not cover the wait for the response headers if
     * `responseTimeout` is a number or `null`.
     */
    idleTimeout?: number | null | undefined;

    /**
     * The maximum time in milliseconds to wait for the response headers after the request is sent.
     *
     * For a stream body, it starts when `fetch` takes the last chunk. For other bodies, it starts
     * with the request, so it also covers the upload. The idle timer does not run during this wait.
     * This timeout does not limit the upload of a stream body, so also set `idleTimeout` or
     * `requestTimeout`.
     *
     * Leave it `undefined` to let `idleTimeout` cover this wait, or set it to `null` to wait
     * without a limit.
     */
    responseTimeout?: number | null | undefined;
}

/** Options for `timeoutFetch`. */
export type TimeoutRequestInit = Omit<RequestInit, "body" | "duplex"> &
    TimeoutOptions & {
        /** The request body. An `AsyncIterable` such as a Node.js `Readable` is also accepted. */
        body?: RequestInit["body"] | AsyncIterable<Uint8Array>;

        /** It must be `"half"` when the body is a stream. It is set automatically if omitted. */
        duplex?: "half";
    };

// the maximum delay of `setTimeout`
const MAX_TIMEOUT = 2_147_483_647;

const validateTimeout = (name: string, timeout: number | null | undefined): number | undefined => {
    if (timeout === null || typeof timeout === "undefined") {
        return undefined;
    }

    // JavaScript callers can pass any type.
    if (typeof timeout !== "number") {
        throw new TypeError(
            `\`${name}\` must be a number, null, or undefined, but its type is ${typeof timeout}.`,
        );
    }

    if (!(timeout >= 0 && timeout <= MAX_TIMEOUT)) {
        throw new RangeError(`\`${name}\` must be from 0 to ${MAX_TIMEOUT}, but it is ${timeout}.`);
    }

    return timeout;
};

const isReadableStream = (value: unknown): value is ReadableStream<Uint8Array> =>
    value instanceof ReadableStream;

const isAsyncIterable = (value: unknown): value is AsyncIterable<Uint8Array> =>
    typeof value === "object" && value !== null && Symbol.asyncIterator in value;

/**
 * Performs a `fetch` request with optional request, idle, and response timeouts.
 *
 * The returned `Response` can be used as usual. If the body is not going to be read, call
 * `response.body?.cancel()` to release the connection and the timers.
 *
 * @throws {TimeoutError} If `requestTimeout`, `idleTimeout`, or `responseTimeout` is exceeded. The
 *   body methods of the response can also throw it.
 * @throws {TypeError} If a timeout is not a number, `null`, or `undefined`, if the body is already
 *   read, or if the runtime cannot send a stream body.
 * @throws {RangeError} If a timeout is not from 0 to 2147483647.
 */
export const timeoutFetch = async (
    input: string | URL | Request,
    init: TimeoutRequestInit = {},
): Promise<Response> => {
    const { requestTimeout, idleTimeout, responseTimeout, body, duplex, ...rest } = init;

    const validRequestTimeout = validateTimeout("requestTimeout", requestTimeout);
    const validIdleTimeout = validateTimeout("idleTimeout", idleTimeout);
    // `null` must stay different from `undefined` here, because `undefined` lets the idle timer cover the wait.
    const validResponseTimeout =
        responseTimeout === null ? null : validateTimeout("responseTimeout", responseTimeout);

    let requestBody: RequestInit["body"] =
        isReadableStream(body) || !isAsyncIterable(body)
            ? body
            : createStreamFromAsyncIterable(body);

    if (isReadableStream(requestBody) && convertsStreamToText()) {
        throw new TypeError(
            "This runtime cannot send a stream as the request body. Use a `Blob` or a `File` instead.",
        );
    }

    const requestInit: RequestInit & { duplex?: "half" } = {
        ...rest,
        duplex: duplex ?? (isReadableStream(requestBody) ? "half" : undefined),
    };

    if (
        typeof validRequestTimeout === "undefined" &&
        typeof validIdleTimeout === "undefined" &&
        typeof validResponseTimeout !== "number"
    ) {
        requestInit.body = requestBody;

        return fetch(input, requestInit);
    }

    // Like `fetch`, `init.signal` replaces the signal of a `Request`, even if it is `null`.
    const callerSignal =
        typeof rest.signal === "undefined" && input instanceof Request ? input.signal : rest.signal;

    const timeoutAbort = new TimeoutAbort(
        validRequestTimeout,
        validIdleTimeout,
        validResponseTimeout,
        callerSignal ?? undefined,
    );
    const { signal } = timeoutAbort;

    // In Node.js, the signal of a `Request` stops working when the `Request` is garbage collected.
    if (input instanceof Request) {
        keepAliveWith(timeoutAbort, input);
    }

    requestInit.signal = signal;

    let response: Response;

    try {
        // This throws if the body is locked or already read, so the timers have to be stopped in `catch`.
        if (isReadableStream(requestBody)) {
            requestBody = createRequestBodyStream(requestBody, timeoutAbort);

            // The idle timer covers the time until `fetch` takes the first chunk.
            timeoutAbort.resetIdleTimeout();
        } else {
            // Other bodies have no upload progress, so the wait for the response headers starts with the request.
            timeoutAbort.waitForResponse();
        }

        requestInit.body = requestBody;

        response = await fetch(input, requestInit);
    } catch (error) {
        const reason: unknown = signal.aborted ? signal.reason : error;

        timeoutAbort.cancel(reason);

        throw reason;
    }

    timeoutAbort.endResponseWait();

    if (!hasBody(response)) {
        timeoutAbort.endResponse();

        return response;
    }

    return new TimeoutResponse(response, createResponseBodyStream(response, timeoutAbort));
};
