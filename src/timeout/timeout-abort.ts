import { TimeoutError } from "./timeout-error.ts";

/**
 * Manages the request timer and the idle timer of a request, and aborts `signal` with a
 * `TimeoutError` when one of them fires.
 */
export class TimeoutAbort {
    readonly #controller = new AbortController();
    readonly #idleTimeout: number | undefined;

    #requestTimer: ReturnType<typeof setTimeout> | undefined;
    #idleTimer: ReturnType<typeof setTimeout> | undefined;
    #disposed = false;

    /** Starts the request timer if `requestTimeout` is set. */
    constructor(requestTimeout?: number, idleTimeout?: number) {
        this.#idleTimeout = idleTimeout;

        if (typeof requestTimeout === "number") {
            this.#requestTimer = setTimeout(() => {
                this.#abort(new TimeoutError("request", requestTimeout));
            }, requestTimeout);
        }
    }

    /** The signal which is aborted when a timer fires. */
    get signal(): AbortSignal {
        return this.#controller.signal;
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

        this.#idleTimer = setTimeout(() => {
            this.#abort(new TimeoutError("idle", idleTimeout));
        }, idleTimeout);
    }

    /** Stops the idle timer. */
    clearIdleTimeout(): void {
        if (typeof this.#idleTimer !== "undefined") {
            clearTimeout(this.#idleTimer);

            this.#idleTimer = undefined;
        }
    }

    /** Stops all timers without aborting `signal`. The timers cannot be started again after this. */
    dispose(): void {
        this.#disposed = true;

        this.clearIdleTimeout();

        if (typeof this.#requestTimer !== "undefined") {
            clearTimeout(this.#requestTimer);

            this.#requestTimer = undefined;
        }
    }

    #abort(reason: TimeoutError): void {
        this.dispose();

        this.#controller.abort(reason);
    }
}
