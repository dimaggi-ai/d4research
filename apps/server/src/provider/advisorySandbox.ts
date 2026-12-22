// These CLIs have no enforceable read-only mode, so they must not act as advisory delegates.
const drivers: ReadonlySet<string> = new Set(["agy", "muse", "junie"]);

export const lacksReadOnlySandbox = (driver: string) => drivers.has(driver);
