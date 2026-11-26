/**
 * Runs `fn` under the Web Locks API lock `name`, so read-modify-writes of the same bookmark from several
 * New Tab pages and the service worker of this profile never interleave. Without `navigator.locks`
 * (tests, old browsers) `fn` runs directly. Not reentrant: never nest two locks of the same name.
 */
export function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks?.request) return fn();
  return locks.request(name, fn) as Promise<T>;
}
