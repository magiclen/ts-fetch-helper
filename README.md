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

Node.js `fetch` also has its own limits: 10 seconds to connect, 300 seconds to wait for the response headers, and 300 seconds to wait for the next chunk of the response body. If one of them is exceeded first, a `TypeError` is thrown instead of a `TimeoutError`. So an `idleTimeout` or a `responseTimeout` longer than 300 seconds has no effect there by default. A longer `requestTimeout` works as long as none of these limits is exceeded.

### Canceling

Pass a `signal` to cancel the request by yourself.

```typescript
const controller = new AbortController();

const response = await timeoutFetch("https://example.com", {
    requestTimeout: 10000,
    signal: controller.signal,
});
```

Like `fetch`, `signal` replaces the signal of a `Request`, even if it is `null`. Use `AbortSignal.any` to keep both.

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
- `responseTimeout` starts when `fetch` takes the last chunk. Set it when the server needs time to process the upload before it responds, such as saving or checking a large file. Without it, `idleTimeout` also covers this wait. `responseTimeout` does not limit the upload itself, so also set `idleTimeout` or `requestTimeout`.
- A body which is not a stream, such as a string, a `Blob`, or a `FormData`, and the body of a `Request` have no upload progress. The whole upload and the wait for the response headers must finish within `responseTimeout`, or within `idleTimeout` if `responseTimeout` is `undefined`.
- The time spent waiting for your own stream to produce the next chunk is counted.

If a timeout is set and the request fails or is aborted during the upload, the stream is canceled. This also happens when you cancel the response body. A Node.js `Readable` is destroyed, so its file is closed. It only applies to a stream passed as the `body` option, not to the body of a `Request`. After the response headers arrive, a failed connection is only noticed when you read the response body.

A server can end the response before the upload finishes, such as an early `413`. `requestTimeout` and the `signal` still work for the rest of the upload. `idleTimeout` also does, but only after you read the whole response body.

A stream can only be sent once, so create a new one to retry. `timeoutFetch` rejects with a `TypeError` if a `ReadableStream` or a Node.js `Readable` is already read. It cannot check other iterables, so a used async generator is sent as an empty body.

## Differences between Browsers and Node.js

`timeoutFetch` uses the `fetch` of the runtime, so some behaviors depend on where it runs.

|                                                | Browsers                                                                                                                                                                                                                                                       | Node.js                                                                                                                                                                                    |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Uploading streams                              | Needs HTTP/2 or later, and Chrome 105, Firefox 162, or Safari 27.3. Older versions of Firefox would send the text `[object ReadableStream]`, so `timeoutFetch` rejects with a `TypeError` instead. Older versions of Safari reject with a `NotSupportedError`. | Also works with HTTP/1.1.                                                                                                                                                                  |
| Response during an upload                      | It is only available after the whole body is sent.                                                                                                                                                                                                             | It is available as soon as the server responds. After that, `idleTimeout` only runs while you are reading the response body, and for the rest of the upload after you have read all of it. |
| Limits of the runtime                          | Depend on the browser.                                                                                                                                                                                                                                         | 10 seconds to connect, and 300 seconds for the response headers and for each chunk of the response body. The reason is in `error.cause`.                                                   |
| Accuracy of the timeouts                       | Timers run less often in background tabs, so a timeout can be late.                                                                                                                                                                                            | Not affected.                                                                                                                                                                              |
| Timers and the process                         | Not applicable.                                                                                                                                                                                                                                                | The timers do not keep the process running, so it can exit before a timeout is exceeded if nothing else is running.                                                                        |
| `redirect: "manual"`                           | The response has no body, so all timers stop when it is received.                                                                                                                                                                                              | The response is the real redirect, such as `302`, and it can have a body. Read or cancel the body as usual.                                                                                |
| BYOB readers                                   | Need Safari 26.4. Older versions of Safari can only use the default reader.                                                                                                                                                                                    | Supported.                                                                                                                                                                                 |
| `signal`, or a `Request` as the input          | Needs `AbortSignal.any`: Chrome 116, Firefox 124, or Safari 17.4.                                                                                                                                                                                              | Supported.                                                                                                                                                                                 |
| `referrer` and `referrerPolicy` of a `Request` | They are reset when a timeout is set, the same as `fetch(request, { signal })`. Pass them in `init` to keep them.                                                                                                                                              | They are always reset. Pass them in `init` to keep them.                                                                                                                                   |

The implementation also handles these differences:

- Timers are unreferenced in Node.js. Browsers do not have this feature.
- An `AsyncIterable` body is converted to a `ReadableStream`, because browsers do not accept it directly.
- Node.js `fetch` does not cancel the source of the body when a request fails or is aborted, so `timeoutFetch` does it when a timeout is set.
- Node.js cancels an unread response body when its `Response` is garbage collected, but only if the body is not locked. So the original body is not locked until the first read, and the original `Response` is kept while the new body is in use.
- Node.js accepts any text as the `statusText` from a server, but its `Response` constructor does not. So `statusText` is read from the original response.
- Node.js and bundlers use the ES module in `lib`. Browsers can also load `dist/fetch-helper.min.js`, which sets the global variable `FetchHelper`.

## Differences from Calling `fetch` Directly

These are the same in browsers and Node.js. The first two only apply when a timeout is set:

- A response with a body is an instance of a subclass of `Response`, and its `headers` can be changed.
- After an abort, the error is thrown by the next read of the body. `reader.closed` does not reject before that.
- If you pass `AbortSignal.timeout()` as the `signal`, its error is a `DOMException`. Both `isTimeoutError` and `isAbortError` return `false` for it.
- `init` cannot be a `Request`, because its method and headers would be lost. Use `new Request(url, request)` as the input instead.

## Do You Still Need This Package?

If you only need `requestTimeout`, the standard `AbortSignal.timeout()` is enough.

```typescript
const response = await fetch("https://example.com", { signal: AbortSignal.timeout(10000) });
```

There is no standard replacement for `idleTimeout` and `responseTimeout` yet.

| Feature                                                                                                            | What it can replace                                        | What it cannot replace                                                                                    | Available since                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `AbortSignal.timeout()`, with `AbortSignal.any()` to add your own signal                                           | `requestTimeout`                                           | It cannot be restarted, so it cannot replace `idleTimeout` or `responseTimeout`. Its error has no `kind`. | Chrome 124, Firefox 100, Safari 16, Node.js 17.3. With `AbortSignal.any()`: Chrome 124, Firefox 124, Safari 17.4, Node.js 20.3 |
| `headersTimeout` and `bodyTimeout` of [undici](https://undici.nodejs.org/api/Client), with the `dispatcher` option | Most of `responseTimeout`, and `idleTimeout` for downloads | `idleTimeout` for uploads, and `requestTimeout`                                                           | Only Node.js, and the `undici` package has to be installed                                                                     |
| `ReadableStream.from()`                                                                                            | The conversion of an `AsyncIterable` body                  | All timeouts                                                                                              | Firefox 117, Safari 27, Node.js 20.6, but not Chrome                                                                           |
| [Progress tracking for `fetch`](https://github.com/whatwg/fetch/pull/1843)                                         | Could make upload progress more accurate for `idleTimeout` | All timeouts                                                                                              | Still a draft (December 2026)                                                                                                  |

## Migrating from 0.3.x

- `init.signal` replaces the signal of a `Request` instead of being combined with it, even when a timeout is set. Pass `AbortSignal.any([request.signal, signal])` to keep both.
- When a timeout is set and the request fails or is aborted during the upload, the stream of the request body is canceled, and a Node.js `Readable` is destroyed.
- A stream body which is already read rejects with a `TypeError` instead of being sent as an empty body.
- A stream body rejects with a `TypeError` in browsers which would send it as the text `[object ReadableStream]`.
- The message of an idle `TimeoutError` is changed.

## Migrating from 0.2.x

- `TimeoutErrorKind` has a new `"response"` kind for `responseTimeout`. Nothing else changes unless you set `responseTimeout`.

## Migrating from 0.1.x

- `timeoutFetch` returns a standard `Response` instead of `TimeoutResponse`. Use `response.body?.cancel()` instead of `response.cancelBody()`.
- A timeout rejects with `TimeoutError` instead of an `AbortError`. Use `isTimeoutError` to check it.
- `TimeoutAbort`, `createTimeoutReadableStream`, and `nodeReadableToWebReadableStream` are removed. Pass a Node.js `Readable` as the body directly, or use `Readable.toWeb()`.
- A timeout which is not a number, `null`, or `undefined` rejects with a `TypeError` instead of being ignored.

## Usage for Browsers

[Source](demo.html)

[Demo Page](https://raw.githack.com/magiclen/ts-fetch-helper/master/demo.html)

## License

[MIT](LICENSE)
