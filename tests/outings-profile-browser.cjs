const { chromium, devices } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const base = process.env.NEWS_BASE_URL || "http://127.0.0.1:8765";
(async () => {
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    const retiredToken = "test-private-connection-" + "a".repeat(24);
    const verifiedToken = "test-verified-outing-device-" + "b".repeat(20);
    let journalVersion=0;
    const journalRows=new Map(), receipts=new Set();
    const journalRoute=async route=>{
      const req=route.request();
      assert.equal(req.headers().authorization,"Bearer " + verifiedToken);
      if(req.method()==="POST") {
        const {operations}=req.postDataJSON();
        for(const op of operations) {
          if(receipts.has(op.id)) continue;
          receipts.add(op.id);
          if(op.action==="remove") journalRows.delete(op.recordId);
          else if(!journalRows.has(op.record.id)) journalRows.set(op.record.id,op.record);
          journalVersion++;
        }
        return route.fulfill({json:{schema:1,version:journalVersion,acknowledged:operations.map(op=>op.id)}});
      }
      const known=new URL(req.url()).searchParams.get("version");
      return route.fulfill({json:known!==null && Number(known)===journalVersion ? {schema:1,version:journalVersion,unchanged:true} :
        {schema:1,version:journalVersion,records:[...journalRows.values()]}});
    };
    const context = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers:"block" });
    await context.addInitScript(require("./legacy-safari.cjs"));
    await context.addInitScript(require("./verified-outing-device.cjs"), verifiedToken);
    const page = await context.newPage(), errors = [], requests = [];
    page.on("pageerror", e => errors.push(e.message));
    let remote = {schema:1, settings:{startArea:"测试出发地",people:2,transport:"car"},records:[]};
    let holdFirstPost = false, release, failuresLeft = 0, failuresSeen = 0;
    await context.route("**/api/outings/profile", async route => {
      const request = route.request();
      requests.push({ method:request.method(), authorization:request.headers().authorization });
      if (request.method() === "POST") {
        const op = request.postDataJSON();
        if (failuresLeft) { failuresLeft--; failuresSeen++; return route.fulfill({status:503,json:{status:"unavailable"}}); }
        if (op.action === "settings" && !op.people) return route.fulfill({status:400,json:{status:"invalid_request"}});
        if (op.action === "record" && (!/^(place|event):[a-z0-9-]{1,100}$/.test(op.id) || op.title.length > 150 ||
          op.url?.length > 1500 || op.area?.length > 120 || op.day?.length > 120))
          return route.fulfill({status:400,json:{status:"invalid_request"}});
        if (op.action === "suggestion") remote.settings = {...remote.settings,weekendNote:op.text};
        if (op.action === "settings") remote.settings = {...remote.settings,startArea:op.startArea,people:op.people,transport:op.transport};
        if (holdFirstPost) { holdFirstPost=false; await new Promise(resolve => { release=resolve; }); }
        remote.records = remote.records.filter(r => r.id !== op.id);
        if (op.action === "record") remote.records.push({id:op.id,title:op.title,status:op.status});
      }
      await route.fulfill({json:remote});
    });
    await context.route("**/api/outings/journal*",journalRoute);
    await context.route("**/profile-fixture", route => route.fulfill({contentType:"text/html",body:
      '<meta name="news-refresh-endpoint" content="https://worker.example/api/news-refresh"><p>Feedback test</p>'}));
    const script = path.resolve(__dirname,"../news/assets/outings-profile.js");
    await page.goto(base + "/profile-fixture#tonight&outing-key=" + retiredToken);
    await page.evaluate(value=>localStorage.setItem("news-outing-connection-v1",value),retiredToken);
    await page.addScriptTag({path:script});
    await page.evaluate(() => { window.initOutingProfile(); });
    const journalScript=path.resolve(__dirname,"../news/assets/tonight-journal.js");
    await page.addScriptTag({path:journalScript});
    assert.equal(new URL(page.url()).hash, "#tonight", "retired entrance is cleaned without changing the selected page");
    await page.evaluate(() => OutingProfile.sync(true));
    assert.equal(await page.evaluate(() => OutingProfile.snapshot().settings.startArea), "测试出发地");
    assert(requests.length > 0 && requests.every(r => r.authorization === "Bearer " + verifiedToken));
    assert.equal(await page.evaluate(() => localStorage.getItem("news-outing-connection-v1")),null);
    holdFirstPost = true;
    await page.evaluate(() => OutingProfile.mark({id:"event:one",name:"周末体验"}, "want"));
    await page.waitForFunction(() => OutingProfile.snapshot().pending.length === 1);
    for (let attempts=0; !release && attempts<100; attempts++) await page.waitForTimeout(20);
    assert(release, "first request reached the remote store");
    await page.evaluate(() => OutingProfile.mark({id:"event:one",name:"周末体验"}, "dismiss"));
    release();
    await page.waitForFunction(() => !OutingProfile.snapshot().pending.length);
    assert.equal(remote.records[0].status,"dismiss", "a newer tap while saving is not lost");
    await context.setOffline(true);
    await page.evaluate(() => OutingProfile.mark({id:"event:two",name:"另一个体验"}, "visited"));
    assert.equal(await page.evaluate(() => OutingProfile.snapshot().pending.length),1);
    assert.equal(await page.evaluate(() => OutingProfile.excludes({id:"event:two"})),true);
    await context.setOffline(false);
    await page.evaluate(() => OutingProfile.sync(true));
    await page.waitForFunction(() => !OutingProfile.snapshot().pending.length);
    assert.equal(remote.records.find(r => r.id === "event:two").status,"visited");
    await page.evaluate(() => OutingProfile.update({action:"remove",id:"event:two"}));
    await page.waitForFunction(() => !OutingProfile.snapshot().pending.length);
    assert.equal(remote.records.some(r=>r.id==="event:two"), false);
    // A transient write failure is retried within the sync awaited by Refresh.
    failuresLeft = 1;
    await page.evaluate(async () => {
      OutingProfile.update({action:"suggestion",text:"本周想做木工"});
      await OutingProfile.sync(true);
    });
    assert.equal(failuresSeen,1);
    assert.equal(remote.settings.weekendNote,"本周想做木工");
    assert.equal(await page.evaluate(() => OutingProfile.snapshot().pending.length),0);
    await page.evaluate(async () => {
      OutingProfile.update({action:"record",id:"event:Legacy-Story",title:"旧活动标题".repeat(40),status:"visited",
        url:"https://example.com/"+"a".repeat(1500),area:"地点".repeat(100),day:"日期".repeat(100)});
      await OutingProfile.sync(true);
    });
    assert.equal(await page.evaluate(() => OutingProfile.snapshot().pending.length),0,"old display metadata no longer permanently blocks upload");
    assert.equal(remote.records.find(r=>r.id==="event:legacy-story").status,"visited");
    await page.evaluate(async () => {OutingProfile.update({action:"remove",id:"event:legacy-story"});await OutingProfile.sync(true);});
    // Reproduce an old invalid setting ahead of a new suggestion. Save the
    // valid operation and retain the rejected one instead of stopping the queue.
    await context.setOffline(true);
    await page.evaluate(() => {
      OutingProfile.update({action:"settings",startArea:"五常",people:0,transport:"car"});
      OutingProfile.update({action:"suggestion",text:"新建议不能被旧偏好挡住"});
    });
    await context.setOffline(false);
    await page.evaluate(() => OutingProfile.sync(true));
    assert.equal(remote.settings.weekendNote,"新建议不能被旧偏好挡住");
    assert.deepEqual(await page.evaluate(() => OutingProfile.snapshot().pending.map(op=>op.action)),["settings"]);
    assert.match(await page.evaluate(() => OutingProfile.status()),/格式不兼容/);
    assert.equal(await page.evaluate(() => OutingProfile.snapshot().settings.people),0,"rejected local edit is preserved");
    await page.evaluate(async () => {
      OutingProfile.update({action:"settings",startArea:"五常",people:2,transport:"car"});
      await OutingProfile.sync(true);
    });
    assert.equal(await page.evaluate(() => OutingProfile.snapshot().pending.length),0);
    // A connected device retries without needing an offline/online transition,
    // even when Save leaves focus inside the suggestion form.
    await page.evaluate(() => {
      const form=document.createElement("form");form.innerHTML='<input name="draft" value="还没保存的文字">';
      document.body.append(form);form.firstElementChild.focus();
    });
    failuresLeft = 2;
    await page.evaluate(async () => {
      OutingProfile.update({action:"suggestion",text:"网络恢复后自动补传"});
      await OutingProfile.sync(true);
    });
    assert.equal(await page.evaluate(() => OutingProfile.snapshot().pending.length),1);
    assert.match(await page.evaluate(() => OutingProfile.status()),/同步服务暂时不可用/);
    await page.waitForFunction(() => !OutingProfile.snapshot().pending.length,{},{timeout:15000});
    assert.equal(remote.settings.weekendNote,"网络恢复后自动补传");
    assert.equal(await page.locator('input[name="draft"]').inputValue(),"还没保存的文字");
    assert.equal(remote.records[0].status,"dismiss");
    // A previously verified browser reopens the ordinary website.
    const secondContext = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers:"block" });
    await secondContext.addInitScript(require("./verified-outing-device.cjs"), verifiedToken);
    await secondContext.route("**/api/outings/profile", route => {
      assert.equal(route.request().headers().authorization,"Bearer " + verifiedToken);
      return route.fulfill({json:remote});
    });
    const second = await secondContext.newPage();
    await secondContext.route("**/api/outings/journal*",journalRoute);
    await second.goto(base + "/#tonight");
    await second.locator('#outing-records').waitFor();
    assert.equal(await second.locator('#outing-device-trigger').textContent(),"设备已验证");
    await second.waitForFunction(()=>OutingProfile.status().includes('已自动同步'));
    assert.equal(new URL(second.url()).hash,'#tonight');
    assert.equal(await second.evaluate(()=>localStorage.getItem("news-outing-connection-v1")),null);
    assert.equal(await second.locator('body').innerText().then(text=>/专属入口|连接码|开启自动同步/.test(text)),false);
    assert.equal(await second.evaluate(() => OutingProfile.snapshot().records[0].status),"dismiss");
    await second.reload({waitUntil:'domcontentloaded'});
    await second.waitForFunction(()=>window.OutingProfile?.status().includes('已自动同步'));
    assert.equal(await second.evaluate(()=>OutingProfile.connected()),true,'ordinary reopening automatically resumes shared sync');
    const pick={id:"event:tonight-reading",name:"慢慢读完一本书"};
    await page.evaluate(pick=>TonightJournal.add(pick,"第一台手机的进展","第37页继续"),pick);
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem(TonightJournal.key)).pending.length===0);
    await second.bringToFront();
    await second.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await second.waitForFunction(()=>TonightJournal.snapshot().length===1);
    await context.setOffline(true);
    await secondContext.setOffline(true);
    await page.evaluate(pick=>TonightJournal.add(pick,"离线时第一台新增",""),pick);
    await second.evaluate(pick=>TonightJournal.add(pick,"离线时第二台新增",""),pick);
    await context.setOffline(false);
    await secondContext.setOffline(false);
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem(TonightJournal.key)).pending.length===0);
    await second.waitForFunction(()=>JSON.parse(localStorage.getItem(TonightJournal.key)).pending.length===0);
    await page.bringToFront();
    await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForFunction(()=>TonightJournal.snapshot().length===3);
    const removed=await page.evaluate(()=>{const note=TonightJournal.snapshot().find(r=>r.note==="第一台手机的进展");TonightJournal.remove(note.id);return note.id;});
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem(TonightJournal.key)).pending.length===0);
    await second.bringToFront();
    await second.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await second.waitForFunction(id=>!TonightJournal.snapshot().some(r=>r.id===id),removed);
    assert.equal(journalRows.size,2);
    assert.equal(JSON.stringify(remote).includes("进展"),false,"notes never enter the AI profile endpoint");
    assert.deepEqual(errors,[]);
    await secondContext.close();
    await context.close();
    const locked = await browser.newContext({...devices["iPhone 13"], serviceWorkers:"block"});
    const direct = "https://direct.example.test", relay = "https://relay.example.test";
    await locked.addInitScript(({direct,relay}) => document.addEventListener("readystatechange", () => {
      document.querySelector('meta[name="news-refresh-endpoint"]').content = direct + "/api/news-refresh";
      document.querySelector('meta[name="news-outing-relay"]').content = relay;
    }, {once:true}),{direct,relay});
    const exampleCode = "012345", deviceToken = "x".repeat(44);
    let directReady = false, relayReady = false, stallDirect = false, revoked = false, reply = "lost";
    const pairings = [], reads = [];
    await locked.route("**/api/outings/**", route => {
      const req = route.request(), url = new URL(req.url());
      if (url.pathname === "/api/outings/device") {
        assert.equal(req.headers().authorization,undefined);
        if (req.method() === "GET") {
          assert.equal(req.postData(),null);
          if (url.origin === direct && stallDirect) return;
          if (url.origin === direct ? !directReady : !relayReady) return route.abort();
          return route.fulfill({json:{status:"ready"}});
        }
        assert.equal(req.method(),"POST");
        assert(req.headers()["content-type"].startsWith("text/plain"));
        assert.deepEqual(req.postDataJSON(), {code:exampleCode});
        pairings.push(url.origin);
        if (reply === "hang") return;
        if (reply === "lost") return route.abort();
        if (reply === "denied") return route.fulfill({status:401,json:{status:"device_required"}});
        if (reply === "busy") return route.fulfill({status:429,json:{status:"busy"}});
        return route.fulfill({json:{token:deviceToken}});
      }
      assert.equal(req.headers().authorization,"Bearer "+deviceToken);
      if (revoked)
        return route.fulfill({status:401,json:{status:"device_required"}});
      reads.push(url.origin);
      return route.fulfill({json:{schema:1,records:[],settings:{},version:0}});
    });
    // Even the first visit may have neither recommendation data nor cached
    // section scripts. The entry and the form belong to the page shell.
    await locked.route("**/data/status.json*", route => route.abort());
    let sectionRequests = 0;
    await locked.route("**/assets/news/outings-profile*.js", route => { sectionRequests++; return route.abort(); });
    const devicePage = await locked.newPage();
    const trigger = devicePage.locator("#outing-device-trigger"), input = devicePage.locator("[name=deviceCode]");
    const submit = devicePage.locator("#outing-device-form button");
    const statusWith = text => devicePage.locator("#outing-device-status").filter({hasText:text}).waitFor();
    await devicePage.goto(base+"/#tonight",{waitUntil:"domcontentloaded"});
    await trigger.click();
    await input.fill(exampleCode);
    await submit.click();
    await statusWith("重试");
    assert.deepEqual(pairings,[]);
    await locked.setOffline(true);
    await submit.click();
    await statusWith("当前离线");
    await locked.setOffline(false);
    stallDirect = true; relayReady = true;
    await submit.click();
    await statusWith("未收到验证结果");
    assert.equal(await input.inputValue(),exampleCode);
    assert.deepEqual(pairings,[relay],"a lost response does not cause a second submission");
    await devicePage.evaluate(() => OutingProfile.mark({id:"place:unpaired",name:"验证前想去的地点"}, "want"));
    assert.equal(await devicePage.evaluate(() => OutingProfile.snapshot().pending.length),1);
    reply = "denied";
    await submit.click();
    await statusWith("设备码未通过");
    reply = "busy";
    await submit.click();
    await statusWith("验证次数较多");
    reply = "ok";
    await submit.click();
    await trigger.filter({hasText:"设备已验证"}).waitFor();
    await input.waitFor({state:"hidden"});
    await devicePage.waitForFunction(() => !OutingProfile.snapshot().pending.length);
    assert(reads.length > 0 && reads.every(origin => origin === relay),"pending feedback follows verification over the working route");
    stallDirect = false; directReady = true; relayReady = false;
    assert.equal(await devicePage.evaluate(code => Object.keys(localStorage).some(k=>localStorage.getItem(k)===code),exampleCode),false);
    await Promise.all([
      devicePage.waitForResponse(r => new URL(r.url()).origin === direct && r.status() === 200 &&
        r.request().headers().authorization === "Bearer "+deviceToken),
      devicePage.reload(),
    ]);
    assert(reads.includes(direct),"the verified device can reopen when the relay is down");
    assert.deepEqual(pairings,[relay,relay,relay,relay],"one submission per click and none on reopening");
    revoked = true;
    await devicePage.evaluate(() => OutingProfile.sync(true));
    await trigger.filter({hasText:"验证设备以同步记录"}).click();
    assert(await input.isVisible(),"a rejected saved credential allows re-verification");
    // A successful reachability check cannot guarantee that the POST reply arrives.
    // A reload after that timeout should still favor the other route, with no replay.
    revoked = false; relayReady = true; reply = "hang";
    await devicePage.evaluate(() => {
      const timer = window.setTimeout;
      window.setTimeout = (fn,ms,...args) => timer(fn,ms > 8000 && ms <= 15000 ? 100 : ms,...args);
    });
    await input.fill(exampleCode);
    await submit.click();
    await statusWith("等待验证结果超时");
    assert.equal(await input.inputValue(),exampleCode);
    assert.deepEqual(pairings,[relay,relay,relay,relay,direct]);
    reply = "ok";
    await devicePage.reload({waitUntil:"domcontentloaded"});
    await trigger.click();
    await input.fill(exampleCode);
    await submit.click();
    await trigger.filter({hasText:"设备已验证"}).waitFor();
    assert.deepEqual(pairings,[relay,relay,relay,relay,direct,relay]);
    assert.equal(sectionRequests,0,"opening or submitting the form never downloads a separate section script");
    await locked.close();
    const home = await browser.newContext({...devices["iPhone 13"], serviceWorkers:"block"});
    await home.addInitScript(() => Object.defineProperty(navigator,"standalone",{value:true}));
    await home.route("**/api/outings/**", route => route.abort());
    await home.route("**/data/status.json*", route => route.abort());
    const homePage = await home.newPage(), homeTrigger = homePage.locator("#outing-device-trigger");
    await homePage.goto(base + "/",{waitUntil:"domcontentloaded"});
    assert(await homeTrigger.isHidden());
    await homePage.locator('header a[data-view="local"]').click();
    for (const view of ["tonight","weekend"]) {
      await homePage.locator('[data-outing-mode="'+view+'"]').click();
      // Fragment navigation scrolls smoothly. Measure both controls in the same frame.
      await homePage.waitForFunction(mode => {
        const nav = document.querySelector("#outing-nav").getBoundingClientRect();
        const entry = document.querySelector("#outing-device-trigger").getBoundingClientRect();
        return document.querySelector('[data-outing-mode="'+mode+'"]').hasAttribute("aria-current") &&
          entry.height > 0 && Math.abs(entry.y-nav.y)<5 && entry.y>=0 && entry.bottom<400;
      },view);
      await homeTrigger.click();
      assert(await homePage.locator("[name=deviceCode]").isVisible());
      await homeTrigger.click();
    }
    await home.close();
    console.log("Outing sync passed: verified devices and local reading, legacy cleanup, offline merge, deletes and AI input separation");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
