import type { TimeoutAbort } from "./timeout-abort.ts";

/**
 * Wraps a request body so that the idle timer is restarted each time `fetch` takes a chunk.
 *
 * The wait for the response headers starts when `fetch` takes the last chunk.
 *
 * Only a running idle timer is restarted, so the upload never starts it while the consumer is busy
 * with the response.
 */
export const createRequestBodyStream = (
    source: ReadableStream<Uint8Array>,
    timeoutAbort: TimeoutAbort,
): ReadableStream<Uint8Array> => {
    const reader = source.getReader();

    return new ReadableStream<Uint8Array>(
        {
            pull: async (controller): Promise<void> => {
                const result = await reader.read();

                if (result.done) {
                    timeoutAbort.waitForResponse();

                    controller.close();
                } else {
                    timeoutAbort.refreshIdleTimeout();

                    controller.enqueue(result.value);
                }
            },
            cancel: (reason): Promise<void> => reader.cancel(reason),
        },
        { highWaterMark: 0 },
    );
};

/**
 * Wraps a response body so that the idle timer only runs while waiting for data from the network.
 *
 * All timers are stopped when the body ends, fails, or is canceled.
 */
export const createResponseBodyStream = (
    source: ReadableStream<Uint8Array<ArrayBuffer>>,
    timeoutAbort: TimeoutAbort,
): ReadableStream<Uint8Array<ArrayBuffer>> => {
    // The reader is created on the first read.
    // An unread body stays unlocked, so the runtime can still cancel it when the response is garbage collected.
    let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;

    return new ReadableStream(
        {
            // A byte stream supports BYOB readers, like the body of a normal response.
            type: "bytes",
            pull: async (controller): Promise<void> => {
                reader ??= source.getReader();

                timeoutAbort.resetIdleTimeout();

                let result: ReadableStreamReadResult<Uint8Array<ArrayBuffer>>;

                try {
                    result = await reader.read();
                } catch (error) {
                    timeoutAbort.dispose();

                    const { signal } = timeoutAbort;

                    // Prefer the abort reason, so a timeout is reported as a `TimeoutError` in every runtime.
                    throw signal.aborted ? (signal.reason as unknown) : error;
                }

                timeoutAbort.clearIdleTimeout();

                if (result.done) {
                    timeoutAbort.dispose();

                    controller.close();
                } else if (result.value.byteLength > 0) {
                    // A byte stream throws when an empty chunk is enqueued.
                    controller.enqueue(result.value);
                }
            },
            cancel: async (reason): Promise<void> => {
                timeoutAbort.dispose();

                await (reader ?? source).cancel(reason);
            },
        },
        { highWaterMark: 0 },
    );
};

/** Creates a `ReadableStream` from an `AsyncIterable`, such as a Node.js `Readable`. */
export const createStreamFromAsyncIterable = (
    iterable: AsyncIterable<Uint8Array>,
): ReadableStream<Uint8Array> => {
    const iterator = iterable[Symbol.asyncIterator]();

    return new ReadableStream<Uint8Array>(
        {
            pull: async (controller): Promise<void> => {
                const result = await iterator.next();

                if (result.done === true) {
                    controller.close();
                } else {
                    controller.enqueue(result.value);
                }
            },
            cancel: async (reason): Promise<void> => {
                await iterator.return?.(reason);
            },
        },
        { highWaterMark: 0 },
    );
};
