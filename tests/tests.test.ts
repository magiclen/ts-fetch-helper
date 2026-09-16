import assert from "node:assert/strict";
import type { Server } from "node:http";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { after, before, describe, it } from "node:test";

import { isAbortError, isTimeoutError, timeoutFetch } from "../src/index.ts";

const sleep = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => {
        setTimeout(resolve, milliseconds);
    });

const getReader = (response: Response): ReadableStreamDefaultReader<Uint8Array> => {
    if (response.body === null) {
        throw new Error("the response has no body");
    }

    return response.body.getReader();
};

let server: Server;
let baseURL: string;

before(async () => {
    server = createServer((req, res) => {
        const timers: ReturnType<typeof setTimeout>[] = [];

        res.on("close", () => {
            for (const timer of timers) {
                clearTimeout(timer);
            }
        });

        switch (req.url) {
            case "/text":
                res.end("hello");
                break;
            case "/json":
                res.setHeader("content-type", "application/json");
                res.end(JSON.stringify({ hello: "world" }));
                break;
            case "/redirect":
                res.writeHead(302, { location: "/text" });
                res.end();
                break;
            case "/no-content":
                res.writeHead(204);
                res.end();
                break;
            case "/delay-headers":
                timers.push(
                    setTimeout(() => {
                        res.end("late");
                    }, 1000),
                );
                break;
            case "/chunks":
            case "/slow-chunks": {
                // 5 chunks, one every 20 ms (or 200 ms)
                const interval = req.url === "/chunks" ? 20 : 200;

                res.flushHeaders();

                for (let i = 0; i < 5; i++) {
                    timers.push(
                        setTimeout(
                            () => {
                                if (i < 4) {
                                    res.write(String(i));
                                } else {
                                    res.end(String(i));
                                }
                            },
                            interval * (i + 1),
                        ),
                    );
                }
                break;
            }
            case "/stall":
                // send one chunk and never end the response
                res.write("first");
                break;
            case "/echo":
                req.pipe(res);
                break;
            default:
                res.writeHead(404);
                res.end();
        }
    });

    await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
    });

    const address = server.address();

    if (typeof address !== "object" || address === null) {
        throw new Error("the server is not listening on a TCP port");
    }

    baseURL = `http://127.0.0.1:${address.port}`;
});

after(() => {
    server.closeAllConnections();
    server.close();
});

describe("timeoutFetch", () => {
    it("without timeouts", async () => {
        const response = await timeoutFetch(`${baseURL}/text`);

        assert.equal("hello", await response.text());
    });

    it("response", async () => {
        {
            const response = await timeoutFetch(`${baseURL}/json`, { requestTimeout: 1000 });

            assert.ok(response instanceof Response);
            assert.deepEqual({ hello: "world" }, await response.json());
        }

        {
            const response = await timeoutFetch(`${baseURL}/redirect`, { requestTimeout: 1000 });

            assert.equal(true, response.redirected);
            assert.equal(`${baseURL}/text`, response.url);

            const cloned = response.clone();

            assert.equal(`${baseURL}/text`, cloned.url);
            assert.equal("hello", await cloned.text());
            assert.equal("hello", await response.text());
        }

        {
            const response = await timeoutFetch(`${baseURL}/no-content`, { requestTimeout: 1000 });

            assert.equal(204, response.status);
            assert.equal(null, response.body);
        }
    });
});

describe("requestTimeout", () => {
    it("send", async () => {
        await timeoutFetch(`${baseURL}/text`, { requestTimeout: 1000 });

        await assert.rejects(
            timeoutFetch(`${baseURL}/delay-headers`, { requestTimeout: 100 }),
            (error) => isTimeoutError(error) && error.kind === "request",
        );
    });

    it("receive", async () => {
        {
            const response = await timeoutFetch(`${baseURL}/chunks`, { requestTimeout: 1000 });

            assert.equal("01234", await response.text());
        }

        {
            const response = await timeoutFetch(`${baseURL}/slow-chunks`, { requestTimeout: 500 });

            await assert.rejects(
                response.text(),
                (error) => isTimeoutError(error) && error.kind === "request",
            );
        }
    });
});

describe("idleTimeout", () => {
    it("send", async () => {
        await timeoutFetch(`${baseURL}/text`, { idleTimeout: 1000 });

        await assert.rejects(
            timeoutFetch(`${baseURL}/delay-headers`, { idleTimeout: 100 }),
            (error) => isTimeoutError(error) && error.kind === "idle",
        );
    });

    it("receive", async () => {
        {
            const response = await timeoutFetch(`${baseURL}/chunks`, { idleTimeout: 1000 });

            assert.equal("01234", await response.text());
        }

        {
            const response = await timeoutFetch(`${baseURL}/stall`, { idleTimeout: 100 });

            await assert.rejects(
                response.text(),
                (error) => isTimeoutError(error) && error.kind === "idle",
            );
        }
    });

    it("slow consumer", async () => {
        const response = await timeoutFetch(`${baseURL}/chunks`, { idleTimeout: 200 });

        // wait until all chunks have arrived, so the time is spent by the consumer instead of the network
        await sleep(300);

        const reader = getReader(response);

        for (;;) {
            const { done } = await reader.read();

            if (done) {
                break;
            }

            await sleep(300);
        }
    });
});

describe("signal", () => {
    it("abort", async () => {
        const controller = new AbortController();

        const response = await timeoutFetch(`${baseURL}/stall`, {
            requestTimeout: 60000,
            signal: controller.signal,
        });

        const reader = getReader(response);

        await reader.read();

        controller.abort();

        await assert.rejects(reader.read(), (error) => isAbortError(error));
    });
});

describe("cancel", () => {
    it("body.cancel", async () => {
        const response = await timeoutFetch(`${baseURL}/stall`, {
            requestTimeout: 60000,
            idleTimeout: 60000,
        });

        await response.body?.cancel();
    });
});

describe("upload", () => {
    it("ReadableStream", async () => {
        const encoder = new TextEncoder();

        const body = new ReadableStream<Uint8Array>({
            start: (controller): void => {
                controller.enqueue(encoder.encode("hello "));
                controller.enqueue(encoder.encode("world"));
                controller.close();
            },
        });

        const response = await timeoutFetch(`${baseURL}/echo`, {
            method: "POST",
            body,
            idleTimeout: 1000,
        });

        assert.equal("hello world", await response.text());
    });

    it("Node.js Readable", async () => {
        const response = await timeoutFetch(`${baseURL}/echo`, {
            method: "POST",
            body: Readable.from([Buffer.from("hello "), Buffer.from("world")]),
            idleTimeout: 1000,
        });

        assert.equal("hello world", await response.text());
    });
});
