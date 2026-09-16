/**
 * A `Response` whose body is replaced, while `ok`, `status`, `url`, `redirected`, and `type` still
 * come from the original response.
 */
export class TimeoutResponse extends Response {
    readonly #response: Response;

    constructor(response: Response, body: ReadableStream<Uint8Array>) {
        super(body, {
            headers: response.headers,
            // `Response` only accepts a status from 200 to 599, but a server can send others, such as 999.
            status: response.status >= 200 && response.status <= 599 ? response.status : 200,
            statusText: response.statusText,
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

        return new TimeoutResponse(this.#response, cloned.body);
    }
}
