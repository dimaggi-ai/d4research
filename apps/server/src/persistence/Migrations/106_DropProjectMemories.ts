import * as Effect from "effect/Effect";

// Once dropped project_memories; the project-memory backend came back (migration 124), so a
// database upgrading past this point now keeps its rows. Databases that ran the drop stay as-is.
export default Effect.void;
