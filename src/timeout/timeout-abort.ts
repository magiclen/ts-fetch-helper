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
 * Manages the request timer and the idle timer of a request, and aborts `signal` with a
 * `TimeoutError` when one of them fires.
 */
export class TimeoutAbort {
    readonly #controller = new AbortController();
    readonly #signal: AbortSignal;
    readonly #idleTimeout: number | undefined;

    #requestTimer: Timer | undefined;
    #idleTimer: Timer | undefined;
    #disposed = false;

    readonly #onAbort = (): void => {
        this.dispose();
    };

    /** Combines `signals` into `signal`, and starts the request timer if `requestTimeout` is set. */
    constructor(
        requestTimeout: number | undefined,
        idleTimeout: number | undefined,
        signals: AbortSignal[],
    ) {
        this.#idleTimeout = idleTimeout;

        if (signals.length === 0) {
            this.#signal = this.#controller.signal;
        } else {
            this.#signal = AbortSignal.any([this.#controller.signal, ...signals]);

            if (this.#signal.aborted) {
                this.#disposed = true;

                return;
            }

            // The listener must be removed in `dispose`, otherwise the combined signal is never garbage collected.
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

    /** The signal which is aborted when a timer fires or one of the given signals is aborted. */
    get signal(): AbortSignal {
        return this.#signal;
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

    /** Stops all timers without aborting `signal`. The timers cannot be started again after this. */
    dispose(): void {
        this.#disposed = true;

        this.#signal.removeEventListener("abort", this.#onAbort);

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
