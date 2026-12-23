import { TimeoutError } from "./timeout-error.ts";

type Timer = ReturnType<typeof setTimeout>;

// `unref` lets Node.js exit when only these timers are left.
// Browsers return a number, which has no `unref`.
const unrefTimer = (timer: Timer): Timer => {
    if (typeof timer === "object") {
        timer.unref();
    }

    return timer;
};

/**
 * Manages the request timer, the idle timer, and the response timer of a request, and aborts
 * `signal` with a `TimeoutError` when one of them fires.
 */
export class TimeoutAbort {
    readonly #controller = new AbortController();
    readonly #signal: AbortSignal;
    readonly #idleTimeout: number | undefined;
    // `undefined` lets the idle timer cover the wait for the response headers, and `null` waits without a limit.
    readonly #responseTimeout: number | null | undefined;

    #requestTimer: Timer | undefined;
    #idleTimer: Timer | undefined;
    #responseTimer: Timer | undefined;
    #disposed = false;
    #responded = false;
    #responseEnded = false;
    #cancelUpload: ((reason: unknown) => void) | undefined;

    readonly #onAbort = (): void => {
        // Let `fetch` handle the abort first. In Node.js, it does not catch the error if the upload has already failed.
        queueMicrotask(() => {
            this.cancel(this.#signal.reason);
        });
    };

    /**
     * Combines `callerSignal` into `signal`, and starts the request timer if `requestTimeout` is
     * set.
     */
    constructor(
        requestTimeout: number | undefined,
        idleTimeout: number | undefined,
        responseTimeout: number | null | undefined,
        callerSignal: AbortSignal | undefined,
    ) {
        this.#idleTimeout = idleTimeout;
        this.#responseTimeout = responseTimeout;

        if (typeof callerSignal === "undefined") {
            this.#signal = this.#controller.signal;
        } else {
            this.#signal = AbortSignal.any([this.#controller.signal, callerSignal]);

            if (this.#signal.aborted) {
                this.#disposed = true;

                return;
            }

            // The listener must be removed when it is not needed, otherwise the combined signal is never garbage collected.
            this.#signal.addEventListener("abort", this.#onAbort, { once: true });
        }

        if (typeof requestTimeout === "number") {
            this.#requestTimer = unrefTimer(
                setTimeout(() => {
                    this.#abort(new TimeoutError("request", requestTimeout));
                }, requestTimeout),
            );
        }
    }

    /** The signal which is aborted when a timer fires or the signal of the caller is aborted. */
    get signal(): AbortSignal {
        return this.#signal;
    }

    /** Whether the response headers are received. */
    get responded(): boolean {
        return this.#responded;
    }

    /**
     * Starts or restarts the idle timer.
     *
     * It does nothing if `idleTimeout` is not set or this instance is disposed.
     */
    resetIdleTimeout(): void {
        const idleTimeout = this.#idleTimeout;

        if (typeof idleTimeout === "undefined" || this.#disposed) {
            return;
        }

        this.clearIdleTimeout();

        this.#idleTimer = unrefTimer(
            setTimeout(() => {
                this.#abort(new TimeoutError("idle", idleTimeout));
            }, idleTimeout),
        );
    }

    /** Restarts the idle timer only if it is running. */
    refreshIdleTimeout(): void {
        if (typeof this.#idleTimer !== "undefined") {
            this.resetIdleTimeout();
        }
    }

    /** Stops the idle timer. */
    clearIdleTimeout(): void {
        if (typeof this.#idleTimer !== "undefined") {
            clearTimeout(this.#idleTimer);

            this.#idleTimer = undefined;
        }
    }

    /**
     * Starts the wait for the response headers after the request is sent.
     *
     * The response timer is used if `responseTimeout` is a number, the idle timer is used if it is
     * `undefined`, and neither is used if it is `null`. It does nothing after the response headers
     * are received or after this instance is disposed.
     */
    waitForResponse(): void {
        if (this.#responded || this.#disposed) {
            return;
        }

        const responseTimeout = this.#responseTimeout;

        if (typeof responseTimeout === "undefined") {
            this.resetIdleTimeout();

            return;
        }

        this.clearIdleTimeout();

        if (responseTimeout !== null && typeof this.#responseTimer === "undefined") {
            this.#responseTimer = unrefTimer(
                setTimeout(() => {
                    this.#abort(new TimeoutError("response", responseTimeout));
                }, responseTimeout),
            );
        }
    }

    /** Ends the wait for the response headers because they are received. */
    endResponseWait(): void {
        this.#responded = true;

        this.clearIdleTimeout();
        this.#clearResponseTimeout();
        this.#removeUnneededListener();
    }

    /**
     * Ends the response because all of it is received.
     *
     * If the upload is not finished, the request timer and the idle timer watch it until it ends.
     */
    endResponse(): void {
        if (typeof this.#cancelUpload === "undefined") {
            this.dispose();

            return;
        }

        // Do not cancel the upload here, because HTTP/2 can continue it after the response ends.
        this.#responseEnded = true;

        this.resetIdleTimeout();
    }

    /**
     * Registers an upload, so `cancelUpload` is called when `signal` is aborted or `cancel` is
     * called before `endUpload`.
     *
     * It is called immediately if `signal` is already aborted.
     */
    startUpload(cancelUpload: (reason: unknown) => void): void {
        if (this.#signal.aborted) {
            cancelUpload(this.#signal.reason);
        } else {
            this.#cancelUpload = cancelUpload;
        }
    }

    /** Ends the upload, so it is not canceled anymore. */
    endUpload(): void {
        this.#cancelUpload = undefined;

        if (this.#responseEnded) {
            this.dispose();
        } else {
            this.#removeUnneededListener();
        }
    }

    /** Disposes this instance, and cancels the upload if it is not finished. */
    cancel(reason: unknown): void {
        // `dispose` forgets the upload, so take it first.
        const cancelUpload = this.#cancelUpload;

        this.dispose();

        cancelUpload?.(reason);
    }

    /** Stops all timers without aborting `signal`. The timers cannot be started again after this. */
    dispose(): void {
        this.#disposed = true;
        this.#cancelUpload = undefined;

        this.#signal.removeEventListener("abort", this.#onAbort);

        this.clearIdleTimeout();
        this.#clearResponseTimeout();

        if (typeof this.#requestTimer !== "undefined") {
            clearTimeout(this.#requestTimer);

            this.#requestTimer = undefined;
        }
    }

    #clearResponseTimeout(): void {
        if (typeof this.#responseTimer !== "undefined") {
            clearTimeout(this.#responseTimer);

            this.#responseTimer = undefined;
        }
    }

    // A response body may never be read, so a long-lived signal must not keep this instance until then.
    // Reading the response body stops the timers by itself when `signal` is aborted.
    #removeUnneededListener(): void {
        if (
            this.#responded &&
            typeof this.#requestTimer === "undefined" &&
            typeof this.#cancelUpload === "undefined"
        ) {
            this.#signal.removeEventListener("abort", this.#onAbort);
        }
    }

    #abort(reason: TimeoutError): void {
        this.#controller.abort(reason);

        this.cancel(reason);
    }
}
