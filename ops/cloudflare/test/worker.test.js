import test from "node:test";
import assert from "node:assert/strict";
import worker, { NewsCoordinator } from "../src/worker.js";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-09-24T02:00:00Z");
const iso = (value) => new Date(value).toISOString();

function harness(t, initial = {}) {
  let now = NOW;
  t.mock.method(Date, "now", () => now);
  const stored = new Map(Object.entries(structuredClone(initial)));
  const storage = {
    async get(key) {
      return structuredClone(stored.get(key));
    },
    async put(key, value) {
      if (typeof key === "object")
        for (const [k, v] of Object.entries(key))
          stored.set(k, structuredClone(v));
      else stored.set(key, structuredClone(value));
    },
  };
  let serial = Promise.resolve();
  const ctx = {
    storage,
    blockConcurrencyWhile(fn) {
      const next = serial.then(fn);
      serial = next.catch(() => {});
      return next;
    },
  };
  const h = {
    runs: [],
    updatedAt: iso(NOW - 3 * HOUR),
    dispatches: 0,
    expectedDispatch: {ref:"main",inputs:{news_mode:"force"}},
    queries: 0,
    fail: null,
    stored,
    advance(ms) {
      now += ms;
    },
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.startsWith(h.env.NEWS_SITE_URL + "/data/status.json?")) {
      if (h.fail === "health") return new Response("", { status: 502 });
      return Response.json({ updatedAt: h.updatedAt, newsCheckedAt:h.newsCheckedAt, outingsCheckedAt:h.outingsCheckedAt, marketCheckedAt:h.marketCheckedAt });
    }
    if (url === "https://api.github.com/repos/ZrBac/news/actions/runs/456")
      return Response.json(h.outingRun || {id:456,status:"queued"});
    assert(
      url.startsWith(
        "https://api.github.com/repos/ZrBac/news/actions/workflows/news.yml/",
      ),
    );
    assert.equal(options.headers.Authorization, "Bearer test-only");
    if (url.endsWith("/dispatches")) {
      h.dispatches++;
      assert.deepEqual(JSON.parse(options.body), h.expectedDispatch);
      assert(stored.has("request"), "cooldown must be durable before dispatch");
      if (h.fail === "dispatch") throw new Error("timeout");
      if (h.expectedDispatch.return_run_details) return Response.json({workflow_run_id:456});
      return new Response(null, { status: 204 });
    }
    assert.equal(new URL(url).searchParams.get("branch"), "main");
    h.queries++;
    if (h.fail === "runs") return new Response("", { status: 503 });
    return Response.json({ workflow_runs: h.runs });
  });
  const env = { NEWS_SITE_URL: "https://news.example.com",
    GITHUB_TOKEN: "test-only",
    MANUAL_ENABLED: "true",
    WATCHDOG_ENABLED: "true",
    SCHEDULE_ENABLED: "true",
    REQUEST_LIMITER: {
      async limit() {
        return { success: true };
      },
    },
  };
  let controller;
  h.restart = () => {
    controller = new NewsCoordinator(ctx, env);
  };
  h.restart();
  env.COORDINATOR = {
    idFromName: (name) => name,
    get: () => ({ fetch: (url) => controller.fetch(new Request(url)) }),
  };
  h.env = env;
  h.call = (path) => controller.fetch(new Request("https://internal/" + path));
  h.result = async (path) => (await h.call(path)).json();
  h.public = (path = "/api/news-refresh", options = {}) =>
    worker.fetch(
      new Request("https://api.example.com" + path, {
        method: "POST",
        headers: { Origin: "https://news.example.com", "X-News-Refresh": "1" },
        body: "{}",
        ...options,
      }),
      env,
    );
  return h;
}

test("parallel manual and scheduled requests dispatch once; cooldown survives restart", async (t) => {
  const h = harness(t);
  const results = await Promise.all([
    h.result("trigger"),
    h.result("check"),
    h.result("trigger"),
  ]);
  assert.equal(h.dispatches, 1);
  assert.deepEqual(
    results.map((r) => r.status),
    ["running", "cooldown", "cooldown"],
  );
  h.restart();
  assert.equal((await h.result("trigger")).status, "cooldown");
  assert.equal(h.dispatches, 1);
});

test("three-hour scheduler shares manual concurrency and skips an already collected slot", async t => {
  const h=harness(t);
  h.expectedDispatch={ref:"main",inputs:{news_mode:"auto"}};
  const results=await Promise.all([h.result('periodic'),h.result('trigger'),h.result('periodic')]);
  assert.equal(h.dispatches,1);
  assert.equal(results[1].status,'cooldown');
  h.updatedAt=iso(Date.now());
  h.advance(30*60_000);
  assert.equal((await h.result('periodic')).status,'fresh');
  h.advance(100*60_000);
  await h.result('periodic');
  assert.equal(h.dispatches,2);
});

test("the 09:00 discovery slot can refresh a half-hour-old publication", async t => {
  const h=harness(t);
  h.expectedDispatch={ref:"main",inputs:{news_mode:"auto"}};
  h.advance(Date.parse('2026-09-25T01:00:00Z')-NOW);
  h.updatedAt=iso(Date.now()-30*60_000);
  await h.result('periodic');
  assert.equal(h.dispatches,1);
});

test("a full Beijing day has five news runs, one joint daily refresh and no overnight recovery", async t => {
  const h=harness(t), midnight=Date.parse('2026-09-25T00:00:00+08:00');
  h.advance(midnight-Date.now());
  h.updatedAt=h.newsCheckedAt=iso(midnight-3*HOUR+5*60_000);
  const slots=[], outings=[];
  for(let hour=0;hour<24;hour++) {
    h.advance(midnight+hour*HOUR-Date.now());
    const before=h.dispatches;
    h.expectedDispatch={ref:'main',inputs:{news_mode:'auto'}};
    // Guard against stray/duplicate deliveries, including outside the window.
    await worker.scheduled({cron:'0 1,4,7,10,13 * * *'},h.env);
    if(h.dispatches>before) {
      slots.push(hour);
      h.updatedAt=h.newsCheckedAt=iso(Date.now()+5*60_000);
    }
    if (hour===9) {
      h.advance(12*60_000);
      h.expectedDispatch={ref:'main',inputs:{news_mode:'daily'}};
      const cron='12 1 * * *';
      await worker.scheduled({cron},h.env);
      await worker.scheduled({cron},h.env);
      outings.push(hour);
      assert.equal(h.dispatches,slots.length+outings.length);
      h.updatedAt=h.outingsCheckedAt=h.marketCheckedAt=iso(Date.now()+3*60_000);
    }
    h.advance(midnight+hour*HOUR+37*60_000-Date.now());
    await worker.scheduled({cron:'37 1-13 * * *'},h.env);
    assert.equal(h.dispatches,slots.length+outings.length,'healthy slots never need an extra paid run');
  }
  assert.deepEqual(slots,[9,12,15,18,21]);
  assert.deepEqual(outings,[9]);
});

test("a missed weekend edition catches up once per slot regardless of a fresh news publication",async t=>{
  const h=harness(t);
  h.updatedAt=h.newsCheckedAt=iso(NOW);
  h.outingsCheckedAt=iso(NOW);
  h.marketCheckedAt=iso(NOW-18*HOUR);
  h.expectedDispatch={ref:"main",inputs:{news_mode:"daily"}};
  h.runs=[{id:123,status:"in_progress",created_at:iso(NOW-1000)}];
  assert.equal((await h.result("check-outings")).status,"run_active");
  h.runs=[];h.advance(11000);
  await worker.scheduled({cron:"37 1-13 * * *"},h.env);
  assert.equal(h.dispatches,1);
  h.restart();h.advance(HOUR);
  assert.equal((await h.result("check-outings")).status,"retry_limit");
  h.marketCheckedAt=iso(Date.now());
  assert.equal((await h.result("check-outings")).status,"fresh");
  h.advance(24*HOUR);
  assert.equal((await h.result("check-outings")).status,"running","a new slot has its own recovery budget");
  assert.equal(h.dispatches,2);
});

test("nighttime manual refresh remains available while automatic catch-up waits until morning", async t => {
  const h=harness(t);
  h.advance(Date.parse('2026-09-24T23:00:00+08:00')-Date.now());
  assert.equal((await h.result('check')).status,'outside_schedule');
  assert.equal((await h.result('periodic')).status,'outside_schedule');
  assert.equal(h.queries,0);
  assert.equal((await h.result('trigger')).status,'running');
  assert.equal(h.dispatches,1);
});

test("fresh outing publication cannot conceal missed news or suppress manual news refresh", async t => {
  const h=harness(t);
  h.updatedAt=iso(NOW);
  h.newsCheckedAt=iso(NOW-3*HOUR);
  h.expectedDispatch={ref:'main',inputs:{news_mode:'auto'}};
  assert.equal((await h.result('check')).status,'dispatched');
  h.advance(31*60_000);
  h.updatedAt=iso(Date.now());
  h.expectedDispatch={ref:'main',inputs:{news_mode:'force'}};
  assert.equal((await h.result('trigger')).status,'running');
});

test("timed-out dispatch consumes manual and recovery budgets across restarts", async (t) => {
  const h = harness(t);
  h.expectedDispatch={ref:"main",inputs:{news_mode:"auto"}};
  h.fail = "dispatch";
  assert.equal((await h.call("check")).status, 503);
  assert.equal(h.stored.get("recovery").attempts.length, 1);
  h.restart();
  assert.equal((await h.result("trigger")).status, "cooldown");
  assert.equal((await h.result("check")).status, "cooldown");
  assert.equal(h.dispatches, 1);
});

test("recovery stops after three attempts and resumes after a new publication", async (t) => {
  const h = harness(t);
  h.expectedDispatch={ref:"main",inputs:{news_mode:"auto"}};
  h.advance(37 * 60_000);
  for (let i = 0; i < 3; i++) {
    assert.equal((await h.result("check")).status, "dispatched");
    h.advance(2 * HOUR + 1);
  }
  assert.equal((await h.result("check")).status, "retry_limit");
  assert.equal(h.dispatches, 3);
  h.updatedAt = iso(Date.now());
  assert.equal((await h.result("check")).status, "fresh");
  assert.equal(h.stored.get("recovery").attempts.length, 0);
  h.advance(3 * HOUR + 37 * 60_000);
  assert.equal((await h.result("check")).status, "dispatched");
  assert.equal(h.dispatches, 4);
});

test("recovery refuses older cached data and does not reset the retry budget", async (t) => {
  const h = harness(t, {
    recovery: { baselineAt: iso(NOW - HOUR), attempts: [NOW - HOUR] },
  });
  assert.equal((await h.result("check")).status, "older_cached_response");
  assert.equal(h.stored.get("recovery").attempts.length, 1);
  assert.equal(h.dispatches, 0);
});

test("rolling 24 hour budget expires", async (t) => {
  const h = harness(t, {
    recovery: {
      baselineAt: iso(NOW - 3 * HOUR),
      attempts: [NOW - 25 * HOUR, NOW - 24 * HOUR - 1, NOW - 3 * HOUR],
    },
  });
  h.expectedDispatch={ref:"main",inputs:{news_mode:"auto"}};
  assert.equal((await h.result("check")).status, "dispatched");
  assert.equal(h.stored.get("recovery").attempts.length, 2);
});

test("active and recent GitHub runs suppress dispatch", async (t) => {
  const h = harness(t);
  h.runs = [{ id: 123, status: "queued", created_at: iso(NOW - 1000) }];
  assert.equal((await h.result("trigger")).status, "running");
  assert.equal((await h.result("check")).status, "run_active");
  h.advance(11_000);
  h.runs[0].status = "completed";
  assert.equal((await h.result("trigger")).status, "cooldown");
  assert.equal((await h.result("check")).status, "cooldown");
  assert.equal(h.dispatches, 0);
});

test("fresh publication skips dispatch; invalid/future health fails closed", async (t) => {
  const h = harness(t);
  h.updatedAt = iso(NOW);
  assert.equal((await h.result("trigger")).status, "fresh");
  h.updatedAt = "invalid";
  assert.equal((await h.call("check")).status, 503);
  h.advance(11_000);
  h.updatedAt = iso(NOW + HOUR);
  assert.equal((await h.call("check")).status, 503);
  assert.equal(h.dispatches, 0);
});

test("upstream errors do not dispatch or repeatedly query GitHub", async (t) => {
  const h = harness(t);
  h.fail = "runs";
  assert.equal((await h.call("trigger")).status, 503);
  assert.equal((await h.call("status")).status, 503);
  assert.equal(h.queries, 1);
  h.advance(11_000);
  h.fail = "health";
  assert.equal((await h.call("check")).status, 503);
  assert.equal(h.dispatches, 0);
});

test("status follows delayed GitHub visibility, completion and failure; reads are cached", async (t) => {
  const h = harness(t);
  await h.result("trigger");
  assert.equal((await h.result("status")).status, "running");
  h.runs = [
    {
      id: 42,
      status: "completed",
      conclusion: "success",
      created_at: iso(NOW + 1000),
    },
  ];
  h.advance(11_000);
  assert.equal((await h.result("status")).status, "ready");
  const count = h.queries;
  await h.result("status");
  assert.equal(h.queries, count);
  h.runs[0].conclusion = "failure";
  h.advance(11_000);
  assert.equal((await h.result("status")).status, "failed");
  h.runs = [];
  h.advance(120_000);
  assert.equal((await h.result("status")).status, "failed");
  assert.equal(h.dispatches, 1);
});

test("public API validates origin, route, header, body and IP limit", async (t) => {
  const h = harness(t);
  assert.equal((await h.public("/check")).status, 404);
  assert.equal((await h.public("/api/news-refresh?repo=other")).status, 404);
  assert.equal(
    (await h.public(undefined, { headers: { Origin: "https://evil.example" } }))
      .status,
    403,
  );
  assert.equal(
    (
      await h.public(undefined, {
        headers: { Origin: "https://news.example.com" },
      })
    ).status,
    403,
  );
  assert.equal(
    (await h.public(undefined, { body: '{"ref":"main"}' })).status,
    400,
  );
  assert.equal(
    (await h.public(undefined, { body: "a".repeat(129) })).status,
    413,
  );
  const preflight = await h.public(undefined, {
    method: "OPTIONS",
    body: undefined,
  });
  assert.equal(
    preflight.headers.get("Access-Control-Allow-Origin"),
    "https://news.example.com",
  );
  assert.equal(preflight.status, 200);
  h.env.REQUEST_LIMITER.limit = async () => ({ success: false });
  assert.equal((await h.public()).status, 429);
  assert.equal(h.dispatches, 0);
});

test("publication health follows the configured site origin", async (t) => {
  const h = harness(t);
  h.env.NEWS_SITE_URL = "https://reader.example.org";
  assert.equal((await h.result("trigger")).baselineAt, h.updatedAt);
});

test("staging flags prevent both manual and scheduled dispatch", async (t) => {
  const h = harness(t);
  h.env.MANUAL_ENABLED = "false";
  h.env.WATCHDOG_ENABLED = "false";
  assert.equal((await h.public()).status, 503);
  await worker.scheduled({}, h.env);
  assert.equal(h.dispatches, 0);
});

test("outing refresh bypasses a fresh publication and survives restart with its own cooldown", async t => {
  const h = harness(t, {request:{requestedAt:NOW, baselineAt:iso(NOW-HOUR),scope:"news"}});
  h.updatedAt = iso(NOW);
  h.runs = [{id:123,status:"completed",conclusion:"success",created_at:iso(NOW-60_000)}];
  h.expectedDispatch = {ref:"main",return_run_details:true,inputs:{news_mode:"skip",refresh_outings:"true"}};
  const call = async () => (await h.public(undefined,{body:JSON.stringify({scope:"outings"})})).json();
  assert.equal((await call()).status,"running");
  assert.equal(h.dispatches,1);
  h.restart();
  assert.equal((await call()).status,"cooldown");
  h.advance(15*60_000+1);
  assert.equal((await call()).status,"running");
  assert.equal(h.dispatches,2);
});

test("outing search does not claim an ordinary active run as its requested re-search", async t => {
  const h=harness(t);
  h.runs=[{id:123,status:"in_progress",created_at:iso(NOW-60_000)}];
  const result=await (await h.public(undefined,{body:'{"scope":"outings"}'})).json();
  assert.equal(result.status,"busy");
  assert.equal(h.dispatches,0);
});

test("parallel outing searches dispatch once and reject unsupported scopes", async t => {
  const h=harness(t);
  for(const body of ['null','[]','{"scope":"other"}','{"scope":"outings","ref":"other"}','{"scope":"outings","requestId":"oops"}'])
    assert.equal((await h.public(undefined,{body})).status,400);
  h.expectedDispatch={ref:"main",return_run_details:true,inputs:{news_mode:"skip",refresh_outings:"true"}};
  const requests=await Promise.all([h.public(undefined,{body:'{"scope":"outings"}'}),h.public(undefined,{body:'{"scope":"outings"}'})]);
  assert.deepEqual(await Promise.all(requests.map(r=>r.json().then(r=>r.status))),["running","cooldown"]);
  assert.equal(h.dispatches,1);
});

test("weekend progress is pinned to its dispatch across restarts, newer publications and repeated submissions",async t=>{
  const h=harness(t), requestId="ab".repeat(16);
  const status=async()=> (await h.public("/api/news-refresh/status?scope=outings",{method:"GET",body:undefined})).json();
  const submit=async()=> (await h.public(undefined,{body:JSON.stringify({scope:"outings",requestId})})).json();
  h.expectedDispatch={ref:"main",return_run_details:true,inputs:{news_mode:"skip",refresh_outings:"true"}};
  assert.equal((await status()).status,"idle");
  assert.equal((await submit()).runId,456);
  h.restart();
  h.runs=[{id:999,status:"completed",conclusion:"success",created_at:iso(NOW+1000)}];
  assert.deepEqual(await status(),{runId:456,requestId,requestedAt:NOW,baselineAt:h.updatedAt,status:"running",queued:true});
  h.outingRun={id:456,status:"completed",conclusion:"failure"};
  assert.equal((await status()).status,"failed");
  assert.equal((await submit()).status,"failed");
  assert.equal(h.dispatches,1);
});

test("an uncertain weekend dispatch does not claim another run or dispatch twice",async t=>{
  const h=harness(t), requestId="cd".repeat(16);
  h.expectedDispatch={ref:"main",return_run_details:true,inputs:{news_mode:"skip",refresh_outings:"true"}};
  h.fail="dispatch";
  assert.equal((await h.public(undefined,{body:JSON.stringify({scope:"outings",requestId})})).status,503);
  h.restart();h.fail=null;
  h.runs=[{id:777,status:"in_progress",created_at:iso(NOW+1000)}];
  assert.equal((await h.result("outing-status")).status,"unconfirmed");
  assert.equal((await (await h.public(undefined,{body:JSON.stringify({scope:"outings",requestId})})).json()).status,"unconfirmed");
  assert.equal(h.dispatches,1);
});
