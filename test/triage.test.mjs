import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp, parseModelOutput } from "../server.mjs";

let server;
let baseUrl;

async function start(options) {
  const app = createApp(options);
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  return { app, url: `http://127.0.0.1:${app.address().port}` };
}

function post(url, body, raw = false) {
  return fetch(`${url}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ? body : JSON.stringify(body),
  });
}

before(async () => {
  ({ app: server, url: baseUrl } = await start());
});
after(() => server.close());

const MANUAL = { status: "manual_review", topic: null, draft: null };

test("корректная заявка: ready с темой и черновиком", async () => {
  const reply = await post(baseUrl, { text: "Какая цена доставки в Казань?" });
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), {
    status: "ready",
    topic: "pricing",
    draft: "Спасибо за обращение. Уточним детали заявки.",
  });
});

for (const label of ["[timeout]", "[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`сбой модели ${label}: 200 и manual_review`, async () => {
    const started = Date.now();
    const reply = await post(baseUrl, { text: `Где мой заказ? ${label}` });
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), MANUAL);
    assert.ok(Date.now() - started < 1000, "ответ не ждёт модель дольше лимита");
  });
}

test("модель, которая игнорирует signal и не отвечает, тоже обрезается по таймауту", async () => {
  const { app, url } = await start({ classify: () => new Promise(() => {}), timeoutMs: 50 });
  try {
    const reply = await post(url, { text: "Привет" });
    assert.deepEqual(await reply.json(), MANUAL);
  } finally {
    app.close();
  }
});

const invalidBodies = [
  ["пустая строка", { text: "" }],
  ["только пробелы", { text: "   \n" }],
  ["нет поля text", {}],
  ["text не строка", { text: 42 }],
  ["null вместо объекта", null],
  ["массив", [{ text: "a" }]],
];
for (const [name, body] of invalidBodies) {
  test(`невалидный ввод (${name}): 400 invalid_input`, async () => {
    const reply = await post(baseUrl, body);
    assert.equal(reply.status, 400);
    assert.deepEqual(await reply.json(), { status: "invalid_input" });
  });
}

test("битый JSON: 400 invalid_input", async () => {
  const reply = await post(baseUrl, "{text:", true);
  assert.equal(reply.status, 400);
  assert.deepEqual(await reply.json(), { status: "invalid_input" });
});

test("parseModelOutput отбрасывает неподходящие ответы", () => {
  assert.equal(parseModelOutput("null"), null);
  assert.equal(parseModelOutput('["delivery"]'), null);
  assert.equal(parseModelOutput('{"topic":"delivery","draft":5}'), null);
  assert.equal(parseModelOutput('{"topic":"toString","draft":"ok"}'), null);
  assert.deepEqual(parseModelOutput('{"topic":"other","draft":" ok "}'), { topic: "other", draft: "ok" });
});
