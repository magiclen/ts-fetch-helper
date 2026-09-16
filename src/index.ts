import { TimeoutAbort } from "./timeout/timeout-abort.ts";
import {
    createRequestBodyStream,
    createResponseBodyStream,
    createStreamFromAsyncIterable,
} from "./timeout/timeout-readable-stream.ts";
import { TimeoutResponse } from "./timeout/timeout-response.ts";

export { TimeoutError, isAbortError, isTimeoutError } from "./timeout/timeout-error.ts";
export type { TimeoutErrorKind } from "./timeout/timeout-error.ts";

/** Timeout options for `timeoutFetch`. Use `null` or `undefined` to disable a timeout. */
export interface TimeoutOptions {
    /** The maximum time in milliseconds for the whole request, including reading the response body. */
    requestTimeout?: number | null;

    /**
     * The maximum time in milliseconds to wait for the next progress, such as sending a chunk of
     * the request body, receiving the response headers, or receiving a chunk of the response body.
     */
    idleTimeout?: number | null;
}

/** Options for `timeoutFetch`. */
export type TimeoutRequestInit = Omit<RequestInit, "body" | "duplex"> &
    TimeoutOptions & {
        /** The request body. An `AsyncIterable` such as a Node.js `Readable` is also accepted. */
        body?: BodyInit | AsyncIterable<Uint8Array> | null;

        /** It must be `"half"` when the body is a stream. It is set automatically if omitted. */
        duplex?: "half";
    };

// the maximum delay of `setTimeout`
const MAX_TIMEOUT = 2_147_483_647;

const validateTimeout = (name: string, timeout: number | null | undefined): number | undefined => {
    if (typeof timeout !== "number") {
        return undefined;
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
 * Performs a `fetch` request with optional request and idle timeouts.
 *
 * The returned `Response` can be used as usual. If the body is not going to be read, call
 * `response.body?.cancel()` to release the connection and the timers.
 *
 * @throws {TimeoutError} If `requestTimeout` or `idleTimeout` is exceeded. The body methods of the
 *   response can also throw it.
 * @throws {RangeError} If a timeout is not from 0 to 2147483647.
 */
export const timeoutFetch = async (
    input: RequestInfo | URL,
    init: TimeoutRequestInit = {},
): Promise<Response> => {
    const { requestTimeout, idleTimeout, body, duplex, ...rest } = init;

    const validRequestTimeout = validateTimeout("requestTimeout", requestTimeout);
    const validIdleTimeout = validateTimeout("idleTimeout", idleTimeout);

    let requestBody: BodyInit | null | undefined =
        isReadableStream(body) || !isAsyncIterable(body)
            ? body
            : createStreamFromAsyncIterable(body);

    const requestInit: RequestInit & { duplex?: "half" } = {
        ...rest,
        duplex: duplex ?? (isReadableStream(requestBody) ? "half" : undefined),
    };

    if (typeof validRequestTimeout === "undefined" && typeof validIdleTimeout === "undefined") {
        requestInit.body = requestBody;

        return fetch(input, requestInit);
    }

    const timeoutAbort = new TimeoutAbort(validRequestTimeout, validIdleTimeout);

    const signals = [timeoutAbort.signal];

    if (typeof rest.signal === "object" && rest.signal !== null) {
        signals.push(rest.signal);
    }

    // `init.signal` replaces the signal of a `Request`, so it has to be combined as well
    if (input instanceof Request) {
        signals.push(input.signal);
    }

    const signal = AbortSignal.any(signals);

    if (signal.aborted) {
        timeoutAbort.dispose();
    } else {
        signal.addEventListener(
            "abort",
            () => {
                timeoutAbort.dispose();
            },
            { once: true },
        );
    }

    if (isReadableStream(requestBody)) {
        requestBody = createRequestBodyStream(requestBody, timeoutAbort);
    }

    requestInit.body = requestBody;
    requestInit.signal = signal;

    timeoutAbort.resetIdleTimeout();

    let response: Response;

    try {
        response = await fetch(input, requestInit);
    } catch (error) {
        timeoutAbort.dispose();

        throw signal.aborted ? (signal.reason as unknown) : error;
    }

    timeoutAbort.clearIdleTimeout();

    if (response.body === null) {
        timeoutAbort.dispose();

        return response;
    }

    return new TimeoutResponse(
        response,
        createResponseBodyStream(response.body, timeoutAbort, signal),
    );
};
