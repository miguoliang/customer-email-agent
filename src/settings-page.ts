export function settingsPage(csrf: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>邮箱处理设置</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; margin: 32px auto; max-width: 720px; color: #1c1c1e; background: #f5f5f7; }
    main { background: white; padding: 24px 28px; border-radius: 12px; box-shadow: 0 8px 24px rgba(0,0,0,.08); }
    h1 { font-size: 22px; margin: 0 0 8px; }
    p { line-height: 1.5; }
    fieldset { border: 1px solid #e5e5ea; border-radius: 10px; margin: 16px 0; padding: 12px 16px 16px; }
    label { display: block; margin: 10px 0 4px; font-size: 14px; }
    input[type=text], input[type=password], input[type=number] { width: 100%; box-sizing: border-box; padding: 8px; border: 1px solid #d2d2d7; border-radius: 8px; }
    button { margin: 8px 8px 0 0; padding: 8px 12px; border: 0; border-radius: 8px; background: #1c1c1e; color: white; }
    button.secondary { background: #e5e5ea; color: #1c1c1e; }
    .hint { color: #6e6e73; font-size: 13px; }
    #status { min-height: 1.4em; }
  </style>
</head>
<body>
<main>
  <h1>邮箱处理设置</h1>
  <p class="hint">凭据只保存在这台电脑的本机目录，不会写入 git。登录请用浏览器同意，不必手动粘贴令牌。Hotmail 和 Outlook.com 使用下面的 Outlook 登录。个人 Microsoft 账户把租户设为 consumers。启动监视后，未读邮件和新到的邮件会标出是否重要，并给出处理建议。需要回复时保存草稿。邮件不会发出。明确的垃圾邮件会移到已删除邮件，可以从那里恢复。改过权限后需要重新登录。</p>
  <h2>最近处理</h2>
  <div id="handled" class="hint">还没有处理记录。</div>
  <p id="status" class="hint"></p>
  <form id="form">
    <label><input type="checkbox" id="watchGmail"> 监视 Gmail</label>
    <label><input type="checkbox" id="watchOutlook"> 监视 Outlook</label>
    <label><input type="checkbox" id="trashSpam"> 把明确的垃圾邮件移到已删除邮件</label>
    <label>检查间隔（秒）</label>
    <input type="number" id="pollSeconds" min="5" max="300" value="20">

    <fieldset>
      <legend>Gmail</legend>
      <p class="hint">需要你自己创建的 Google Cloud 桌面应用客户端。登录申请读取邮件，并允许把垃圾邮件移到已删除邮件。</p>
      <label>客户端 ID</label>
      <input type="text" id="gmailClientId" autocomplete="off">
      <label>客户端密钥 <span id="gmailSecretHint" class="hint"></span></label>
      <input type="password" id="gmailClientSecret" autocomplete="new-password" placeholder="留空则保留已保存的密钥">
      <p class="hint" id="gmailState"></p>
      <button type="button" id="gmailLogin">用浏览器登录 Gmail</button>
      <button type="button" class="secondary" id="gmailDisconnect">断开 Gmail</button>
    </fieldset>

    <fieldset>
      <legend>Outlook</legend>
      <p class="hint">需要你自己创建的 Microsoft 应用注册。登录申请读取邮件，并允许把垃圾邮件移到已删除邮件。Hotmail 也走这一项。</p>
      <label>客户端 ID</label>
      <input type="text" id="outlookClientId" autocomplete="off">
      <label>客户端密钥（可选） <span id="outlookSecretHint" class="hint"></span></label>
      <input type="password" id="outlookClientSecret" autocomplete="new-password" placeholder="留空则保留已保存的密钥">
      <label>租户</label>
      <input type="text" id="outlookTenant" autocomplete="off">
      <p class="hint" id="outlookState"></p>
      <button type="button" id="outlookLogin">用浏览器登录 Outlook</button>
      <button type="button" class="secondary" id="outlookDisconnect">断开 Outlook</button>
    </fieldset>

    <button type="submit">保存设置</button>
  </form>
</main>
<script>
const csrf = ${JSON.stringify(csrf)};
const statusEl = document.getElementById("status");
let edited = false;
const formEl = document.getElementById("form");
formEl.addEventListener("input", () => { edited = true; });
formEl.addEventListener("change", () => { edited = true; });

async function api(path, body) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json", "x-csrf-token": csrf } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "请求失败");
  return data;
}

function fillStatus(data) {
  document.getElementById("gmailSecretHint").textContent = data.gmail.hasClientSecret ? "已保存" : "尚未保存";
  document.getElementById("outlookSecretHint").textContent = data.outlook.hasClientSecret ? "已保存" : "尚未保存";
  document.getElementById("gmailState").textContent = data.gmail.connected
    ? ("已登录" + (data.gmail.account ? " " + data.gmail.account : ""))
    : "尚未登录";
  document.getElementById("outlookState").textContent = data.outlook.connected ? "已登录" : "尚未登录";
}

function fill(data) {
  document.getElementById("watchGmail").checked = data.watchGmail;
  document.getElementById("watchOutlook").checked = data.watchOutlook;
  document.getElementById("trashSpam").checked = data.trashSpam !== false;
  document.getElementById("pollSeconds").value = data.pollSeconds;
  document.getElementById("gmailClientId").value = data.gmail.clientId || "";
  document.getElementById("outlookClientId").value = data.outlook.clientId || "";
  document.getElementById("outlookTenant").value = data.outlook.tenantId || "common";
  fillStatus(data);
}

function payload() {
  return {
    watchGmail: document.getElementById("watchGmail").checked,
    watchOutlook: document.getElementById("watchOutlook").checked,
    trashSpam: document.getElementById("trashSpam").checked,
    pollSeconds: Number(document.getElementById("pollSeconds").value),
    gmailClientId: document.getElementById("gmailClientId").value.trim(),
    gmailClientSecret: document.getElementById("gmailClientSecret").value,
    outlookClientId: document.getElementById("outlookClientId").value.trim(),
    outlookClientSecret: document.getElementById("outlookClientSecret").value,
    outlookTenant: document.getElementById("outlookTenant").value.trim() || "common",
  };
}

function showHandled(items) {
  const box = document.getElementById("handled");
  if (!items.length) {
    box.textContent = "还没有处理记录。";
    return;
  }
  box.replaceChildren();
  for (const item of items.slice(0, 12)) {
    const row = document.createElement("p");
    row.textContent = [item.importance === "important" ? "重要" : item.importance === "low" ? "较低" : item.importance ? "普通" : "", item.subject || "（无主题）", item.summary, item.suggestion, item.action, item.disposition === "trashed" ? "已移到已删除邮件" : "", item.draftPath ? "草稿：" + item.draftPath : ""].filter(Boolean).join(" · ");
    box.appendChild(row);
  }
}

async function refresh() {
  const data = await api("/api/settings");
  if (edited) fillStatus(data);
  else fill(data);
  const handled = await api("/api/handled");
  showHandled(handled.items || []);
}

async function saveSettings() {
  const data = await api("/api/settings", payload());
  fill(data);
  edited = false;
  document.getElementById("gmailClientSecret").value = "";
  document.getElementById("outlookClientSecret").value = "";
  statusEl.textContent = "设置已保存。";
  return data;
}

document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await saveSettings();
  } catch (error) {
    statusEl.textContent = error.message;
  }
});

for (const id of ["watchGmail", "watchOutlook", "trashSpam"]) {
  document.getElementById(id).addEventListener("change", async () => {
    try {
      await saveSettings();
    } catch (error) {
      statusEl.textContent = error.message;
    }
  });
}

async function login(provider) {
  try {
    await saveSettings();
    const result = await api("/api/login/" + provider, {});
    statusEl.textContent = result.message;
    setTimeout(refresh, 1500);
  } catch (error) {
    statusEl.textContent = error.message;
  }
}

document.getElementById("gmailLogin").addEventListener("click", () => login("gmail"));
document.getElementById("outlookLogin").addEventListener("click", () => login("outlook"));
document.getElementById("gmailDisconnect").addEventListener("click", async () => {
  fill(await api("/api/disconnect/gmail", {}));
  statusEl.textContent = "已断开 Gmail。";
});
document.getElementById("outlookDisconnect").addEventListener("click", async () => {
  fill(await api("/api/disconnect/outlook", {}));
  statusEl.textContent = "已断开 Outlook。";
});

refresh().catch((error) => { statusEl.textContent = error.message; });
</script>
</body>
</html>`;
}
