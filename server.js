const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const morgan = require("morgan");
const { z } = require("zod");
const dayjs = require("dayjs");
const crypto = require("crypto");
const zlib = require("zlib");
const fs = require("fs");
const os = require("os");
const path = require("path");

const VERSION = "pro-v1";
const PORT = process.env.PORT || 3000;
const startedAt = Date.now();

// ---- Load native modules safely: the app still runs if one fails ----
const modules = {};
function tryLoad(name, loader) {
  const t = performance.now();
  try {
    const mod = loader();
    modules[name] = { ok: true, ms: +(performance.now() - t).toFixed(1), mod };
  } catch (e) {
    modules[name] = { ok: false, error: e.message.split("\n")[0] };
  }
}
tryLoad("better-sqlite3 (native)", () => require("better-sqlite3"));
tryLoad("bcrypt (native)", () => require("bcrypt"));
tryLoad("sharp (native)", () => require("sharp"));
const Database = modules["better-sqlite3 (native)"].mod;
const bcrypt = modules["bcrypt (native)"].mod;
const sharp = modules["sharp (native)"].mod;

// ---- SQLite: on disk if writable, else in memory ----
let db = null;
let dbMode = "unavailable";
if (Database) {
  try {
    const dir = path.join(__dirname, "data");
    fs.mkdirSync(dir, { recursive: true });
    db = new Database(path.join(dir, "app.db"));
    dbMode = "disk";
  } catch {
    try { db = new Database(":memory:"); dbMode = "memory (disk not writable)"; } catch {}
  }
  if (db) {
    db.exec(`CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY, at TEXT, ua TEXT);
             CREATE TABLE IF NOT EXISTS bench (id INTEGER PRIMARY KEY, val TEXT);`);
  }
}

// ---- App ----
const app = express();
app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use(morgan("tiny"));
app.use(express.json());

const timed = (fn) => async (req, res) => {
  const t = performance.now();
  try {
    const result = await fn(req);
    res.json({ ok: true, ms: +(performance.now() - t).toFixed(1), ...result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};

function info() {
  const mem = process.memoryUsage();
  return {
    version: VERSION,
    node: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    hostname: os.hostname(),
    cpus: os.cpus().length,
    serverUptime: dayjs(startedAt).format("YYYY-MM-DD HH:mm:ss"),
    heapUsedMB: +(mem.heapUsed / 1048576).toFixed(1),
    database: dbMode,
  };
}

app.get("/health", (req, res) => res.send("OK"));
app.get("/api/info", (req, res) => res.json(info()));
app.get("/api/modules", (req, res) =>
  res.json(Object.fromEntries(Object.entries(modules).map(([k, v]) => [k, { ok: v.ok, ms: v.ms, error: v.error }])))
);

// Visit counter (tests DB persistence across restarts/deploys)
app.get("/api/visits", timed(async (req) => {
  if (!db) throw new Error("SQLite not available");
  db.prepare("INSERT INTO visits (at, ua) VALUES (?, ?)").run(new Date().toISOString(), req.get("user-agent") || "");
  return { totalVisits: db.prepare("SELECT COUNT(*) c FROM visits").get().c, storage: dbMode };
}));

// Benchmarks
app.get("/api/bench/cpu", timed(async () => {
  let x = 0;
  for (let i = 0; i < 2e7; i++) x += Math.sqrt(i);
  return { test: "20M Math.sqrt loop", result: Math.round(x) };
}));

app.get("/api/bench/crypto", timed(async () => {
  const key = crypto.pbkdf2Sync("password", "salt", 100000, 64, "sha512");
  return { test: "pbkdf2 sha512 x100k", result: key.toString("hex").slice(0, 16) + "..." };
}));

app.get("/api/bench/bcrypt", timed(async () => {
  if (!bcrypt) throw new Error("bcrypt not available");
  const hash = await bcrypt.hash("hello-world", 10);
  const match = await bcrypt.compare("hello-world", hash);
  return { test: "bcrypt hash+compare (cost 10)", match };
}));

app.get("/api/bench/sqlite", timed(async () => {
  if (!db) throw new Error("SQLite not available");
  const insert = db.prepare("INSERT INTO bench (val) VALUES (?)");
  db.transaction(() => { for (let i = 0; i < 5000; i++) insert.run(crypto.randomUUID()); })();
  const count = db.prepare("SELECT COUNT(*) c FROM bench").get().c;
  db.exec("DELETE FROM bench");
  return { test: "insert 5000 rows in transaction + count", rows: count, storage: dbMode };
}));

async function makeImage() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#6366f1"/><stop offset="1" stop-color="#ec4899"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <text x="50%" y="50%" font-size="120" font-family="sans-serif" fill="white" text-anchor="middle">sharp works!</text>
    <text x="50%" y="65%" font-size="50" font-family="sans-serif" fill="white" text-anchor="middle">${new Date().toISOString()}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).resize(800, 450).png().toBuffer();
}
app.get("/api/bench/sharp", timed(async () => {
  if (!sharp) throw new Error("sharp not available");
  const buf = await makeImage();
  return { test: "render 1600x900 SVG, resize to 800x450 PNG", bytes: buf.length };
}));
app.get("/image.png", async (req, res) => {
  if (!sharp) return res.status(500).send("sharp not available");
  res.type("png").send(await makeImage());
});

app.get("/api/bench/zlib", timed(async () => {
  const data = Buffer.from(JSON.stringify(Array.from({ length: 20000 }, (_, i) => ({ i, uuid: crypto.randomUUID() }))));
  const gz = zlib.gzipSync(data);
  return { test: "gzip ~1MB of JSON", inputKB: Math.round(data.length / 1024), outputKB: Math.round(gz.length / 1024) };
}));

// Validation (zod)
const Contact = z.object({ name: z.string().min(2), email: z.email() });
app.post("/api/validate", (req, res) => {
  const r = Contact.safeParse(req.body);
  res.status(r.success ? 200 : 400).json(r.success ? { ok: true, data: r.data } : { ok: false, issues: r.error.issues });
});

// Read the page once at startup. (res.sendFile refuses paths with dot-folders,
// e.g. SiteGround runs apps from a ".nodeapp" folder, which caused a 404.)
const indexHtml = fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8");
app.get("/", (req, res) => res.type("html").send(indexHtml));
app.use((req, res) => res.status(404).send("Not found"));

const server = app.listen(PORT, () => console.log(`Server ${VERSION} running on port ${PORT}`));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
