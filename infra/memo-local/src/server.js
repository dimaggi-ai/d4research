import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

import { Embedder } from "./embedder.js";
import { MemoStore } from "./store.js";

const HOST = process.env.MEMO_HOST ?? "127.0.0.1";
const PORT = Number(process.env.MEMO_PORT ?? 8099);
const DB_PATH = process.env.MEMO_DB ?? join(homedir(), ".t3", "memo", "memo.db");
const MODEL_CACHE = process.env.MEMO_MODEL_CACHE ?? join(homedir(), ".t3", "memo", "models");
const EMBEDDINGS_ENABLED = process.env.MEMO_EMBEDDINGS !== "0";
const MAX_BODY_BYTES = 1_000_000;
const DEFAULT_K = 5;
const MAX_K = 100;

const store = new MemoStore(DB_PATH);
const embedder = new Embedder({ cacheDir: MODEL_CACHE });

const log = (message, extra) =>
  console.log(`[memo] ${message}${extra ? ` ${JSON.stringify(extra)}` : ""}`);

const sendJson = (res, status, payload) => {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
};

const readJsonBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (raw.trim() === "") {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("request body is not valid JSON"));
      }
    });
    req.on("error", reject);
  });

const backendName = () => (embedder.ready ? "sqlite-fts5+minilm" : "sqlite-fts5");

/**
 * Reciprocal rank fusion over the lexical and semantic result lists. RRF needs
 * no score calibration between the two, which matters because bm25 ranks and
 * cosine similarities are not on a comparable scale.
 */
const fuse = (lexical, semantic, limit) => {
  const K = 60;
  const merged = new Map();

  const absorb = (rows, weight) => {
    rows.forEach((row, index) => {
      const current = merged.get(row.id);
      const contribution = weight / (K + index + 1);
      if (current) {
        current.rrf += contribution;
        current.best = Math.max(current.best, row.score ?? 0);
      } else {
        merged.set(row.id, { row, rrf: contribution, best: row.score ?? 0 });
      }
    });
  };

  absorb(lexical, 1);
  absorb(semantic, 1);

  return [...merged.values()]
    .sort((a, b) => b.rrf - a.rrf)
    .slice(0, limit)
    .map(({ row, best }) => ({
      id: row.id,
      text: row.text,
      score: Number(best.toFixed(6)),
      metadata: {
        project: row.project,
        source: row.source,
        createdAt: new Date(row.created_at).toISOString(),
      },
    }));
};

const handleSearch = async (url) => {
  const query = url.searchParams.get("q") ?? "";
  if (query.trim() === "") return { results: [] };

  const requestedK = Number(url.searchParams.get("k"));
  const k = Number.isFinite(requestedK) && requestedK > 0 ? Math.min(requestedK, MAX_K) : DEFAULT_K;
  const project = url.searchParams.get("project") ?? undefined;

  // Over-fetch each arm so fusion has room to reorder before truncating to k.
  const pool = Math.min(MAX_K, k * 4);
  const lexical = store.lexicalSearch(query, pool, project);
  const semantic = embedder.ready
    ? store.vectorSearch(await embedder.embed(query), pool, project)
    : [];

  return { results: fuse(lexical, semantic, k) };
};

const handleAdd = async (body) => {
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (text === "") {
    const error = new Error("field 'text' is required and must be a non-empty string");
    error.statusCode = 400;
    throw error;
  }
  const source = typeof body.source === "string" ? body.source : "";
  const project = typeof body.project === "string" ? body.project : "";
  const embedding = embedder.ready ? await embedder.embed(text) : null;
  const result = store.add({ text, source, project, embedding });
  return { ok: true, id: result.id, hash: result.hash, duplicate: result.duplicate };
};

const routes = async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `${HOST}:${PORT}`}`);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (req.method === "GET" && (path === "/health" || path === "/")) {
    sendJson(res, 200, {
      status: "ok",
      backend: backendName(),
      count: store.stats().count,
      embeddings: embedder.status,
    });
    return;
  }

  if (req.method === "GET" && path === "/stats") {
    const stats = store.stats();
    sendJson(res, 200, {
      status: "ok",
      backend: backendName(),
      count: stats.count,
      embedded: stats.embedded,
      projects: stats.projects,
      db: DB_PATH,
      embeddings: { status: embedder.status, model: embedder.modelId, detail: embedder.detail },
    });
    return;
  }

  if (req.method === "GET" && path === "/search") {
    sendJson(res, 200, await handleSearch(url));
    return;
  }

  if (req.method === "POST" && path === "/add") {
    sendJson(res, 200, await handleAdd(await readJsonBody(req)));
    return;
  }

  sendJson(res, 404, { ok: false, error: `no route for ${req.method} ${path}` });
};

const server = createServer((req, res) => {
  routes(req, res).catch((error) => {
    const status = error?.statusCode ?? 500;
    if (status >= 500) log("request failed", { url: req.url, error: String(error) });
    if (!res.headersSent) sendJson(res, status, { ok: false, error: String(error?.message ?? error) });
  });
});

/** Embed anything stored while the model was unavailable, so recall catches up. */
const backfillEmbeddings = async () => {
  const pending = store.countMissingEmbeddings();
  if (pending === 0) return;
  log(`backfilling embeddings for ${pending} entries`);
  let done = 0;
  for (;;) {
    const batch = store.entriesMissingEmbeddings(32);
    if (batch.length === 0) break;
    for (const entry of batch) {
      const vector = await embedder.embed(entry.text);
      if (!vector) return;
      store.setEmbedding(entry.id, vector);
      done += 1;
    }
  }
  log(`backfill complete`, { embedded: done });
};

server.listen(PORT, HOST, async () => {
  log(`listening on http://${HOST}:${PORT}`, { db: DB_PATH, entries: store.stats().count });

  if (!EMBEDDINGS_ENABLED) {
    log("embeddings disabled via MEMO_EMBEDDINGS=0; lexical search only");
    return;
  }
  // Served requests do not wait on this: lexical search works from the first
  // request and semantic search switches on once the model finishes loading.
  log("loading local embedding model (first run downloads weights)");
  if (await embedder.load()) {
    log("embeddings ready", { model: embedder.modelId });
    await backfillEmbeddings();
  } else {
    log("embeddings unavailable; continuing with lexical search only", { reason: embedder.detail });
  }
});

const shutdown = (signal) => {
  log(`received ${signal}, shutting down`);
  server.close(() => {
    store.close();
    process.exit(0);
  });
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
