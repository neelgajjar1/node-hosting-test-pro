# node-hosting-test-pro

An Express app with real npm dependencies for testing Node.js hosting providers.
It includes **native (compiled) modules**, which are the part most likely to break on hosts.

## Deploy settings

| Setting       | Value         |
|---------------|---------------|
| Build command | `npm install` |
| Start command | `npm start`   |
| Port          | reads `PORT` env var (default 3000) |
| Health check  | `/health`     |
| Node version  | 20 or newer   |

## What it tests

- **Dependencies:** express, helmet, compression, morgan, zod, dayjs
- **Native modules:** `better-sqlite3`, `bcrypt`, `sharp`. Each loads safely, so the dashboard shows which ones failed instead of the app crashing.
- **Benchmarks** (button on the home page): CPU loop, crypto (pbkdf2), bcrypt, SQLite inserts, sharp image render, gzip
- **Disk:** a SQLite visit counter. If it resets after a redeploy, the host's disk is not persistent.

## Endpoints

`/` dashboard · `/health` · `/api/info` · `/api/modules` · `/api/visits` · `/api/bench/{cpu,crypto,bcrypt,sqlite,sharp,zlib}` · `/image.png` · `POST /api/validate`
