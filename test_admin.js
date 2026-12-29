// 1.11.0: Verwaltungs-Passwort vergessen → Code an die hinterlegte E-Mail → neues Passwort. Gegen nachgebautes Brevo.
const http = require("http");
const assert = require("assert");
const mails = [];
const fake = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c));
  req.on("end", () => {
    const json = (code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/v3/smtp/email") { mails.push(JSON.parse(b)); return json(201, { messageId: "m" }); }
    if (req.url.startsWith("/or/")) return json(200, { data: [] });
    json(404, {});
  });
}).listen(0, "127.0.0.1", () => {
  const p = fake.address().port;
  Object.assign(process.env, {
    OPENROUTER_API_KEY: "o", APP_TOKEN: "geheim-token-123", OPENROUTER_BASE: `http://127.0.0.1:${p}/or`, PORT: "0", KEEP_AWAKE: "0",
    PREMIUM_SECRET: "ein-langes-geheimnis-fuer-die-codes", ADMIN_TOKEN: "verwaltung-geheim-1234",
    BREVO_API_KEY: "brevo", BREVO_BASE: `http://127.0.0.1:${p}`, MAIL_FROM: "jarvis@example.de",
  });
  delete process.env.ADMIN_EMAIL;
  delete process.env.UPSTASH_REDIS_REST_URL;
  const { server } = require("./server.js");
  const admin = require("./admin.js");
  server.listen(0, "127.0.0.1", async () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    const ok = (m) => console.log("  ok   " + m);
    const post = async (path, body, tok) => {
      const h = { "content-type": "application/json", "x-forwarded-for": "10.0.0." + Math.floor(Math.random() * 200) };
      if (tok !== undefined) h["x-admin-token"] = tok;
      const r = await fetch(base + path, { method: "POST", headers: h, body: JSON.stringify(body || {}) });
      return { status: r.status, j: await r.json() };
    };
    try {
      const page = await (await fetch(base + "/admin")).text();
      assert.ok(page.includes("Passwort vergessen?") && page.includes("E-Mail fürs Zurücksetzen") && !page.includes("@example"));
      ok("Seite /admin: „Passwort vergessen?“ und „E-Mail fürs Zurücksetzen“");

      let r = await post("/v1/premium/admin/code", { plan: "test", days: 30, budget: 1 }, "verwaltung-geheim-1234");
      assert.strictEqual(r.status, 200, JSON.stringify(r.j)); assert.ok(/^JV-/.test(r.j.code));
      assert.strictEqual((await post("/v1/premium/admin/code", { plan: "test", days: 30, budget: 1 }, "falsch-falsch-falsch")).status, 401);
      ok("ADMIN_TOKEN aus Render erstellt Codes wie bisher, falsches Passwort nicht");

      r = await post("/v1/premium/admin/forgot", { email: "sebastian@example.de" });
      assert.strictEqual(r.status, 409); assert.ok(/noch keine E-Mail hinterlegt/.test(r.j.error) && /ADMIN_TOKEN/.test(r.j.error));
      ok("ohne hinterlegte E-Mail: klarer Hinweis, wo das Passwort steht");

      assert.strictEqual((await post("/v1/premium/admin/recovery", { email: "sebastian@example.de" }, "falsch-falsch-falsch")).status, 401);
      assert.strictEqual((await post("/v1/premium/admin/recovery", { email: "keine-adresse" }, "verwaltung-geheim-1234")).status, 400);
      r = await post("/v1/premium/admin/recovery", { email: " Sebastian@Example.de " }, "verwaltung-geheim-1234");
      assert.strictEqual(r.status, 200, JSON.stringify(r.j)); assert.strictEqual(r.j.email, "se…@example.de");
      await new Promise((ok2) => setTimeout(ok2, 300));
      assert.strictEqual(mails.length, 1); assert.ok(/jetzt für deine Jarvis-Verwaltung hinterlegt/.test(mails[0].subject));
      assert.strictEqual(mails[0].to[0].email, "sebastian@example.de"); mails.length = 0;
      r = await post("/v1/premium/admin/info", {}, "verwaltung-geheim-1234");
      assert.strictEqual(r.j.email, "se…@example.de"); assert.ok(!JSON.stringify(r.j).includes("sebastian@"));
      ok("E-Mail hinterlegen nur mit Passwort; angezeigt wird sie nur gekürzt");

      r = await post("/v1/premium/admin/forgot", { email: "fremd@example.de" });
      assert.strictEqual(r.status, 200); assert.strictEqual(mails.length, 0);
      const same = r.j.text;
      ok("fremde Adresse: dieselbe Antwort, aber keine Mail");

      r = await post("/v1/premium/admin/forgot", { email: "SEBASTIAN@example.de" });
      assert.strictEqual(r.status, 200); assert.strictEqual(r.j.text, same); assert.strictEqual(mails.length, 1);
      assert.strictEqual(mails[0].to[0].email, "sebastian@example.de");
      const code = mails[0].textContent.match(/(\d{6})/)[1];
      ok("richtige Adresse: 6-stelliger Code per Mail");

      r = await post("/v1/premium/admin/reset", { code: code === "000000" ? "111111" : "000000", password: "ganz-neues-passwort-1" });
      assert.strictEqual(r.status, 403); assert.ok(/noch 4 Versuche/.test(r.j.error));
      r = await post("/v1/premium/admin/reset", { code, password: "kurz" });
      assert.strictEqual(r.status, 400); assert.ok(/mindestens 12/.test(r.j.error));
      r = await post("/v1/premium/admin/reset", { code, password: "ganz-neues-passwort-1" });
      assert.strictEqual(r.status, 200, JSON.stringify(r.j));
      await new Promise((ok2) => setTimeout(ok2, 300));
      const conf = mails.at(-1);
      assert.ok(/Passwort wurde geändert/.test(conf.subject) && conf.to[0].email === "sebastian@example.de" && /Uhr/.test(conf.textContent)
        && /Passwort vergessen/.test(conf.textContent) && !/ganz-neues-passwort/.test(conf.textContent));
      ok("nach dem Ändern: Bestätigungs-Mail „Passwort wurde geändert“ (ohne das Passwort)");
      assert.strictEqual((await post("/v1/premium/admin/reset", { code, password: "noch-ein-passwort-22" })).status, 400, "ein Code nur einmal");
      ok("falscher Code zählt runter, zu kurzes Passwort wird abgelehnt, richtiger Code setzt das neue Passwort – nur einmal");

      r = await post("/v1/premium/admin/code", { plan: "test", days: 30, budget: 1 }, "ganz-neues-passwort-1");
      assert.strictEqual(r.status, 200, JSON.stringify(r.j));
      assert.strictEqual((await post("/v1/premium/admin/code", { plan: "test", days: 30, budget: 1 }, "verwaltung-geheim-1234")).status, 200);
      ok("das neue Passwort erstellt Codes – und das ADMIN_TOKEN aus Render gilt weiter (nie ausgesperrt)");

      await post("/v1/premium/admin/forgot", { email: "sebastian@example.de" });
      const c2 = mails.at(-1).textContent.match(/(\d{6})/)[1];
      for (let i = 0; i < 5; i++) await post("/v1/premium/admin/reset", { code: c2 === "000000" ? "111111" : "000000", password: "x-x-x-x-x-x-x-x" });
      assert.notStrictEqual((await post("/v1/premium/admin/reset", { code: c2, password: "ein-anderes-passwort" })).status, 200);
      ok("nach 5 falschen Versuchen ist der Code verbraucht");

      await post("/v1/premium/admin/forgot", { email: "sebastian@example.de" });
      r = await post("/v1/premium/admin/forgot", { email: "sebastian@example.de" });
      assert.strictEqual(r.status, 429);
      ok("höchstens 3 Mails pro Stunde");

      mails.length = 0;
      r = await post("/v1/premium/admin/recovery", { email: "neu@example.org" }, "ganz-neues-passwort-1");
      assert.strictEqual(r.status, 200);
      await new Promise((ok2) => setTimeout(ok2, 300));
      assert.ok(mails.some((m) => m.to[0].email === "sebastian@example.de" && /wurde geändert/.test(m.subject) && /ne…@example\.org/.test(m.textContent)));
      assert.ok(mails.some((m) => m.to[0].email === "neu@example.org" && /hinterlegt/.test(m.subject)));
      ok("Adresse geändert: die alte erfährt es, die neue bekommt eine Bestätigung");
      assert.strictEqual(admin.masked("ab@x.de"), "a…@x.de");
      assert.ok(/^\d\d\.\d\d\.\d{4} um \d\d:\d\d Uhr$/.test(admin.when(new Date("2026-12-29T01:54:00Z"))), admin.when(new Date("2026-12-29T01:54:00Z")));
      console.log("test_admin: alles ok");
      process.exit(0);
    } catch (e) {
      console.error(e);
      process.exit(1);
    }
  });
});
