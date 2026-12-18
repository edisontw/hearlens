// The existing public login entry loads the caption modules only after authentication.
const form = document.getElementById("login-form");
const button = document.getElementById("login");
const message = document.getElementById("login-message");
let loading = false;

async function enter() {
  if (loading) return;
  loading = true;
  form.removeEventListener("submit", login);
  try {
    await import("./shared-app.mjs");
  } catch {
    loading = false;
    form.addEventListener("submit", login);
    button.disabled = false;
    message.textContent = "私人字幕頁載入失敗，請重新登入或重新整理。";
  }
}
async function login(event) {
  event.preventDefault();
  const input = document.getElementById("password"), password = input.value;
  input.value = ""; button.disabled = true; message.textContent = "正在登入。";
  try {
    const response = await fetch("/api/auth/login", { method: "POST", credentials: "same-origin",
      cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "登入失敗。");
    await enter();
  } catch (error) { message.textContent = error.message || "連線失敗。"; button.disabled = false; }
}
form.addEventListener("submit", login);
try {
  const response = await fetch("/api/auth/session", { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) throw new Error("無法確認登入狀態。");
  const result = await response.json();
  if (result.authenticated) await enter();
  else {
    button.disabled = !result.configured;
    message.textContent = result.configured ? "輸入密碼後即可操作服務。" : "請先在 Windows 設定 HearLens 密碼。";
  }
} catch (error) { message.textContent = error.message || "連線失敗。"; }
