// 1.12.0: GLM 5.3 (gratis bei OpenRouter) – für schwere Fragen und zum Programmieren zuerst, zum Reden bleibt Gemma vorn;
// es denkt nach (mehr Zeit und Platz) und wird ersetzt, wenn es überlastet ist oder zu lange braucht.
const http = require("http");
const assert = require("assert");
let calls = [], bodies = [];
const mode = { busy: "", slow: "", gone: false };
const FREE = [["google/gemma-4-31b-it:free", ["text", "image"]], ["~z-ai/glm-latest:free", ["text"]], ["z-ai/glm-5.3:free", ["text"]], ["nvidia/nemotron-3-ultra-550b-a55b:free", ["text"]],
  ["nvidia/nemotron-3.5-super-vl:free", ["text", "image"]], ["recursive/flint-v1.1:free", ["text"]], ["liquid/lfm-3-1.7b:free", ["text"]]];
const up = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", async () => {
    if (req.url.startsWith("/or/credits")) { res.writeHead(200, { "content-type": "application/json" }); return res.end('{"data":{"total_credits":0,"total_usage":0}}'); }
    if (req.url.startsWith("/or/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ data: FREE.filter(([id]) => !(mode.gone && id.includes("glm"))).map(([id, inp]) => ({ id, pricing: { prompt: "0", completion: "0" }, architecture: { input_modalities: inp, output_modalities: ["text"] }, top_provider: { max_completion_tokens: id.includes("glm") ? 6000 : null } })) }));
    }
    const j = JSON.parse(b || "{}"); calls.push(j.model); bodies.push(j);
    if (mode.busy && j.model.includes(mode.busy)) { res.writeHead(429, { "content-type": "application/json" }); return res.end('{"error":{"message":"Provider returned error","metadata":{"provider_name":"x"}}}'); }
    res.writeHead(200, { "content-type": "text/event-stream" });
    // (ein Denk-Modell schickt erst sein Nachdenken – das darf nie beim Nutzer landen)
    if (j.model.includes("glm")) res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning: "Ich überlege …", content: "" } }] })}\n\n`);
    if (mode.slow && j.model.includes(mode.slow)) await new Promise((r) => setTimeout(r, 900));
    if (res.destroyed) return;
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "von " + j.model.split("/")[1] } }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
}).listen(0, "127.0.0.1", () => {
  const p = up.address().port;
  Object.assign(process.env, { OPENROUTER_API_KEY: "o-geheim", APP_TOKEN: "geheim-token-123", OPENROUTER_BASE: `http://127.0.0.1:${p}/or`, PORT: "0", KEEP_AWAKE: "0",
    LIMIT_PER_MINUTE: "100", LIMIT_IP_PER_MINUTE: "100", LIMIT_PER_DAY: "500", LIMIT_IP_PER_DAY: "500", LIMIT_ALL_PER_DAY: "500", HEDGE_CHAT_MS: "150", HEDGE_STRONG_MS: "400", HEDGE_STRONG_CODE_MS: "400" });
  const { server, busy } = require("./server.js");
  server.listen(0, "127.0.0.1", async () => {
    const base = `http://127.0.0.1:${server.address().port}`, ok = (m) => console.log("  ok   " + m);
    const ask = async (body, dev = "geraet-glm-0001") => { calls = []; bodies = []; const r = await fetch(base + "/v1/chat", { method: "POST", headers: { "content-type": "application/json", "x-jarvis-token": "geheim-token-123", "x-device": dev, "x-jarvis-version": "android/1.0.79" },
      body: JSON.stringify({ messages: [{ role: "user", content: "Hallo" }], stream: false, ...body }) }); return r.json(); };
    try {
      let a = await ask({});
      assert.ok(calls[0].includes("gemma-4-31b"), calls.join()); assert.ok(!bodies[0].reasoning); ok("normales Reden: Gemma bleibt zuerst (schnell), ohne Denk-Vorgabe");
      a = await ask({ prefer: ["glm-5", "nemotron-3.5-super", "nemotron"] });
      assert.strictEqual(calls[0], "z-ai/glm-5.3:free"); assert.strictEqual(a.text, "von glm-5.3:free"); assert.strictEqual(calls.length, 1);
      assert.deepStrictEqual(bodies[0].reasoning, { effort: "low" }); assert.strictEqual(bodies[0].max_tokens, 4000); ok("schwere Frage: GLM 5.3 zuerst, denkt kurz nach, das Nachdenken landet nie in der Antwort");
      a = await ask({ task: "code" });
      assert.strictEqual(calls[0], "z-ai/glm-5.3:free"); assert.deepStrictEqual(bodies[0].reasoning, { effort: "low" }); ok("Programmieren: GLM 5.3 zuerst");
      a = await ask({ task: "code", max_tokens: 4000 }); assert.strictEqual(bodies[0].max_tokens, 6000); ok("nie mehr Platz verlangt, als das Modell hat (sonst fände OpenRouter keinen Anbieter)");
      mode.slow = "glm"; a = await ask({ prefer: ["glm-5"] });
      assert.ok(calls.length >= 2 && calls[1].includes("gemma"), calls.join()); assert.ok(!a.text.includes("glm"), a.text); ok("braucht GLM zu lange, antwortet das nächste Modell"); mode.slow = "";
      a = await ask({ prefer: ["glm-5", "nemotron-3.5-super", "nemotron"] }); assert.ok(calls[0].includes("nemotron-3.5-super") && calls.length === 1, calls.join()); ok("… und die nächste schwere Frage geht gleich an Nemotron (kein zweites Mal warten)");
      a = await ask({ prefer: ["glm-5"] }); assert.ok(calls[0].includes("glm-5.3")); ok("wer GLM selbst auswählt, bekommt es trotzdem versucht");
      mode.busy = "glm-5"; busy.clear(); a = await ask({ prefer: ["glm-5", "nemotron"] });
      assert.ok(a.text && !a.text.includes("glm"), JSON.stringify(a)); a = await ask({ task: "code" }); assert.ok(a.text && !a.text.includes("glm")); ok("ist GLM überlastet, springt ein anderes ein"); mode.busy = "";
      busy.clear(); a = await ask({ prefer: ["nemotron-3.5-super", "nemotron"] }); assert.ok(calls[0].includes("nemotron-3.5-super")); ok("wer Nemotron auswählt (oder eine ältere App hat), bekommt weiter Nemotron");
      const m = await (await fetch(base + "/v1/models", { headers: { "x-jarvis-token": "geheim-token-123" } })).json();
      assert.deepStrictEqual(m.free.chat, ["Gemma 4 31B", "Nemotron 3.5 Super VL", "GLM 5.3"]); ok("die Übersicht nennt GLM 5.3 (richtig geschrieben)");
      console.log("ALL OK"); process.exit(0);
    } catch (e) { console.error("FEHLER", e); process.exit(1); }
  });
});
