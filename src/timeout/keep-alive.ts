const keptObjects = new WeakMap<object, object>();

/** Keeps `object` from being garbage collected as long as `owner` is in use. */
export const keepAliveWith = (owner: object, object: object): void => {
    keptObjects.set(owner, object);
};
