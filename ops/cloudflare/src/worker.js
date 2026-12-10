import { generateAdvice, inputValid, readJSON } from "./outing-now.js";
import { siteOrigin, siteOrigins } from "./site.js";
export { OutingAdviceJob } from "./outing-job.js";

const API = "/api/news-refresh";
const ACTIONS = "https://api.github.com/repos/ZrBac/news/actions";
const WORKFLOW = "/workflows/news.yml";
const BRANCH = "main";
const MANUAL_INTERVAL = 900_000;
const RECOVERY_INTERVAL = 7_200_000;
const NEWS_CRON = "0 1,4,7,10,13 * * *";
const DAILY_CRON = "12 1 * * *";
const WATCHDOG_CRON = "37 1-13 * * *";
const NEWS_HOURS = [9, 12, 15, 18, 21];
const DAILY_HOURS = [9];

function daytimeSlot(now, hours) {
  const china = new Date(now + 8 * 3_600_000), hour = china.getUTCHours();
  if (hour < 9 || hour > 21) return null;
  china.setUTCHours(hours.findLast(start => start <= hour), 0, 0, 0);
  return china.getTime() - 8 * 3_600_000;
}

function timestamp(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new Error("invalid_timestamp");
  return time;
}

function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

async function boundedText(response, maximum) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) throw new Error("body_too_large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(bytes);
}

function coordinator(env) {
  return env.COORDINATOR.get(env.COORDINATOR.idFromName("news"));
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,"0")).join("");
}

function registeredDevice(env, hash) {
  return (env.OUTING_DEVICE_HASHES || "").split(",").some(entry => entry.trim() === hash);
}

async function recordAccess(request, env, profile) {
  const token = /^Bearer ([A-Za-z0-9_-]{32,100})$/.exec(request.headers.get("Authorization") || "")?.[1];
  if (!token) return false;
  const hash = await sha256(token);
  return registeredDevice(env, hash) ||
    (profile && request.method === "GET" && hash === env.OUTING_READER_HASH);
}

export default {
  async fetch(request, env) {
    const origins = siteOrigins(env);
    const origin = request.headers.get("Origin");
    const reply = (body, code = 200) => {
      const response = json(body, code);
      if (origins.has(origin))
        response.headers.set("Access-Control-Allow-Origin", origin);
      response.headers.set("Vary", "Origin");
      response.headers.set(
        "Access-Control-Allow-Methods",
        "GET, POST, OPTIONS",
      );
      response.headers.set(
        "Access-Control-Allow-Headers",
        "X-News-Refresh, Content-Type, Authorization",
      );
      response.headers.set("Access-Control-Max-Age", "600");
      response.headers.set("X-Content-Type-Options", "nosniff");
      return response;
    };
    const { pathname, search, searchParams } = new URL(request.url);
    if (pathname === "/api/outings/device" && !search) {
      if (!origins.has(origin) || !origin.startsWith("https://")) return reply({status:"forbidden"}, 403);
      if (request.method === "OPTIONS") return reply({status:"ok"});
      // Browsers can check the connection without sending a code or touching the failure counter.
      if (request.method === "GET") return reply({status:"ready"});
      if (request.method !== "POST") return reply({status:"method_not_allowed"}, 405);
      try {
        const {success} = await env.REQUEST_LIMITER.limit({key:"device-check:" + (request.headers.get("CF-Connecting-IP") || "unknown")});
        if (!success) return reply({status:"busy"}, 429);
        let input;
        try { input = await readJSON(request, 128); } catch { return reply({status:"invalid_request"}, 400); }
        if (typeof input?.code !== "string" || !/^\d{6}$/.test(input.code)) return reply({status:"invalid_request"}, 400);
        const gate = env.COORDINATOR.get(env.COORDINATOR.idFromName("outing-devices"));
        const response = await gate.fetch(new Request("https://internal/verify-device", {method:"POST", body:input.code}));
        return reply(await response.json(), response.status);
      } catch { return reply({status:"unavailable"}, 503); }
    }
    const jobRoute = /^\/api\/outings\/now\/jobs\/([a-f0-9]{32})$/.exec(pathname);
    if (jobRoute && !search) {
      if (!origins.has(origin)) return reply({status:"forbidden"}, 403);
      if (request.method === "OPTIONS") return reply({status:"ok"});
      if (!["GET", "POST"].includes(request.method)) return reply({status:"method_not_allowed"}, 405);
      if (request.method === "POST" && !env.OPENAI_API_KEY) return reply({status:"unavailable"}, 503);
      try {
        const {success} = await env.REQUEST_LIMITER.limit({key:"outing-job:" + (request.headers.get("CF-Connecting-IP") || "unknown")});
        if (!success) return reply({status:"busy",retryAfter:30}, 429);
        let input;
        if (request.method === "POST") {
          try { input = await readJSON(request, 4096); } catch { return reply({status:"invalid_request"}, 400); }
          if (!inputValid(input)) return reply({status:"invalid_request"}, 400);
        }
        const object = env.ADVICE_JOBS.get(env.ADVICE_JOBS.idFromName(jobRoute[1]));
        const response = await object.fetch(new Request("https://internal/job", {method:request.method,
          ...(input ? {body:JSON.stringify(input)} : {})}));
        return reply(await response.json(), response.status);
      } catch { return reply({status:"unavailable"}, 503); }
    }
    if (pathname === "/api/outings/now" && !search) {
      if (!origins.has(origin)) return reply({status:"forbidden"}, 403);
      if (request.method === "OPTIONS") return reply({status:"ok"});
      if (request.method !== "POST") return reply({status:"method_not_allowed"}, 405);
      let input;
      try { input = await readJSON(request, 4096); }
      catch { return reply({status:"invalid_request"}, 400); }
      if (!inputValid(input)) return reply({status:"invalid_request"}, 400);
      if (!env.OPENAI_API_KEY) return reply({status:"unavailable"}, 503);
      const gate = env.COORDINATOR.get(env.COORDINATOR.idFromName("outing-advice"));
      let lease;
      try {
        const {success} = await env.REQUEST_LIMITER.limit({key:"outing-now:" + (request.headers.get("CF-Connecting-IP") || "unknown")});
        if (!success) return reply({status:"busy",retryAfter:60}, 429);
        const permit = await gate.fetch(new Request("https://internal/advice-acquire", {method:"POST"}));
        const reservation = await permit.json();
        if (!permit.ok) return reply(reservation, permit.status);
        lease = reservation.lease;
        return reply(await generateAdvice(env, input));
      } catch (error) {
        const status = error.message === "timeout" ? "timeout" : error.message === "upstream_busy" ? "busy" : "unavailable";
        const cause = /^(?:(?:context|model)_http_[1-5]\d\d|context_unavailable|invalid_response|upstream_busy|timeout|response_too_large)$/.test(error.message) ? error.message : "internal";
        console.error(JSON.stringify({event:"outing_now_failed",status,cause}));
        return reply({status}, status === "timeout" ? 504 : status === "busy" ? 429 : 503);
      } finally {
        if (lease) {
          try { await gate.fetch(new Request("https://internal/advice-release", {method:"POST",body:JSON.stringify({lease})})); }
          catch { /* Leases also expire, including after a disconnected client. */ }
        }
      }
    }
    const outingRoute = {"/api/outings/profile":"/outing-profile", "/api/outings/journal":"/outing-journal"}[pathname];
    const journalVersion = pathname === "/api/outings/journal" && /^\?version=\d{1,15}$/.test(search);
    // These are shared website records, intentionally without visitor identity.
    // The publishing credential only reads recommendation preferences.
    if (outingRoute && (!search || journalVersion)) {
      if (origin && !origins.has(origin)) return reply({ status: "forbidden" }, 403);
      if (request.method === "OPTIONS" && origins.has(origin)) return reply({ status: "ok" });
      if (!["GET", "POST"].includes(request.method)) return reply({ status: "method_not_allowed" }, 405);
      if (request.method === "POST" && !origins.has(origin)) return reply({ status: "forbidden" }, 403);
      try {
        const { success } = await env.REQUEST_LIMITER.limit({ key: "outings:" + (request.headers.get("CF-Connecting-IP") || "build") });
        if (!success) return reply({ status: "busy" }, 429);
        if (!await recordAccess(request, env, pathname === "/api/outings/profile"))
          return reply({status:"device_required"}, 401);
        let body;
        try { body = request.method === "POST" ? await boundedText(request, 32768) : undefined; }
        catch { return reply({status:"invalid_request"}, 413); }
        const object = env.COORDINATOR.get(env.COORDINATOR.idFromName("outings"));
        const response = await object.fetch(new Request("https://internal" + outingRoute + (journalVersion ? "?version=" + searchParams.get("version") : ""), {
          method: request.method, ...(body !== undefined ? { body } : {}),
        }));
        return reply(await response.json(), response.status);
      } catch { return reply({ status: "unavailable" }, 503); }
    }
    const outingStatus = pathname === API + "/status" && search === "?scope=outings";
    if (![API, API + "/status"].includes(pathname) || (search && !outingStatus))
      return reply({ status: "not_found" }, 404);
    if (!origins.has(origin)) return reply({ status: "forbidden" }, 403);
    if (request.method === "OPTIONS") return reply({ status: "ok" });
    const action =
      request.method === "GET" && pathname === API + "/status"
        ? (outingStatus ? "outing-status" : "status")
        : request.method === "POST" && pathname === API
          ? "trigger"
          : null;
    if (!action) return reply({ status: "method_not_allowed" }, 405);
    try {
      const { success } = await env.REQUEST_LIMITER.limit({
        key: request.headers.get("CF-Connecting-IP") || "unknown",
      });
      if (!success) return reply({ status: "busy", retryAfter: 60 }, 429);
      let scope = "news", requestId;
      if (action === "trigger") {
        if (request.headers.get("X-News-Refresh") !== "1")
          return reply({ status: "forbidden" }, 403);
        let body;
        try {
          body = (await boundedText(request, 128)).trim();
        } catch {
          return reply({ status: "invalid_request" }, 413);
        }
        if (body !== "" && body !== "{}") {
          try {
            const input = JSON.parse(body);
            if (input?.scope !== "outings" || Object.keys(input).some(key => !["scope", "requestId"].includes(key)) ||
                ("requestId" in input && !(typeof input.requestId === "string" && /^[a-f0-9]{32}$/.test(input.requestId)))) throw new Error();
            scope = "outings";
            requestId = input.requestId;
          } catch { return reply({ status: "invalid_request" }, 400); }
        }
        if (env.MANUAL_ENABLED !== "true")
          return reply({ status: "unavailable" }, 503);
      }
      const response = await coordinator(env).fetch(new Request("https://internal/" + action,
        action === "trigger" ? {method:"POST", body:JSON.stringify({scope, requestId})} : {}));
      return reply(await response.json(), response.status);
    } catch {
      console.error(JSON.stringify({ event: "refresh_api_failed" }));
      return reply({ status: "unavailable" }, 503);
    }
  },
  async scheduled(_event, env) {
    if (env.SCHEDULE_ENABLED === "true" && (_event.cron === NEWS_CRON || _event.cron === DAILY_CRON)) {
      const response = await coordinator(env).fetch("https://internal/" + (_event.cron === NEWS_CRON ? "periodic" : "periodic-outings"));
      if (!response.ok) throw new Error("scheduled_refresh_failed");
      console.log(JSON.stringify({event:"scheduled_refresh", ...await response.json()}));
      return;
    }
    if (env.WATCHDOG_ENABLED !== "true" || _event.cron !== WATCHDOG_CRON) return;
    const checks = env.SCHEDULE_ENABLED === "true" ? ["check", "check-outings"] : ["check"];
    let failed = false;
    for (const action of checks) {
      const response = await coordinator(env).fetch("https://internal/" + action);
      const result = await response.json();
      console.log(JSON.stringify({event:"watchdog", action, ...result}));
      if (!response.ok) failed = true;
    }
    if (failed) throw new Error("watchdog_failed");
  },
};

// One SQLite-backed Durable Object serializes manual and scheduled requests globally.
// Persistent budgets survive restarts; all network calls have bounded deadlines.
export class NewsCoordinator {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.runsCache = null;
    this.errorUntil = 0;
  }

  async fetch(request) {
    return this.ctx.blockConcurrencyWhile(async () => {
      try {
        if (Date.now() < this.errorUntil)
          return json({ status: "unavailable" }, 503);
        const action = new URL(request.url).pathname;
        if (action === "/verify-device" && request.method === "POST") return await this.verifyDevice(await request.text());
        if (["/advice-acquire", "/advice-release"].includes(action) && request.method === "POST") return await this.advicePermit(action, request);
        if (action === "/outing-profile") return await this.outingProfile(request);
        if (action === "/outing-journal") return await this.outingJournal(request);
        if (action === "/status") return json(await this.status());
        if (action === "/outing-status") return json(await this.outingStatus());
        if (action === "/trigger" && this.env.MANUAL_ENABLED === "true") {
          const input = request.method === "POST" ? await request.json() : {};
          return json(await this.trigger(input.scope === "outings" ? "outings" : "news", input.requestId));
        }
        if (action === "/check" && this.env.WATCHDOG_ENABLED === "true")
          return json(await this.check());
        if (action === "/periodic" && this.env.SCHEDULE_ENABLED === "true")
          return json(await this.periodic());
        if (action === "/periodic-outings" && this.env.SCHEDULE_ENABLED === "true")
          return json(await this.periodicDaily(false));
        if (action === "/check-outings" && this.env.WATCHDOG_ENABLED === "true" && this.env.SCHEDULE_ENABLED === "true")
          return json(await this.periodicDaily(true));
        return json({ status: "not_found" }, 404);
      } catch {
        // Avoid retry storms on expired credentials or an upstream outage. No secrets in logs.
        this.errorUntil = Date.now() + 10_000;
        console.error(JSON.stringify({ event: "coordinator_failed" }));
        return json({ status: "unavailable" }, 503);
      }
    });
  }

  async verifyDevice(code) {
    const pairs = JSON.parse(this.env.OUTING_DEVICE_ENROLLMENT || "[]");
    if (!Array.isArray(pairs) || pairs.length !== 2 || !pairs.every(p =>
      /^[A-Za-z0-9_-]{32,100}$/.test(p?.token) && /^[a-f0-9]{64}$/.test(p?.pinHash))) return json({status:"unavailable"}, 503);
    const now = Date.now();
    const failures = (await this.ctx.storage.get("deviceFailures") || []).filter(t => t > now - 15 * 60000);
    if (failures.length >= 5) return json({status:"busy"}, 429);
    const checks = await Promise.all(pairs.map(p => sha256(p.token + ":" + code)));
    const match = pairs.find((p, i) => p.pinHash === checks[i]);
    if (!match) {
      await this.ctx.storage.put("deviceFailures", [...failures, now]);
      return json({status:"device_required"}, 401);
    }
    if (!registeredDevice(this.env, await sha256(match.token))) return json({status:"unavailable"}, 503);
    return json({token:match.token});
  }

  async advicePermit(action, request) {
    const now = Date.now();
    const saved = await this.ctx.storage.get("advicePermit") || {leases:[], recent:[]};
    saved.leases = saved.leases.filter(l => l.expires > now);
    saved.recent = saved.recent.filter(t => t > now - 60000);
    if (action === "/advice-release") {
      const {lease} = await request.json();
      saved.leases = saved.leases.filter(l => l.id !== lease);
      await this.ctx.storage.put("advicePermit", saved);
      return json({status:"ok"});
    }
    if (saved.leases.length >= 2 || saved.recent.length >= 6) return json({status:"busy",retryAfter:30}, 429);
    const lease = crypto.randomUUID();
    saved.leases.push({id:lease, expires:now + 150000});
    saved.recent.push(now);
    await this.ctx.storage.put("advicePermit", saved);
    return json({status:"ok",lease});
  }

  async outingProfile(request) {
    const profile = await this.ctx.storage.get("outingProfile") || { schema: 1, settings: {}, records: [], updatedAt: null };
    if (request.method === "GET") return json(profile);
    let input;
    try { input = JSON.parse(await boundedText(request, 8192)); }
    catch { return json({ status: "invalid_request" }, 400); }
    if (!input || typeof input !== "object" || Array.isArray(input)) return json({ status: "invalid_request" }, 400);
    const stamp = new Date().toISOString();
    if (input.action === "settings") {
      if (typeof input.startArea !== "string" || input.startArea.length > 50 ||
          !Number.isInteger(input.people) || input.people < 1 || input.people > 10 ||
          !["car", "transit"].includes(input.transport)) return json({ status: "invalid_request" }, 400);
      profile.settings = { ...profile.settings, startArea: input.startArea.trim(), people: input.people, transport: input.transport };
    } else if (input.action === "suggestion") {
      if (typeof input.text !== "string" || input.text.length > 600) return json({status:"invalid_request"},400);
      profile.settings = {...profile.settings, weekendNote:input.text.trim(), weekendNoteUpdatedAt:stamp};
    } else if (["record", "remove"].includes(input.action)) {
      if (typeof input.id !== "string" || !/^(place|event):[a-z0-9-]{1,100}$/.test(input.id))
        return json({ status: "invalid_request" }, 400);
      if (input.action === "record") {
        if (!["visited", "want", "dismiss"].includes(input.status) || typeof input.title !== "string" ||
            !input.title.trim() || input.title.length > 150) return json({ status: "invalid_request" }, 400);
        const record = { id: input.id, title: input.title.trim(), status: input.status, updatedAt: stamp };
        if (input.url !== undefined) {
          try {
            const url = new URL(input.url);
            if (url.protocol !== "https:" || url.username || url.password || input.url.length > 1500) throw new Error();
            record.url = url.href;
          } catch { return json({status:"invalid_request"},400); }
        }
        for (const key of ["area", "day"]) {
          if (input[key] !== undefined && (typeof input[key] !== "string" || input[key].length > 120))
            return json({status:"invalid_request"},400);
          if (input[key]) record[key] = input[key];
        }
        profile.records = [record, ...profile.records.filter(r => r.id !== input.id)].slice(0, 300);
      } else profile.records = profile.records.filter(r => r.id !== input.id);
    } else return json({ status: "invalid_request" }, 400);
    profile.updatedAt = stamp;
    await this.ctx.storage.put("outingProfile", profile);
    return json(profile);
  }

  async outingJournal(request) {
    const storage = this.ctx.storage;
    const meta = await storage.get("journalMeta") || {version:0, count:0};
    if (request.method === "GET") {
      const version = new URL(request.url).searchParams.get("version");
      if (version !== null && Number(version) === meta.version)
        return json({schema:1, version:meta.version, unchanged:true});
      const records = [];
      let startAfter;
      do {
        const page = await storage.list({prefix:"journal-entry:", limit:500, ...(startAfter ? {startAfter} : {})});
        for (const [key, entry] of page) {
          if (!entry.deleted) records.push(entry);
          startAfter = key;
        }
        if (page.size < 500) break;
      } while (true);
      records.sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return json({schema:1, version:meta.version, records});
    }
    let input;
    try { input = JSON.parse(await boundedText(request, 32768)); }
    catch { return json({status:"invalid_request"}, 400); }
    const idValid = id => typeof id === "string" && /^evening-[a-f0-9]{24}$/.test(id);
    const recordValid = r => r && idValid(r.id) && /^event:tonight-[a-z0-9-]{1,70}$/.test(r.activityId) &&
      typeof r.title === "string" && r.title.trim() && r.title.length <= 80 &&
      typeof r.createdAt === "string" && /^\d{4}-\d{2}-\d{2}T/.test(r.createdAt) && Number.isFinite(Date.parse(r.createdAt)) &&
      typeof r.note === "string" && r.note.trim() && r.note.length <= 500 && typeof r.next === "string" && r.next.length <= 200;
    const ops = input?.operations;
    if (input?.schema !== 1 || !Array.isArray(ops) || !ops.length || ops.length > 10 ||
        !ops.every(op => op && typeof op.id === "string" && /^op-[a-f0-9]{24}$/.test(op.id) &&
          (op.action === "put" ? recordValid(op.record) : op.action === "remove" && idValid(op.recordId))) ||
        new Set(ops.map(op => op.id)).size !== ops.length) return json({status:"invalid_request"}, 400);
    const writes = {}, acknowledged = [];
    for (const op of ops) {
      acknowledged.push(op.id);
      const receipt = "journal-op:" + op.id;
      if (await storage.get(receipt)) continue;
      const key = "journal-entry:" + (op.action === "put" ? op.record.id : op.recordId);
      const previous = writes[key] || await storage.get(key);
      if (op.action === "put" && (!previous || previous.deleted)) {
        if (meta.count >= 2000) return json({status:"journal_full"}, 409);
        const r = op.record;
        writes[key] = {id:r.id, activityId:r.activityId, title:r.title, createdAt:r.createdAt, note:r.note, next:r.next};
        meta.count++; meta.version++;
      } else if (op.action === "remove" && previous && !previous.deleted) {
        writes[key] = {deleted:true}; meta.count--; meta.version++;
      }
      writes[receipt] = true;
    }
    // Save individual small entries, receipts and the revision in one atomic
    // write. A lost response can be retried without resurrecting a deletion.
    await storage.put({...writes, journalMeta:meta});
    return json({schema:1, version:meta.version, acknowledged});
  }

  async upstream(url, options = {}, maximum = 300_000) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    try {
      const response = await fetch(url, {
        ...options,
        redirect: "manual",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("upstream_failed");
      const body = await boundedText(response, maximum);
      return body ? JSON.parse(body) : null;
    } finally {
      clearTimeout(timeout);
    }
  }

  github(path, options = {}) {
    if (!this.env.GITHUB_TOKEN) throw new Error("missing_secret");
    return this.upstream(ACTIONS + path, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.env.GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "NewsRefreshWorker",
        "Content-Type": "application/json",
      },
    });
  }

  async runs() {
    if (this.runsCache && Date.now() - this.runsCache.at < 10_000)
      return this.runsCache.runs;
    const data = await this.github(WORKFLOW + `/runs?branch=${BRANCH}&per_page=20`);
    if (!Array.isArray(data?.workflow_runs)) throw new Error("invalid_runs");
    const runs = data.workflow_runs.map((r) => {
      if (!Number.isSafeInteger(r.id) || typeof r.status !== "string")
        throw new Error("invalid_run");
      return {
        id: r.id,
        status: r.status,
        conclusion: r.conclusion,
        created: timestamp(r.created_at),
      };
    });
    runs.sort((a, b) => b.created - a.created);
    this.runsCache = { at: Date.now(), runs };
    return runs;
  }

  async published() {
    const data = await this.upstream(
      siteOrigin(this.env) + "/data/status.json?health=" + Date.now(),
      {
        headers: { "Cache-Control": "no-cache" },
      },
      4096,
    );
    const updated = timestamp(data?.updatedAt);
    if (updated > Date.now() + 600_000) throw new Error("future_publication");
    const newsCheckedAt = data.newsCheckedAt || data.updatedAt;
    if (timestamp(newsCheckedAt) > Date.now() + 600_000) throw new Error("future_news_check");
    const dailyTime = Math.min(Date.parse(data.outingsCheckedAt), Date.parse(data.marketCheckedAt));
    return {updatedAt:data.updatedAt, newsCheckedAt, dailyCheckedAt:
      Number.isFinite(dailyTime) && dailyTime <= Date.now() + 300_000 ? dailyTime : 0};
  }

  async status() {
    const runs = await this.runs();
    const state = await this.ctx.storage.get("request");
    const active = runs.find((r) => r.status !== "completed");
    if (active)
      return {
        status: "running",
        runId: active.id,
        baselineAt: state?.baselineAt,
      };
    if (!state) return { status: "idle" };
    // A timed-out dispatch can still succeed; discover the eventual run by creation time.
    const run = runs.find((r) => r.created >= state.requestedAt - 5000);
    if (run)
      return {
        status: run.conclusion === "success" ? "ready" : "failed",
        runId: run.id,
        baselineAt: state.baselineAt,
      };
    return {
      status: Date.now() - state.requestedAt < 120_000 ? "running" : "failed",
      baselineAt: state.baselineAt,
    };
  }

  async outingStatus(search) {
    search ||= await this.ctx.storage.get("outingSearch");
    if (!search) return {status:"idle"};
    if (!search.runId || search.status !== "running") return search;
    const run = await this.github("/runs/" + search.runId);
    if (run?.id !== search.runId || typeof run.status !== "string") throw new Error("invalid_run");
    if (run.status !== "completed") return {...search, queued:["queued","requested","pending","waiting"].includes(run.status)};
    search.status = run.conclusion === "success" ? "ready" : "failed";
    await this.ctx.storage.put("outingSearch", search);
    return search;
  }

  async dispatch(baselineAt, reservation, scope = "news", automatic = false, requestId) {
    const now = Date.now();
    // Persist every budget before issuing a request which may succeed despite a timeout.
    const values = { ...reservation, request: { requestedAt: now, baselineAt, scope } };
    if (scope === "daily") values.lastDailyRequest = now;
    if (scope === "outings" || scope === "daily") values.lastOutingRequest = now;
    const manualOuting = scope === "outings" && !automatic;
    if (manualOuting) values.outingSearch = {requestedAt:now, baselineAt, requestId:requestId || null, status:"unconfirmed"};
    await this.ctx.storage.put(values);
    this.runsCache = null;
    const details = await this.github(WORKFLOW + "/dispatches", {
      method: "POST",
      body: JSON.stringify({ ref: BRANCH, ...(manualOuting ? {return_run_details:true} : {}), inputs:{
        news_mode: scope === "daily" ? "daily" : scope === "outings" ? "skip" : automatic ? "auto" : "force",
        ...(scope === "outings" && !automatic ? {refresh_outings:"true"} : {}),
      } }),
    });
    if (manualOuting) {
      const search = values.outingSearch;
      if (Number.isSafeInteger(details?.workflow_run_id) && details.workflow_run_id > 0) {
        search.runId = details.workflow_run_id;
        search.status = "running";
        await this.ctx.storage.put("outingSearch", search);
      }
      return search;
    }
    return { status: "running", baselineAt };
  }

  async trigger(scope = "news", requestId) {
    const now = Date.now();
    if (scope === "outings" && requestId) {
      const previous = await this.ctx.storage.get("outingSearch");
      if (previous?.requestId === requestId) return this.outingStatus(previous);
    }
    const runs = await this.runs();
    const active = runs.find((r) => r.status !== "completed");
    if (active) return { status: scope === "outings" ? "busy" : "running", runId: active.id };
    const state = await this.ctx.storage.get("request");
    const recent = scope === "outings" ? await this.ctx.storage.get("lastOutingRequest") || 0 : Math.max(
      state?.requestedAt || 0,
      ...runs.map((r) => r.created),
    );
    if (now - recent < MANUAL_INTERVAL)
      return {
        status: "cooldown",
        retryAfter: Math.ceil((MANUAL_INTERVAL - now + recent) / 1000),
      };
    const {updatedAt:baselineAt, newsCheckedAt} = await this.published();
    if (scope !== "outings" && now - timestamp(newsCheckedAt) < MANUAL_INTERVAL)
      return { status: "fresh", updatedAt: baselineAt };
    return this.dispatch(baselineAt, undefined, scope, false, requestId);
  }

  async periodic() {
    const now = Date.now(), slot = daytimeSlot(now, NEWS_HOURS);
    if (slot === null) return {status:"outside_schedule"};
    const runs = await this.runs();
    if (runs.some(r => r.status !== "completed")) return {status:"run_active"};
    const {updatedAt:baselineAt, newsCheckedAt} = await this.published();
    const request = await this.ctx.storage.get("request");
    const recent = Math.max(request?.requestedAt || 0, ...runs.map(r=>r.created));
    if (now-recent < MANUAL_INTERVAL) return {status:"cooldown"};
    if (timestamp(newsCheckedAt) >= slot) return {status:"fresh"};
    return this.dispatch(baselineAt, undefined, "news", true);
  }

  async periodicDaily(recovery) {
    const now = Date.now(), slot = daytimeSlot(now, DAILY_HOURS);
    if (slot === null || (recovery && now - slot < 30 * 60000)) return {status:"outside_schedule"};
    const {updatedAt, dailyCheckedAt} = await this.published();
    if (dailyCheckedAt >= slot) return {status:"fresh"};
    const last = await this.ctx.storage.get("lastDailyRequest") || 0;
    if ((!recovery && last >= slot) || now - last < MANUAL_INTERVAL) return {status:"cooldown"};
    if (recovery && await this.ctx.storage.get("dailyRecoverySlot") === slot) return {status:"retry_limit"};
    if ((await this.runs()).some(run => run.status !== "completed")) return {status:"run_active"};
    return this.dispatch(updatedAt, recovery ? {dailyRecoverySlot:slot} : undefined, "daily", true);
  }

  async check() {
    const now = Date.now();
    const slot = daytimeSlot(now, NEWS_HOURS);
    if (slot === null) return {status:"outside_schedule"};
    const {updatedAt:baselineAt, newsCheckedAt} = await this.published();
    const updated = timestamp(newsCheckedAt);
    let state = await this.ctx.storage.get("recovery");
    if (state && updated < timestamp(state.baselineAt))
      return { status: "older_cached_response" };
    if (!state || updated > timestamp(state.baselineAt))
      state = { baselineAt:newsCheckedAt, attempts: [] };
    state.attempts = state.attempts.filter((t) => t > now - 86_400_000);
    await this.ctx.storage.put("recovery", state);
    if (updated >= slot || now - slot < 30 * 60_000)
      return { status: "fresh", updatedAt: baselineAt };
    const runs = await this.runs();
    if (runs.some((r) => r.status !== "completed"))
      return { status: "run_active" };
    const manual = await this.ctx.storage.get("request");
    const recent = Math.max(
      manual?.requestedAt || 0,
      ...state.attempts,
      ...runs.map((r) => r.created),
    );
    if (now - recent < 30 * 60_000 || state.attempts.some(t => now - t < RECOVERY_INTERVAL))
      return { status: "cooldown" };
    if (state.attempts.length >= 3) return { status: "retry_limit" };
    state.attempts.push(now);
    await this.dispatch(baselineAt, {recovery:state}, "news", true);
    return {
      status: "dispatched",
      updatedAt: baselineAt,
      attempts: state.attempts.length,
    };
  }
}
