import assert from "node:assert/strict";
import { buffer } from "node:stream/consumers";
import { describe, it } from "node:test";

import {
    TimeoutAbort,
    createTimeoutReadableStream,
    isAbortError,
    timeoutFetch,
} from "../src/index.ts";

const sleep = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => {
        setTimeout(resolve, milliseconds);
    });

const TEST_URL = "https://google.com";

const getBody = (response: {
    body: ReadableStream<Uint8Array> | null;
}): ReadableStream<Uint8Array> => {
    if (response.body === null) {
        throw new Error("the response has no body");
    }

    return response.body;
};

describe("with Fetch API", () => {
    it("TimeoutAbort should work", async () => {
        await fetch(TEST_URL);

        {
            const timeoutAbort = new TimeoutAbort();

            await fetch(TEST_URL, { signal: timeoutAbort.signal });
        }

        {
            const timeoutAbort = new TimeoutAbort(0);

            await assert.rejects(fetch(TEST_URL, { signal: timeoutAbort.signal }), DOMException);
        }
    });

    it("TimeoutReadableStream should work", async () => {
        {
            const response = await fetch(TEST_URL);

            await buffer(getBody(response));
        }

        {
            const timeoutAbort = new TimeoutAbort();

            const response = await fetch(TEST_URL, { signal: timeoutAbort.signal });

            await buffer(
                createTimeoutReadableStream(getBody(response), timeoutAbort, undefined, true),
            );
        }

        {
            const timeoutAbort = new TimeoutAbort();

            const response = await fetch(TEST_URL, { signal: timeoutAbort.signal });

            await assert.rejects(
                buffer(createTimeoutReadableStream(getBody(response), timeoutAbort, 1, true)),
                DOMException,
            );
        }
    });
});

describe("with Timeout Fetch API", () => {
    it("send", async () => {
        await timeoutFetch(TEST_URL);

        await assert.rejects(timeoutFetch(TEST_URL, { requestTimeout: 0 }), DOMException);
        await assert.rejects(timeoutFetch(TEST_URL, { idleTimeout: 0 }), DOMException);
    });

    it("receive", { timeout: 10000 }, async () => {
        {
            const response = await timeoutFetch(TEST_URL);

            await sleep(3000);

            await buffer(getBody(response));
        }

        {
            const response = await timeoutFetch(TEST_URL, { requestTimeout: 3000 });

            await sleep(3000);

            await assert.rejects(buffer(getBody(response)), DOMException);
        }
    });
});

describe("isAbortError", () => {
    it("send", async () => {
        await assert.rejects(timeoutFetch(TEST_URL, { requestTimeout: 0 }), (error: Error) =>
            isAbortError(error),
        );
    });

    it("receive", { timeout: 7000 }, async () => {
        const response = await timeoutFetch(TEST_URL, { requestTimeout: 3000 });

        await sleep(3000);

        await assert.rejects(buffer(getBody(response)), (error: Error) => isAbortError(error));
    });
});

describe("cancelBody", () => {
    it("close", async () => {
        const response = await timeoutFetch(TEST_URL, { requestTimeout: 100000 });

        await response.cancelBody();
    });
});
