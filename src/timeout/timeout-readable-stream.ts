import type { TimeoutAbort } from "./timeout-abort.ts";

type ResponseWithBody = Response & { readonly body: ReadableStream<Uint8Array<ArrayBuffer>> };

/** Checks whether a response has a body. */
export const hasBody = (response: Response): response is ResponseWithBody => response.body !== null;

let streamToText: boolean | undefined;

/**
 * Checks whether this runtime sends the text `[object ReadableStream]` instead of the content of a
 * stream body, such as Firefox before 162.
 */
export const convertsStreamToText = (): boolean => {
    if (typeof streamToText === "undefined") {
        const init: RequestInit & { duplex: "half" } = {
            method: "POST",
            body: new ReadableStream(),
            duplex: "half",
        };

        // Only a text body sets `Content-Type`.
        streamToText = new Request("https://localhost", init).headers.has("Content-Type");
    }

    return streamToText;
};

/**
 * Wraps a request body so that the idle timer is restarted each time `fetch` asks for a chunk and
 * each time the source produces one.
 *
 * The wait for the response headers starts when `fetch` takes the last chunk. The source is
 * canceled if the request fails or is aborted during the upload.
 *
 * Only a running idle timer is restarted, so the upload never starts it while the consumer is busy
 * with the response.
 *
 * @throws {TypeError} If the source is locked or already read.
 */
export const createRequestBodyStream = (
    source: ReadableStream<Uint8Array>,
    timeoutAbort: TimeoutAbort,
): ReadableStream<Uint8Array> => {
    // `Response` throws if the source is already read. The wrapper would hide that from `fetch`, and only the rest would be sent.
    void new Response(source);

    const reader = source.getReader();

    let stopped = false;

    return new ReadableStream<Uint8Array>(
        {
            start: (controller): void => {
                timeoutAbort.startUpload((reason) => {
                    // The server must not take a partial body as a complete one, so never close the upload here.
                    if (timeoutAbort.responded) {
                        // Do not fail the upload either, because Node.js ends the body normally in HTTP/2 if the response has ended.
                        stopped = true;
                    } else {
                        controller.error(reason);
                    }

                    // The request already fails with `reason`, so an error from the source is not needed.
                    reader.cancel(reason).catch(() => undefined);
                });
            },
            pull: async (controller): Promise<void> => {
                // `fetch` asks for a chunk after it has sent the previous one, so this is also progress.
                timeoutAbort.refreshIdleTimeout();

                const result = await reader.read();

                if (stopped) {
                    return;
                }

                if (result.done) {
                    timeoutAbort.endUpload();
                    timeoutAbort.waitForResponse();

                    controller.close();
                } else {
                    timeoutAbort.refreshIdleTimeout();

                    controller.enqueue(result.value);
                }
            },
            cancel: async (reason): Promise<void> => {
                timeoutAbort.endUpload();

                await reader.cancel(reason);
            },
        },
        { highWaterMark: 0 },
    );
};

interface BodySource {
    pull: (controller: ReadableStreamController<Uint8Array<ArrayBuffer>>) => Promise<void>;
    cancel: (reason: unknown) => Promise<void>;
}

// A byte stream supports BYOB readers, like the body of a normal response.
const createByteStream = (source: BodySource): ReadableStream<Uint8Array<ArrayBuffer>> => {
    try {
        return new ReadableStream({ ...source, type: "bytes" }, { highWaterMark: 0 });
    } catch {
        // Safari before 26.4 does not support byte streams.
        return new ReadableStream(source, { highWaterMark: 0 });
    }
};

/**
 * Wraps a response body so that the idle timer only runs while waiting for data from the network.
 *
 * All timers are stopped when the body fails or is canceled. They are also stopped when the body
 * ends, unless the upload is not finished.
 */
export const createResponseBodyStream = (
    response: ResponseWithBody,
    timeoutAbort: TimeoutAbort,
): ReadableStream<Uint8Array<ArrayBuffer>> => {
    // The reader is created on the first read.
    // An unread body stays unlocked, so the runtime can still cancel it when the response is garbage collected.
    // Keep using `response` below, otherwise that can also happen while the returned stream is still in use.
    let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;

    return createByteStream({
        pull: async (controller): Promise<void> => {
            reader ??= response.body.getReader();

            timeoutAbort.resetIdleTimeout();

            let result: ReadableStreamReadResult<Uint8Array<ArrayBuffer>>;

            try {
                // `pull` is not called again until a chunk is enqueued, so skip empty chunks here.
                do {
                    // oxlint-disable-next-line no-await-in-loop
                    result = await reader.read();
                } while (!result.done && result.value.byteLength === 0);
            } catch (error) {
                const { signal } = timeoutAbort;

                // Prefer the abort reason, so a timeout is reported as a `TimeoutError` in every runtime.
                const reason: unknown = signal.aborted ? signal.reason : error;

                timeoutAbort.cancel(reason);

                throw reason;
            }

            timeoutAbort.clearIdleTimeout();

            if (result.done) {
                timeoutAbort.endResponse();

                controller.close();

                // A pending BYOB read does not end without this.
                if ("byobRequest" in controller) {
                    controller.byobRequest?.respond(0);
                }
            } else {
                const { value } = result;

                // A byte stream takes the whole buffer away, so copy a chunk which only uses a part of it.
                controller.enqueue(
                    value.byteLength === value.buffer.byteLength ? value : new Uint8Array(value),
                );
            }
        },
        cancel: async (reason): Promise<void> => {
            timeoutAbort.cancel(reason);

            await (reader ?? response.body).cancel(reason);
        },
    });
};

const isDestroyable = (value: object): value is { destroy: () => void } =>
    "destroy" in value && typeof value.destroy === "function";

const isEventEmitter = (
    value: object,
): value is { on: (event: string, listener: () => void) => void } =>
    "on" in value && typeof value.on === "function";

/**
 * Creates a `ReadableStream` from an `AsyncIterable`, such as a Node.js `Readable`.
 *
 * @throws {TypeError} If the iterable is a Node.js `Readable` which is already read.
 */
export const createStreamFromAsyncIterable = (
    iterable: AsyncIterable<Uint8Array>,
): ReadableStream<Uint8Array> => {
    // The iterator of a used `Readable` just ends, so an empty body would be sent.
    if ("readableDidRead" in iterable && iterable.readableDidRead === true) {
        throw new TypeError("The request body is already read.");
    }

    // If the request fails before the body is read, an `error` event without a listener would end the Node.js process.
    if (isEventEmitter(iterable)) {
        iterable.on("error", () => undefined);
    }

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
                // `return` waits for a pending `next`, so it cannot stop a Node.js `Readable` which is stuck.
                if (isDestroyable(iterable)) {
                    iterable.destroy();
                } else {
                    await iterator.return?.(reason);
                }
            },
        },
        { highWaterMark: 0 },
    );
};
