# TikTok Auto-Post

Automate TikTok uploads at scale from external video sources to fully scheduled publishing.

This project was built to solve a real-world need: uploading videos frequently from third-party sources without manual effort. Instead of relying on manual uploads, this system provides a fully automated pipeline powered by API, queue workers, and browser automation.

Using Playwright to simulate human interaction with TikTok Studio, combined with BullMQ and Redis for job processing, this engine allows you to programmatically upload, queue, and manage TikTok content reliably.

It can be easily integrated with tools like n8n or any external service, making it suitable for content automation workflows, scraping pipelines, or bulk publishing systems.

### Use Cases
- Automating content posting from third-party sources
- Building content pipelines
- Bulk/scheduled uploads
- Integrating with scraping or AI-generated video systems

## Features

- Headless browser automation via Playwright (Chromium)
- Asynchronous job queue via BullMQ + Redis with automatic retries
- Multi-account support with isolated cookie sessions and proxy configuration
- Full upload configuration: visibility, location, scheduling, permissions, and content disclosures
- Automatic video cleanup after successful upload (+ 30-minute safety-net)
- REST API for account management, cookie import, and upload triggering

## Prerequisites

- Node.js v20 or higher
- Redis v6.2 or higher
- Playwright system dependencies (required on Linux VPS)

---

## Installation

### Development

```bash
git clone <repository-url>
cd TikTok-Auto-Post

npm install
npx playwright install chromium

cp .env.example .env
# Edit .env with your values

# Terminal 1: API server
npm run dev:api

# Terminal 2: Upload worker
npm run dev:worker
```

### VPS — PM2

```bash
# Install system Chromium dependencies
npx playwright install-deps chromium
npx playwright install chromium

# Install and start Redis
sudo apt update && sudo apt install -y redis-server
sudo systemctl enable --now redis-server

# Install PM2 and start all processes
npm install -g pm2
npm run start:all
```

`npm run start:all` uses `ecosystem.config.js` to manage the API server and worker as separate PM2 processes.

### VPS — Docker

```bash
docker-compose up -d
```

Starts the API server, worker, and a Redis instance as defined in `docker-compose.yml`.

---

## API Endpoints

All endpoints except `GET /health` require the `X-API-Key` header matching the value set in `.env`.

### Health

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Returns service status |

### Accounts

| Method | Path | Description |
|--------|------|-------------|
| GET | `/accounts` | List all registered accounts |
| POST | `/accounts` | Register a new account |
| GET | `/accounts/:id` | Get account details |
| PATCH | `/accounts/:id` | Update account metadata (proxy, notes, status) |
| DELETE | `/accounts/:id` | Remove account and associated data |

**POST /accounts body:**
```json
{ "username": "string", "proxy": "string", "notes": "string" }
```

### Authentication (Cookies)

| Method | Path | Description |
|--------|------|-------------|
| POST | `/accounts/:id/cookies` | Import cookies (Cookie Editor or Playwright format) |
| DELETE | `/accounts/:id/cookies` | Clear session cookies for an account |

**POST /accounts/:id/cookies body:**
```json
{ "cookies": [ ... ] }
```

### Uploads

#### POST /upload

Queue a new video upload job.

**Content-Type:** `multipart/form-data`

**Required fields:**

| Field | Type | Description |
|-------|------|-------------|
| `video` | file | Video file. Accepted: `.mp4`, `.mov`, `.avi`, `.webm`. Max 500 MB. |
| `account_id` | string | ID of the registered TikTok account |
| `caption` | string | Video description / caption text |

**Optional fields:**

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `hashtags` | string | — | Comma-separated tags without `#`. Example: `fyp,viral,test` |
| `priority` | number | `0` | Job priority. Lower number = higher priority. |

**Post option fields (all optional):**

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `visibility` | string | `everyone` | `everyone` / `friends` / `only_me` |
| `location` | string | — | Location keyword to search. First result is selected. |
| `schedule_enabled` | boolean | `false` | Schedule instead of posting immediately |
| `schedule_datetime` | string | — | ISO 8601 datetime. Required when `schedule_enabled=true`. Example: `2026-04-10T14:00:00`. Minutes snap to 5-minute intervals. |
| `allow_comment` | boolean | `true` | Allow viewers to comment |
| `allow_reuse` | boolean | `true` | Allow viewers to use this sound/video |
| `disclose_content` | boolean | `false` | Enable "Disclose post content" |
| `your_brand` | boolean | `false` | "Your brand" checkbox. Requires `disclose_content=true`. |
| `branded_content` | boolean | `false` | "Branded content" checkbox. Requires `disclose_content=true`. |
| `aigc_label` | boolean | `false` | Mark video as AI-generated content |

**Disclosure validation rule:**
When `disclose_content=true`, at least one of `your_brand` or `branded_content` must also be `true`. Sending both as `false` returns HTTP 400:

```json
{
  "success": false,
  "error": "When disclose_content is true, at least one of your_brand or branded_content must also be true."
}
```

**Success response (202):**
```json
{
  "success": true,
  "jobId": "abc123",
  "message": "Upload job queued. Use GET /status/:jobId to track progress.",
  "account": { "id": "...", "username": "..." }
}
```

#### GET /status/:jobId

Poll the status and result of an upload job.

---

## Usage Workflow

1. **Register account** — `POST /accounts` with the TikTok username.
2. **Import cookies** — Log in to TikTok in a browser, export cookies as JSON using an extension (e.g., Cookie Editor), then `POST /accounts/:id/cookies`.
3. **Upload video** — Submit via `POST /upload`. Use the returned `jobId` to poll `GET /status/:jobId`.

### Test Script

For local testing without the API, edit and run `upload_test.js` directly:

```bash
node upload_test.js
```

Configure the `POST_OPTIONS` object at the top of the file to set all upload parameters including schedule, location, visibility, and disclosures.

---

## Video Cleanup

Uploaded video files under `uploads/` are managed automatically:

- **On success:** Deleted immediately after the upload is confirmed.
- **Safety-net:** A 30-minute timer is set at the start of every job. If the file is not deleted by then (due to failure or retry), it is removed automatically.

---

## Logs and Monitoring

- **Console:** Live structured JSON logs from both the API server and worker.
- **File logs:** Stored in `./logs/` with daily rotation.
- **Screenshots:** Saved to `./logs/` on failure for debugging.

---

## License

MIT License.