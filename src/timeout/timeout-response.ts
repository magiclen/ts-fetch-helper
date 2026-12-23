import { keepAliveWith } from "./keep-alive.ts";

/**
 * A `Response` whose body is replaced, while `ok`, `status`, `statusText`, `url`, `redirected`, and
 * `type` still come from the original response.
 */
export class TimeoutResponse extends Response {
    readonly #response: Response;

    constructor(
        response: Response,
        body: ReadableStream<Uint8Array>,
        headers: Headers = response.headers,
    ) {
        // `statusText` is not passed, because `Response` rejects some values which Node.js accepts from a server, such as Chinese text.
        super(body, {
            headers,
            // `Response` only accepts a status from 200 to 599, but a server can send others, such as 999.
            status: response.status >= 200 && response.status <= 599 ? response.status : 200,
        });

        this.#response = response;
    }

    // undici reads `status` inside the `Response` constructor, before `#response` is set.
    override get ok(): boolean {
        return #response in this ? this.#response.ok : super.ok;
    }

    override get status(): number {
        return #response in this ? this.#response.status : super.status;
    }

    override get statusText(): string {
        return #response in this ? this.#response.statusText : super.statusText;
    }

    override get redirected(): boolean {
        return this.#response.redirected;
    }

    override get type(): ResponseType {
        return this.#response.type;
    }

    override get url(): string {
        return this.#response.url;
    }

    override clone(): Response {
        const cloned = super.clone();

        // `Response.prototype.clone` returns a plain `Response`, which would lose the values from the original response.
        if (cloned.body === null) {
            return cloned;
        }

        // Node.js before 24.14 cancels the body when `cloned` is garbage collected.
        keepAliveWith(cloned.body, cloned);

        return new TimeoutResponse(this.#response, cloned.body, cloned.headers);
    }
}
