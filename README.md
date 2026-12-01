# Frame Bench Linux

A Docker-based Linux command API for Frame Bench.

## Included tools

- Bash
- Python 3
- Node.js 22
- Git
- curl and wget
- Make and common GNU utilities

## Deploy on Northflank

1. In your Northflank project, choose **Deploy repository**.
2. Select `botowner123/framebench-linux` and the `main` branch.
3. Choose Dockerfile as the build method if asked. The Dockerfile is in the repository root.
4. Expose port **8080** (HTTP).
5. Deploy the service.
6. After deployment, open the public service URL and visit `/health`. It should return JSON with `"status":"online"`.

The app listens on the port provided by the `PORT` environment variable (default: 8080).

## API

### Create a session

```http
POST /v1/sessions
Content-Type: application/json
```

Returns a random bearer token. Keep it private.

### Run a command

```http
POST /v1/command
Authorization: Bearer SESSION_TOKEN
Content-Type: application/json

{"command":"echo Hello"}
```

Optional `cwd` is a relative path inside that session's workspace, for example `{"command":"pwd","cwd":"project"}`.

### Delete a session

```http
DELETE /v1/sessions
Authorization: Bearer SESSION_TOKEN
```

## Important limits and security notes

- Each session gets a separate Linux user and workspace. Commands are not run as root.
- Commands have a 20-second wall-clock timeout and shell resource limits.
- Sessions expire after 60 minutes of inactivity.
- The API has basic per-IP rate limits.
- Sessions and their workspaces are held by this service instance. A service restart or redeployment can invalidate session tokens; durable storage needs a separately configured persistent volume.
- This is a starter execution service, not a hardened multi-tenant sandbox. Do not expose it to untrusted public traffic until additional isolation, authentication, monitoring, and abuse protection are configured.
- The included container has common tools preinstalled. Users cannot use `sudo` or install system packages with `apt`, because commands run without root privileges.
