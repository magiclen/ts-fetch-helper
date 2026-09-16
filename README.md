Fetch Helper
==========

[![CI](https://github.com/magiclen/ts-fetch-helper/actions/workflows/ci.yml/badge.svg)](https://github.com/magiclen/ts-fetch-helper/actions/workflows/ci.yml)

This package provides some useful utilities and functions for using the Fetch API.

## Requirements

- Node.js 24 or later
- Or a modern browser that supports `AbortSignal.any`

## Usage

```typescript
import { timeoutFetch } from "fetch-helper-x";

const response = await timeoutFetch("https://example.com", {
    requestTimeout: 10000,
    idleTimeout: 1000,
});

console.log(await response.text());
```

`timeoutFetch` accepts the same arguments as `fetch`, plus two timeout options. It returns a standard `Response`, so `text()`, `json()`, `arrayBuffer()`, `blob()`, `bytes()`, `formData()`, `clone()`, and `body` all work as usual.

### Timeouts

- `requestTimeout`: the maximum time in milliseconds for the whole request, including reading the response body.
- `idleTimeout`: the maximum time in milliseconds to wait for the next progress, such as sending a chunk of the request body, receiving the response headers, or receiving a chunk of the response body. Time spent by your own code between reads is not counted.

Set a timeout to `null` or `undefined` to disable it. A timeout must be a number from `0` to `2147483647`, otherwise `timeoutFetch` rejects with a `TypeError` or a `RangeError`.

### Canceling

Pass a `signal` to cancel the request by yourself.

```typescript
const controller = new AbortController();

const response = await timeoutFetch("https://example.com", {
    requestTimeout: 10000,
    signal: controller.signal,
});
```

If you are not going to read the body, cancel it to release the connection and the timers.

```typescript
await response.body?.cancel();
```

### Errors

When a timeout is exceeded, `timeoutFetch` or the body methods of the response throw a `TimeoutError`. Its `kind` tells which timeout was exceeded.

```typescript
import { isAbortError, isTimeoutError, timeoutFetch } from "fetch-helper-x";

try {
    const response = await timeoutFetch("https://example.com", { idleTimeout: 1000 });

    console.log(await response.text());
} catch (error) {
    if (isTimeoutError(error)) {
        console.error(`${error.kind} timeout (${error.timeout} ms)`);
    } else if (isAbortError(error)) {
        console.error("aborted by the signal");
    } else {
        throw error;
    }
}
```

### Uploading Streams

The body can be a `ReadableStream` or an `AsyncIterable`, such as a Node.js `Readable`. The `duplex: "half"` option is set automatically.

```typescript
import { createReadStream } from "node:fs";

const response = await timeoutFetch("https://example.com/upload", {
    method: "POST",
    body: createReadStream("file.bin"),
    idleTimeout: 5000,
});
```

`idleTimeout` only sees upload progress when `fetch` takes the next chunk of the body, so keep these in mind when uploading:

- The operating system buffers the sent data, so `fetch` can take the next chunk much later than the previous chunk is actually sent. Big chunks make the gap even longer. Use a larger `idleTimeout` for uploads, or rely on `requestTimeout`.
- A body which is not a stream, such as a string, a `Blob`, or a `FormData`, and the body of a `Request` have no upload progress. The whole upload and the wait for the response headers must finish within `idleTimeout`.
- The time spent waiting for your own stream to produce the next chunk is counted.

## Migrating from 0.1.x

- `timeoutFetch` returns a standard `Response` instead of `TimeoutResponse`. Use `response.body?.cancel()` instead of `response.cancelBody()`.
- A timeout rejects with `TimeoutError` instead of an `AbortError`. Use `isTimeoutError` to check it.
- `TimeoutAbort`, `createTimeoutReadableStream`, and `nodeReadableToWebReadableStream` are removed. Pass a Node.js `Readable` as the body directly, or use `Readable.toWeb()`.
- A timeout which is not a number, `null`, or `undefined` rejects with a `TypeError` instead of being ignored.

## Usage for Browsers

[Source](demo.html)

[Demo Page](https://rawcdn.githack.com/magiclen/ts-fetch-helper/master/demo.html)

## License

[MIT](LICENSE)
