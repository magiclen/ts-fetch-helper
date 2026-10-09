Fetch Helper
==========

[![CI](https://github.com/magiclen/ts-fetch-helper/actions/workflows/ci.yml/badge.svg)](https://github.com/magiclen/ts-fetch-helper/actions/workflows/ci.yml)

This package provides some useful utilities and functions for using the Fetch API.

## Usage

```typescript
import { timeoutFetch } from "fetch-helper-x";

const response = await timeoutFetch("https://example.com", {
    requestTimeout: 10000,
    idleTimeout: 1000,
});

console.log(await response.text());
```

`timeoutFetch` accepts the same arguments as `fetch`, plus three timeout options. It returns a standard `Response`, so `text()`, `json()`, `arrayBuffer()`, `blob()`, `bytes()`, `formData()`, `clone()`, and `body` all work as usual.

### Timeouts

- `requestTimeout`: the maximum time in milliseconds for the whole request, including reading the response body.
- `idleTimeout`: the maximum time in milliseconds to wait for the next progress, such as sending a chunk of the request body, receiving the response headers, or receiving a chunk of the response body. Time spent by your own code between reads is not counted.
- `responseTimeout`: the maximum time in milliseconds to wait for the response headers after the request is sent. The idle timer does not run during this wait, so the server can take its time to process the request. For a body which is not a stream, it starts with the request, so it also covers the upload.

Set a timeout to `null` or `undefined` to disable it. `responseTimeout` is the exception: leave it `undefined` to let `idleTimeout` cover the wait for the response headers, or set it to `null` to wait without a limit. A timeout must be a number from `0` to `2147483647`, otherwise `timeoutFetch` rejects with a `TypeError` or a `RangeError`.

Node.js `fetch` also stops waiting by itself after 300 seconds without the response headers or without a chunk of the response body, and it throws its own error instead of a `TimeoutError`. So an `idleTimeout` or a `responseTimeout` longer than 300 seconds has no effect there by default, but a longer `requestTimeout` still works.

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

When a timeout is exceeded, `timeoutFetch` or the body methods of the response throw a `TimeoutError`. Its `kind` tells which timeout was exceeded: `"request"`, `"idle"`, or `"response"`.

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
    responseTimeout: 60000,
});
```

`idleTimeout` only sees upload progress when `fetch` takes the next chunk of the body, so keep these in mind when uploading:

- The operating system buffers the sent data, so `fetch` can take the next chunk much later than the previous chunk is actually sent. Big chunks make the gap even longer. Use a larger `idleTimeout` for uploads, or rely on `requestTimeout`.
- `responseTimeout` starts when `fetch` takes the last chunk. Set it when the server needs time to process the upload before it responds, such as saving or checking a large file. Without it, `idleTimeout` also covers this wait.
- A body which is not a stream, such as a string, a `Blob`, or a `FormData`, and the body of a `Request` have no upload progress. The whole upload and the wait for the response headers must finish within `responseTimeout`, or within `idleTimeout` if `responseTimeout` is `undefined`.
- The time spent waiting for your own stream to produce the next chunk is counted.

## Migrating from 0.2.x

- `TimeoutErrorKind` has a new `"response"` kind for `responseTimeout`. Nothing else changes unless you set `responseTimeout`.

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
