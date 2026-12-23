import assert from "node:assert/strict";
import type { Server } from "node:http";
import { createServer } from "node:http";
import type { Server as TCPServer } from "node:net";
import { createServer as createTCPServer } from "node:net";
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

const getBaseURL = (listeningServer: TCPServer): string => {
    const address = listeningServer.address();

    if (typeof address !== "object" || address === null) {
        throw new Error("the server is not listening on a TCP port");
    }

    return `http://127.0.0.1:${address.port}`;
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
            case "/headers-first":
                // send the response headers before receiving the request body
                res.flushHeaders();
                req.resume();
                req.on("end", () => {
                    res.end("done");
                });
                break;
            case "/destroy":
                req.socket.destroy();
                break;
            case "/delay-after-body": {
                // echo the request body 300 ms after receiving all of it
                const chunks: Buffer[] = [];

                req.on("data", (chunk: Buffer) => {
                    chunks.push(chunk);
                });
                req.on("end", () => {
                    timers.push(
                        setTimeout(() => {
                            res.end(Buffer.concat(chunks));
                        }, 300),
                    );
                });
                break;
            }
            default:
                res.writeHead(404);
                res.end();
        }
    });

    await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
    });

    baseURL = getBaseURL(server);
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

            response.headers.set("x-test", "1");

            const cloned = response.clone();

            assert.equal(`${baseURL}/text`, cloned.url);
            assert.equal("1", cloned.headers.get("x-test"));
            assert.equal("hello", await cloned.text());
            assert.equal("hello", await response.text());
        }

        {
            const response = await timeoutFetch(`${baseURL}/no-content`, { requestTimeout: 1000 });

            assert.equal(204, response.status);
            assert.equal(null, response.body);
        }
    });

    it("non-ASCII statusText", async () => {
        // `node:http` cannot send a non-ASCII reason phrase
        const tcpServer = createTCPServer((socket) => {
            socket.once("data", () => {
                socket.end("HTTP/1.1 200 成功\r\nContent-Length: 5\r\n\r\nhello");
            });
        });

        await new Promise<void>((resolve) => {
            tcpServer.listen(0, "127.0.0.1", resolve);
        });

        try {
            const response = await timeoutFetch(getBaseURL(tcpServer), { requestTimeout: 1000 });

            assert.equal("成功", response.statusText);
            assert.equal("hello", await response.text());
        } finally {
            tcpServer.close();
        }
    });

    it("Request", async () => {
        {
            const request = new Request(`${baseURL}/echo`, { method: "POST", body: "hello" });

            const response = await timeoutFetch(request, { requestTimeout: 1000 });

            assert.equal("hello", await response.text());
        }

        {
            const controller = new AbortController();

            const request = new Request(`${baseURL}/stall`, { signal: controller.signal });

            const response = await timeoutFetch(request, { requestTimeout: 60000 });

            const reader = getReader(response);

            await reader.read();

            controller.abort();

            await assert.rejects(reader.read(), (error) => isAbortError(error));
        }

        {
            // `init.signal` replaces the signal of the `Request`
            const request = new Request(`${baseURL}/text`, { signal: AbortSignal.abort() });

            const response = await timeoutFetch(request, { requestTimeout: 1000, signal: null });

            assert.equal("hello", await response.text());
        }
    });

    it("BYOB reader", async () => {
        const response = await timeoutFetch(`${baseURL}/text`, { requestTimeout: 1000 });

        const reader = response.body?.getReader({ mode: "byob" });

        assert.ok(reader);

        const { value } = await reader.read(new Uint8Array(16));

        assert.equal("hello", new TextDecoder().decode(value));

        const { done } = await reader.read(new Uint8Array(16));

        assert.equal(true, done);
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

        assert.ok(response.body);

        // wait until all chunks have arrived, so the time is spent by the consumer instead of the network
        await sleep(300);

        const chunks: Uint8Array[] = [];

        for await (const chunk of response.body) {
            chunks.push(chunk);

            await sleep(300);
        }

        assert.equal("01234", Buffer.concat(chunks).toString());
    });
});

describe("responseTimeout", () => {
    it("send", async () => {
        await timeoutFetch(`${baseURL}/text`, { responseTimeout: 1000 });

        await assert.rejects(
            timeoutFetch(`${baseURL}/delay-headers`, { idleTimeout: 2000, responseTimeout: 100 }),
            (error) => isTimeoutError(error) && error.kind === "response",
        );
    });

    it("upload", async () => {
        // the server answers after the idle timeout, which only covers sending the body
        const response = await timeoutFetch(`${baseURL}/delay-after-body`, {
            method: "POST",
            body: Readable.from([Buffer.from("hello "), Buffer.from("world")]),
            idleTimeout: 100,
            responseTimeout: 1000,
        });

        assert.equal("hello world", await response.text());

        // without `responseTimeout`, the idle timer also covers the wait for the response headers
        await assert.rejects(
            timeoutFetch(`${baseURL}/delay-after-body`, {
                method: "POST",
                body: Readable.from([Buffer.from("hello")]),
                idleTimeout: 100,
            }),
            (error) => isTimeoutError(error) && error.kind === "idle",
        );
    });

    it("response headers before the end of the upload", async () => {
        const encoder = new TextEncoder();

        let count = 0;

        // 3 chunks, one every 50 ms
        const body = new ReadableStream<Uint8Array>(
            {
                pull: async (controller): Promise<void> => {
                    await sleep(50);

                    if (count < 3) {
                        count += 1;

                        controller.enqueue(encoder.encode("chunk"));
                    } else {
                        controller.close();
                    }
                },
            },
            { highWaterMark: 0 },
        );

        const response = await timeoutFetch(`${baseURL}/headers-first`, {
            method: "POST",
            body,
            idleTimeout: 200,
            responseTimeout: 100,
        });

        // the upload ends during this time, which must not start the response timer again
        await sleep(600);

        assert.equal("done", await response.text());
    });

    it("null", async () => {
        // `null` waits for the response headers without a limit, even if `idleTimeout` is set
        const response = await timeoutFetch(`${baseURL}/delay-headers`, {
            idleTimeout: 100,
            responseTimeout: null,
        });

        assert.equal("late", await response.text());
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
    it("without timeouts", async () => {
        const response = await timeoutFetch(`${baseURL}/echo`, {
            method: "POST",
            body: Readable.from([Buffer.from("hello "), Buffer.from("world")]),
        });

        assert.equal("hello world", await response.text());
    });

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

    it("async generator", async () => {
        const encoder = new TextEncoder();

        const body = (async function* (): AsyncGenerator<Uint8Array> {
            yield encoder.encode("hello ");

            await sleep(50);

            yield encoder.encode("world");
        })();

        const response = await timeoutFetch(`${baseURL}/echo`, {
            method: "POST",
            body,
            idleTimeout: 1000,
        });

        assert.equal("hello world", await response.text());
    });

    it("used body", async () => {
        const body = Readable.from([Buffer.from("hello")]);

        const init = { method: "POST", body, idleTimeout: 1000 };

        const response = await timeoutFetch(`${baseURL}/echo`, init);

        assert.equal("hello", await response.text());

        await assert.rejects(timeoutFetch(`${baseURL}/echo`, init), TypeError);
    });

    it("cancel the source", async () => {
        {
            // send one chunk and never end the body
            const body = new Readable({ read: (): void => undefined });

            body.push("first");

            await assert.rejects(
                timeoutFetch(`${baseURL}/delay-after-body`, {
                    method: "POST",
                    body,
                    idleTimeout: 100,
                }),
                (error) => isTimeoutError(error) && error.kind === "idle",
            );

            assert.equal(true, body.destroyed);
        }

        {
            // the connection fails during the upload
            const body = new Readable({ read: (): void => undefined });

            body.push("first");

            await assert.rejects(
                timeoutFetch(`${baseURL}/destroy`, {
                    method: "POST",
                    body,
                    requestTimeout: 60000,
                }),
                TypeError,
            );

            assert.equal(true, body.destroyed);
        }

        {
            // the response ends before the endless upload, so the signal can still cancel the upload
            const controller = new AbortController();

            // this source is stuck, because Node.js 26 cancels a source which produces a chunk after the connection closes
            const body = new Readable({ read: (): void => undefined });

            body.push("first");

            const response = await timeoutFetch(`${baseURL}/text`, {
                method: "POST",
                body,
                requestTimeout: 60000,
                signal: controller.signal,
            });

            assert.equal("hello", await response.text());

            await sleep(100);

            assert.equal(false, body.destroyed);

            controller.abort();

            await sleep(100);

            assert.equal(true, body.destroyed);
        }

        {
            const controller = new AbortController();

            let canceled = false;

            const body = new ReadableStream<Uint8Array>({
                start: (streamController): void => {
                    streamController.enqueue(new TextEncoder().encode("first"));
                },
                cancel: (): void => {
                    canceled = true;
                },
            });

            // the response headers arrive before the upload finishes
            const response = await timeoutFetch(`${baseURL}/headers-first`, {
                method: "POST",
                body,
                requestTimeout: 60000,
                signal: controller.signal,
            });

            controller.abort();

            await assert.rejects(response.text(), (error) => isAbortError(error));

            assert.equal(true, canceled);
        }
    });

    it("slow consumer", async () => {
        const encoder = new TextEncoder();

        let count = 0;

        // 3 chunks, one every 50 ms
        const body = new ReadableStream<Uint8Array>(
            {
                pull: async (controller): Promise<void> => {
                    await sleep(50);

                    if (count < 3) {
                        count += 1;

                        controller.enqueue(encoder.encode("chunk"));
                    } else {
                        controller.close();
                    }
                },
            },
            { highWaterMark: 0 },
        );

        // the response headers arrive before the upload finishes
        const response = await timeoutFetch(`${baseURL}/headers-first`, {
            method: "POST",
            body,
            idleTimeout: 200,
        });

        // the upload finishes during this time, so the time is spent by the consumer instead of the network
        await sleep(600);

        assert.equal("done", await response.text());
    });
});
