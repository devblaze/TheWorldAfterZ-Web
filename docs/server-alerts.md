# Server alerts

An official game server that cannot safely keep running (today: its world DB is corrupt, TWAZ-18 / game PR #26) halts and
reports it once to the site. Admins see and acknowledge alerts on `/admin/alerts`. Alerts are write-only from the server side:
no player, launcher or server API reads them.

## `POST /api/servers/alerts`

Auth: `Authorization: TwazServer <serverId>.<secret>`, the same credential as `POST /api/servers/heartbeat`. Only `ACTIVE` servers.
Body: `application/json`, at most 4 KiB, exactly these 8 string fields (unknown or missing fields are rejected):

```json
{"server_id":"<serverId>","instance_nonce":"<nonce>","severity":"critical","code":"world_db_corrupt",
 "store_path":"<path>","backend":"sqlite","reason":"<text>","timestamp_utc":"2026-12-24T13:00:00Z"}
```

| field | rule |
|---|---|
| `server_id` | must equal the authenticated server id (else 403) |
| `instance_nonce` | as in the heartbeat: 16–128 printable ASCII |
| `severity` | `critical` (only value accepted for now) |
| `code` | known codes only: `world_db_corrupt` |
| `backend` | `sqlite` or `json` |
| `store_path`, `reason` | 0–200 chars, no control characters (the game sanitizes to one line, ≤200 chars) |
| `timestamp_utc` | ISO-8601 UTC with `Z`, ≤40 chars; informational, the site records its own receive time |

The site stores the alert under the **authenticated** server id with the validated body as `payload` and a short message
(`World store corrupt (<backend>): <reason>`). Bodies and secrets are never logged.

`instance_nonce` is compared with the nonce stored from the server's latest heartbeat, but an alert is **never rejected** for a
mismatch: the game posts `world_db_corrupt` during boot, before that process sends any heartbeat, and then halts. After a restart
onto a corrupt DB the stored nonce is therefore normally the previous process's, and for a server that never heartbeated it is
null. The comparison only appends a note to the message:

| stored nonce | message suffix |
|---|---|
| equals `instance_nonce` | none |
| different | ` (instance nonce differs from the last heartbeat; expected when the server halted at boot before heartbeating)` |
| null (no heartbeat yet) | ` (server had not sent a heartbeat yet)` |

| status | body | when |
|---|---|---|
| 201 | `{"ok":true,"id":"<alert id>"}` | stored |
| 400 | `{"error":"invalid_request"}` | wrong content type, oversize, bad JSON, failed validation |
| 401 | `{"error":"invalid_server"}` | missing/malformed/wrong credential, disabled server |
| 403 | `{"error":"forbidden"}` | `server_id` is not the authenticated server |
| 405 | `{"error":"method_not_allowed"}` | any method other than POST |
| 429 | `{"error":"rate_limited"}` + `Retry-After` | more than 10 per minute per server (`SERVER_LIMITS.alerts`) |
| 500 | `{"error":"server_error"}` | unexpected |

The game posts best effort (5 s timeout, no retry), so a lost alert is possible; the halted server is still visible as offline
on `/admin/servers`.

## Admin

- `/admin/alerts` (site admins): newest 200 alerts with server name/id, code, severity, received time (Athens), message,
  every payload field as plain text, and who acknowledged when. `?filter=unacknowledged` shows only open ones.
- **Acknowledge** posts to `POST /api/admin/alerts/{id}/ack` (site admins, else 403). Idempotent: the first call sets
  `acknowledgedAt`/`acknowledgedById` and writes AuditLog `SERVER_ALERT_ACKNOWLEDGED` (target = alert id, meta `{serverId, code}`);
  later calls return `{"ok":true,"alreadyAcknowledged":true}` and write nothing.
- `/admin/servers` shows a banner with the unacknowledged count, and the admin nav shows it next to **Alerts**.
