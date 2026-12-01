const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");

const execFileAsync = promisify(execFile);
const app = express();
const PORT = Number(process.env.PORT || 8080);
const WORKSPACE_ROOT = process.env.WORKSPACE_ROOT || "/workspaces";
const sessions = new Map();

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use((req, res, next) => {
  // Frame Bench is distributed as a local HTML file, whose browser origin is "null".
  // This API uses bearer tokens rather than cookies, so wildcard CORS is appropriate.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(helmet());
app.use(express.json({ limit: "16kb" }));

const generalLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false
});
const createSessionLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false
});
app.use(generalLimit);

function sendError(res, status, error) {
  return res.status(status).json({ ok: false, error });
}

function getBearerToken(req) {
  const value = req.headers.authorization || "";
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}

function getSession(req) {
  const token = getBearerToken(req);
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  session.lastUsed = Date.now();
  return session;
}

function safeUsername() {
  return "fb_" + crypto.randomBytes(8).toString("hex");
}

async function createLinuxUser(username, workspace) {
  await execFileAsync("useradd", [
    "--no-create-home",
    "--user-group",
    "--home-dir", workspace,
    "--shell", "/bin/bash",
    username
  ]);
  await fs.chown(workspace, (await fs.stat(workspace)).uid, (await fs.stat(workspace)).gid).catch(() => {});
  await execFileAsync("chown", [username + ":" + username, workspace]);
  await execFileAsync("chmod", ["700", workspace]);
}

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    service: "framebench-linux",
    status: "online",
    runtimes: ["bash", "python3", "node", "git"]
  });
});

app.post("/v1/sessions", createSessionLimit, async (_req, res) => {
  const token = crypto.randomBytes(32).toString("hex");
  const username = safeUsername();
  const workspace = path.join(WORKSPACE_ROOT, username);

  try {
    await fs.mkdir(workspace, { recursive: true, mode: 0o700 });
    await createLinuxUser(username, workspace);

    const session = {
      username,
      workspace,
      createdAt: Date.now(),
      lastUsed: Date.now()
    };
    sessions.set(token, session);

    res.status(201).json({
      ok: true,
      sessionToken: token,
      workingDirectory: "/",
      expiresAfterMinutesOfInactivity: 60
    });
  } catch (error) {
    await fs.rm(workspace, { recursive: true, force: true }).catch(() => {});
    console.error("Session creation failed:", error);
    sendError(res, 500, "Could not create a Linux session.");
  }
});

app.post("/v1/command", async (req, res) => {
  const session = getSession(req);
  if (!session) return sendError(res, 401, "Invalid or expired session. Create a new session.");

  const command = req.body && req.body.command;
  if (typeof command !== "string" || !command.trim()) {
    return sendError(res, 400, "A non-empty command string is required.");
  }
  if (command.length > 10000 || command.includes("\0")) {
    return sendError(res, 400, "Command is too long or contains an invalid character.");
  }

  const requestedCwd = typeof req.body.cwd === "string" ? req.body.cwd : ".";
  if (requestedCwd.startsWith("/") || requestedCwd.includes("\0")) {
    return sendError(res, 400, "cwd must be a relative path inside your workspace.");
  }

  const cwd = path.resolve(session.workspace, requestedCwd || ".");
  if (cwd !== session.workspace && !cwd.startsWith(session.workspace + path.sep)) {
    return sendError(res, 400, "Working directory must stay inside your workspace.");
  }

  const startedAt = Date.now();
  try {
    await fs.mkdir(cwd, { recursive: true });

    const shellCommand = [
      "ulimit -t 15",
      "ulimit -f 8192",
      "ulimit -v 1048576",
      "ulimit -n 128",
      "ulimit -u 64",
      command
    ].join("; ");

    const result = await execFileAsync("setpriv", [
      "--reuid", session.username,
      "--regid", session.username,
      "--init-groups",
      "--inh-caps=-all",
      "--bounding-set=-all",
      "--",
      "/bin/bash",
      "--noprofile",
      "--norc",
      "-lc",
      shellCommand
    ], {
      cwd,
      timeout: 20000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
      env: {
        PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        HOME: session.workspace,
        USER: session.username,
        LOGNAME: session.username,
        TERM: "xterm-256color"
      }
    });

    const relativeCwd = path.relative(session.workspace, cwd);
    res.json({
      ok: true,
      output: (result.stdout || "") + (result.stderr || ""),
      stdout: result.stdout || "",
      stderr: result.stderr || "",
      exitCode: 0,
      cwd: "/" + relativeCwd,
      durationMs: Date.now() - startedAt
    });
  } catch (error) {
    const timedOut = error.killed || error.signal === "SIGTERM";
    const stdout = String(error.stdout || "");
    const stderr = String(error.stderr || "");
    res.json({
      ok: true,
      output: (stdout + stderr + (timedOut ? "\n[Command timed out]" : "" )).slice(0, 60000),
      stdout,
      stderr,
      exitCode: Number.isInteger(error.code) ? error.code : 1,
      cwd: "/" + path.relative(session.workspace, cwd),
      timedOut,
      durationMs: Date.now() - startedAt
    });
  }
});

app.delete("/v1/sessions", async (req, res) => {
  const token = getBearerToken(req);
  const session = token && sessions.get(token);
  if (!session) return sendError(res, 401, "Invalid or expired session.");

  sessions.delete(token);
  await execFileAsync("userdel", [session.username]).catch(() => {});
  await fs.rm(session.workspace, { recursive: true, force: true }).catch(() => {});
  res.json({ ok: true });
});

// Expire idle sessions. Workspaces are removed when the container process is alive.
setInterval(async () => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [token, session] of sessions) {
    if (session.lastUsed >= cutoff) continue;
    sessions.delete(token);
    await execFileAsync("userdel", [session.username]).catch(() => {});
    await fs.rm(session.workspace, { recursive: true, force: true }).catch(() => {});
  }
}, 5 * 60 * 1000).unref();

app.listen(PORT, "0.0.0.0", () => {
  console.log("Frame Bench Linux API listening on port " + PORT);
});
