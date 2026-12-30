// Loads the real extension into Chromium. The provider sites are replaced by a small
// React page, so nothing here reaches the network.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { chromium } from "playwright-core";

const root = path.resolve(import.meta.dirname, "../..");
const library = (name) => readFile(path.join(root, "node_modules", name), "utf8");
const [react, reactDom] = await Promise.all([
  library("react/umd/react.production.min.js"),
  library("react-dom/umd/react-dom.production.min.js")
]);

const PAGE = `<!doctype html><meta charset="utf-8"><div id="root"></div>
<script>${react}</script><script>${reactDom}</script>
<script>
  const e = React.createElement;
  window.pageErrors = [];
  addEventListener("error", (event) => pageErrors.push(event.message));
  function App() {
    const [reply, setReply] = React.useState("");
    const [shown, setShown] = React.useState(true);
    window.setReply = setReply;
    window.setShown = setShown;
    // Several children in one parent: React keeps a reference to each text node.
    return e("main", null, shown && e("p", { id: "reply" }, "Reply: ", reply, e("b", null, "!"), " end"));
  }
  ReactDOM.createRoot(document.getElementById("root")).render(e(App));
</script>`;

let context;
let profile;
let extensionId;
let received = [];

before(async () => {
  profile = await mkdtemp(path.join(tmpdir(), "privacy-shield-e2e-"));
  context = await chromium.launchPersistentContext(profile, {
    channel: process.env.CHROMIUM_PATH ? undefined : "chromium",
    executablePath: process.env.CHROMIUM_PATH || undefined,
    headless: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });
  await context.route(/^https:\/\//, async (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ contentType: "text/html", body: PAGE });
    received.push({ url: request.url(), body: request.postData() });
    return route.fulfill({
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
      body: "{}"
    });
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
  extensionId = new URL(worker.url()).host;
});

after(async () => {
  await context?.close();
  if (profile) await rm(profile, { recursive: true, force: true });
});

beforeEach(() => { received = []; });

async function open(url) {
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => typeof window.setReply === "function");
  return page;
}

const post = (page, url, body, headers = { "content-type": "application/json" }) =>
  page.evaluate(async ([target, content, sent]) => {
    try {
      return (await fetch(target, { method: "POST", headers: sent, body: content })).status;
    } catch (error) {
      return error.message;
    }
  }, [url, body, headers]);

async function setInPopup(changes) {
  const popup = await context.newPage();
  const errors = [];
  popup.on("pageerror", (error) => errors.push(error.message));
  await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  await popup.waitForFunction(() => document.querySelector("#summary").textContent.includes("mapping")
    || document.querySelector("#summary").textContent.includes("paused"));
  for (const [id, value] of Object.entries(changes)) await popup.locator(`#${id}`).setChecked(value, { force: true });
  await popup.locator("#save").click();
  await popup.waitForFunction(() => document.querySelector("#notice").textContent.includes("saved"));
  assert.deepEqual(errors, []);
  await popup.close();
}

test("a ChatGPT message leaves without the address and React keeps working on the reply", async () => {
  const page = await open("https://chatgpt.com/");
  const status = await post(page, "https://chatgpt.com/backend-api/f/conversation", JSON.stringify({
    parent_message_id: "aaaaaaaa-0123-4567-8901-abcdefabcdef",
    messages: [{ content: { parts: ["Scrivi ad anna@example.com, Via Nassa 5"] } }]
  }));
  assert.equal(status, 200);
  assert.equal(received.length, 1);
  assert.doesNotMatch(received[0].body, /anna@example|Nassa/);
  const sent = JSON.parse(received[0].body);
  assert.equal(sent.parent_message_id, "aaaaaaaa-0123-4567-8901-abcdefabcdef");
  const alias = sent.messages[0].content.parts[0].match(/⟦PSH_EMAIL_[^⟧]+⟧/)[0];

  const reply = page.locator("#reply");
  for (const text of [`Scrivo a ${alias.slice(0, 12)}`, `Scrivo a ${alias}`, `Scrivo a ${alias} e poi ad altri`]) {
    await page.evaluate((value) => window.setReply(value), text);
    await page.waitForTimeout(80);
  }
  await page.waitForFunction(() => document.querySelector("#reply").textContent === "Reply: Scrivo a anna@example.com e poi ad altri! end");
  assert.equal(await reply.textContent(), "Reply: Scrivo a anna@example.com e poi ad altri! end");
  await page.evaluate(() => window.setReply("fine"));
  await page.waitForFunction(() => document.querySelector("#reply").textContent === "Reply: fine! end");
  await page.evaluate(() => window.setShown(false));
  await page.waitForFunction(() => !document.querySelector("#reply"));
  assert.deepEqual(await page.evaluate(() => window.pageErrors), []);

  // The same alias shown by another provider stays an alias.
  const other = await open("https://claude.ai/new");
  await other.evaluate((value) => window.setReply(value), alias);
  await other.waitForTimeout(300);
  assert.match(await other.locator("#reply").textContent(), /⟦PSH_EMAIL_/);
  await other.close();
  await page.close();
});

test("a Gemini form request is rewritten and stays valid", async () => {
  const page = await open("https://gemini.google.com/app");
  const inner = JSON.stringify([["Chiama +41 79 123 45 67", 0, null]]);
  const status = await post(
    page,
    "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?rt=c",
    new URLSearchParams({ "f.req": JSON.stringify([null, inner]), at: "token:123" }).toString(),
    { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" }
  );
  assert.equal(status, 200);
  const form = new URLSearchParams(received[0].body);
  assert.equal(form.get("at"), "token:123");
  assert.match(JSON.parse(JSON.parse(form.get("f.req"))[1])[0][0], /^Chiama ⟦PSH_PHONE_[^⟧]+⟧$/);
  await page.close();
});

test("XHR requests are rewritten too", async () => {
  const page = await open("https://claude.ai/new");
  await page.evaluate(() => new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/organizations/o/chat_conversations/12345678/completion");
    xhr.setRequestHeader("content-type", "application/json");
    xhr.onload = resolve;
    xhr.send(JSON.stringify({ prompt: "IBAN CH93 0076 2011 6238 5295 7" }));
  }));
  assert.match(JSON.parse(received[0].body).prompt, /^IBAN ⟦PSH_IBAN_/);
  await page.close();
});

test("uploads are blocked, allowed, or left alone when paused, and never arrive empty", async () => {
  const page = await open("https://claude.ai/new");
  const upload = () => page.evaluate(async () => {
    const form = new FormData();
    form.append("file", new Blob(["file content"]), "a.txt");
    try {
      return (await fetch("/api/organizations/o/upload", { method: "POST", body: form })).status;
    } catch (error) {
      return error.message;
    }
  });
  assert.match(String(await upload()), /blocked a file upload/);
  assert.equal(received.length, 0);

  await setInPopup({ blockUploads: false });
  assert.equal(await upload(), 200);
  assert.match(received.at(-1).body, /file content/);

  await setInPopup({ enabled: false, blockUploads: true });
  assert.equal(await upload(), 200);
  assert.match(received.at(-1).body, /file content/);
  await setInPopup({ enabled: true });
  await page.close();
});
