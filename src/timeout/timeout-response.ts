/**
 * A `Response` whose body is replaced, while `url`, `redirected`, and `type` still come from the
 * original response.
 */
export class TimeoutResponse extends Response {
    readonly #response: Response;

    constructor(response: Response, body: ReadableStream<Uint8Array>) {
        super(body, {
            headers: response.headers,
            status: response.status,
            statusText: response.statusText,
        });

        this.#response = response;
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

        // `Response.prototype.clone` returns a plain `Response`, which would lose `url`, `redirected`, and `type`.
        if (cloned.body === null) {
            return cloned;
        }

        return new TimeoutResponse(this.#response, cloned.body);
    }
}
