const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const list = s => s.split(/[,，、]/).map(x => x.trim()).filter(Boolean);
const icon = name => `<svg><use href="#i-${name}"/></svg>`;
const store = {  // 浏览器本地存储只放草稿和界面偏好；隐私模式下可能不可用，失败就当没有
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const SLUG_RE = /^[0-9A-Za-z\u4e00-\u9fff]+(?:[-_][0-9A-Za-z\u4e00-\u9fff]+)*$/;  // 与后端 domain/post.py 一致
const SLUG_RECOMMENDED = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_EXAMPLE = "python-314-free-threading-template-strings-upgrade";
const DRAFT_KEY = "pf-draft", DRAFT_META_KEY = "pf-draft-meta", DRAFT_FIELDS = ["body", "title", "slug", "date", "categories", "tags", "keywords", "description", "cover"];

let csrf = "", blogs = [], adapters = [], currentId = null, previews = [], editingBlog = null, records = [];
let editing = null;  // 正在编辑的已发布文章 { blog_id, path }：发布时写回原文件
let articles = [];
let draftsList = [], activeDraft = null, draftDirty = false;

/* ---------- 基础 ---------- */
async function api(path, body) {
  const opt = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf }, body: JSON.stringify(body) };
  const r = await fetch(path, opt);
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !["/api/login", "/api/password"].includes(path)) { showAuth("login"); throw new Error(t("登录已过期，请重新登录")); }
  if (!r.ok) {
    const d = data.detail;
    throw new Error(typeof d === "string" ? t(d) : Array.isArray(d) ? d.map(e => `${e.loc?.slice(-1)[0] ?? ""} ${t(e.msg)}`).join(t("；")) : t("请求失败（{status}）", { status: r.status }));
  }
  return data;
}

function toast(msg, type = "", duration = 0) {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = `<span class="dot"></span><span>${esc(msg)}</span>`;
  $("toasts").append(el);
  const ms = duration || (type === "err" ? 5000 : 2600);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 250); }, ms);
}

async function busy(btn, fn) {
  btn.classList.add("loading"); btn.disabled = true;
  try { return await fn(); } finally { btn.classList.remove("loading"); btn.disabled = false; }
}

function confirmDialog({ title, text = "", ok = t("确定"), danger = false, overwrite = null }) {
  const d = $("dlgConfirm");
  $("confirmTitle").textContent = title; $("confirmText").textContent = text;
  $("confirmOk").textContent = ok; $("confirmOk").className = `btn ${danger ? "danger" : "primary"}`;
  const ow = $("confirmOverwrite"); ow.classList.toggle("hidden", overwrite === null);
  ow.querySelector("input").checked = !!overwrite;
  d.showModal();
  return new Promise(resolve => {
    const done = v => { d.close(); $("confirmOk").onclick = null; d.onclose = null; resolve(v); };
    $("confirmOk").onclick = () => done({ ok: true, overwrite: ow.querySelector("input").checked });
    d.onclose = () => resolve({ ok: false });
  });
}

document.querySelectorAll("dialog").forEach(d => {
  d.addEventListener("click", e => {
    const r = d.getBoundingClientRect();
    const outside = e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
    if (outside || e.target.closest("[data-close]")) d.close();
  });
});

document.querySelectorAll(".reveal-pw").forEach(b => b.onclick = () => {
  const input = $(b.dataset.for), show = input.type === "password";
  input.type = show ? "text" : "password";
  b.innerHTML = icon(show ? "eye-off" : "eye");
  b.setAttribute("aria-label", t(show ? "隐藏密码" : "显示密码"));
  input.focus();
});

/* ---------- 主题 ---------- */
const THEMES = { auto: ["auto", "跟随系统"], light: ["sun", "亮色"], dark: ["moon", "暗色"] };
function applyTheme(theme) {
  if (theme === "auto") document.documentElement.removeAttribute("data-theme"); else document.documentElement.dataset.theme = theme;
  $("btnTheme").innerHTML = icon(THEMES[theme][0]);
  $("btnTheme").title = t("主题：{name}（点击切换）", { name: t(THEMES[theme][1]) });
}
$("btnTheme").onclick = () => {
  const order = ["auto", "light", "dark"], next = order[(order.indexOf(store.get("pf-theme") || "auto") + 1) % 3];
  store.set("pf-theme", next); applyTheme(next); toast(t("主题：{name}", { name: t(THEMES[next][1]) }));
};
applyTheme(store.get("pf-theme") || "auto");

/* ---------- 语言：按钮显示要切到的语言；切换后重画动态内容，不刷新页面 ---------- */
function langButtons() {
  const en = i18n.lang === "en";
  document.querySelectorAll("[data-lang-toggle]").forEach(b => {
    b.textContent = en ? "中" : "EN";
    b.title = en ? "切换到中文" : "Switch to English";
    b.setAttribute("aria-label", b.title);
  });
}
document.querySelectorAll("[data-lang-toggle]").forEach(b => b.onclick = () => {
  i18n.set(i18n.lang === "en" ? "zh" : "en");
  langButtons(); applyTheme(store.get("pf-theme") || "auto");
  if (!$("auth").classList.contains("hidden")) { typer(); return; }
  renderTargets(); checkSlug(); descHint(); renderDraftBar(); updateSavedStatus(); if ($("saved").textContent !== "Markdown") writeDraft();
  route();
  if (currentId && !$("result").classList.contains("hidden")) refresh().catch(() => {});
});
langButtons();

/* ---------- 登录 / 首次设置 ---------- */
const TAGLINES = ["一次粘贴，发布到所有博客", "AI 生成英文网址、描述与关键词", "Hexo · VuePress · Hugo · Jekyll · Astro", "提交即部署，GitHub Actions 接力"];
let typerTimer = 0;
function typer() {
  clearTimeout(typerTimer);
  let line = 0, i = 0, del = false;
  const tick = () => {
    const s = t(TAGLINES[line]);
    $("typer").textContent = s.slice(0, i);
    if (!del && i === s.length) { del = true; typerTimer = setTimeout(tick, 2200); return; }
    if (del && i === 0) { del = false; line = (line + 1) % TAGLINES.length; }
    i += del ? -1 : 1;
    typerTimer = setTimeout(tick, del ? 28 : 70);
  };
  tick();
}

function showAuth(which) {
  stopPolling();
  $("app").classList.add("hidden");
  $("auth").classList.remove("hidden", "leaving");
  $("login").classList.toggle("hidden", which !== "login");
  $("setup").classList.toggle("hidden", which !== "setup");
  fx.start(); typer();
  setTimeout(() => (which === "login" ? $("pw") : $("setupCode")).focus(), 400);
}

async function leaveAuth(btn) {
  const r = btn.getBoundingClientRect();
  fx.burst(r.left + r.width / 2, r.top + r.height / 2);
  $("auth").classList.add("leaving");
  await new Promise(res => setTimeout(res, 650));
  $("auth").classList.add("hidden"); fx.stop(); clearTimeout(typerTimer);
}

function fail(form, msgEl, msg) {
  msgEl.textContent = msg;
  form.classList.remove("shake", "reveal"); void form.offsetWidth; form.classList.add("shake");
}

$("login").onsubmit = e => {
  e.preventDefault();
  $("loginMsg").textContent = "";
  if (!$("pw").value) return fail($("login"), $("loginMsg"), t("请输入密码"));
  busy($("btnLogin"), async () => {
    try { csrf = (await api("/api/login", { password: $("pw").value })).csrf; $("pw").value = ""; await enterApp($("btnLogin")); }
    catch (err) { fail($("login"), $("loginMsg"), err.message); $("pw").select(); }
  });
};

$("setup").onsubmit = e => {
  e.preventDefault();
  const msg = $("setupMsg"); msg.textContent = "";
  if ($("setupPw").value.length < 8) return fail($("setup"), msg, t("密码至少 8 位"));
  if ($("setupPw").value !== $("setupPw2").value) return fail($("setup"), msg, t("两次输入的密码不一致"));
  busy($("btnSetup"), async () => {
    try { csrf = (await api("/api/setup", { code: $("setupCode").value, password: $("setupPw").value })).csrf; await enterApp($("btnSetup")); toast(t("密码已设置")); }
    catch (err) { fail($("setup"), msg, err.message); }
  });
};

["keydown", "keyup"].forEach(t => $("pw").addEventListener(t, e => {
  if (e.getModifierState) $("capsHint").classList.toggle("hidden", !e.getModifierState("CapsLock"));
}));

$("btnLogout").onclick = async () => {
  const { ok } = await confirmDialog({ title: t("退出登录？"), text: t("已存草稿会留在服务器里，当前未保存的输入也会暂存在这个浏览器中。"), ok: t("退出") });
  if (!ok) return;
  await api("/api/logout", {}).catch(() => {});
  showAuth("login");
};

async function boot() {
  try {
    if ((await api("/api/setup")).needs_setup) return showAuth("setup");
    await enterApp();
  } catch { showAuth("login"); }
}

async function enterApp(fromBtn) {
  const me = await api("/api/me");
  csrf = me.csrf; blogs = me.blogs;
  setDraftCount(me.draft_count || 0);
  renderTargets();
  restoreDraft();
  try { setEditing(JSON.parse(store.get("pf-editing") || "null")); } catch { setEditing(null); }
  let savedMeta = null;
  try { savedMeta = JSON.parse(store.get(DRAFT_META_KEY) || "null"); } catch {}
  setActiveDraft(savedMeta);
  if (savedMeta?.id) {
    api(`/api/drafts/${savedMeta.id}`).then(d => setActiveDraft({ id: d.id, updated_at: d.updated_at }))
      .catch(() => setActiveDraft(null));
  }
  if (fromBtn) await leaveAuth(fromBtn); else { $("auth").classList.add("hidden"); fx.stop(); }
  $("app").classList.remove("hidden");
  $("app").classList.remove("app-enter"); void $("app").offsetWidth; $("app").classList.add("app-enter");
  route();
  if (!store.get("pf-help-seen")) { store.set("pf-help-seen", "1"); setTimeout(() => openHelp("start"), 500); }
}

function localNow() {
  const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

/* ---------- 路由 ---------- */
function route() {
  const view = ["write", "drafts", "articles", "history", "settings"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "write";
  document.querySelectorAll("#nav a").forEach(a => a.classList.toggle("on", a.dataset.view === view));
  document.querySelectorAll(".view").forEach(v => v.classList.toggle("hidden", v.id !== `view-${view}`));
  if (view === "drafts") loadDrafts();
  if (view === "history") loadHistory();
  if (view === "articles") loadArticles();
  if (view === "settings") loadConfig();
  window.scrollTo({ top: 0 });
}
window.addEventListener("hashchange", () => { if (!$("app").classList.contains("hidden")) route(); });

/* ---------- 帮助 ---------- */
function openHelp(tab = "start") {
  document.querySelectorAll("#helpTabs button").forEach(b => b.classList.toggle("on", b.dataset.t === tab));
  document.querySelectorAll("#dlgHelp [data-panel]").forEach(p => p.classList.toggle("hidden", p.dataset.panel !== tab));
  if (!$("dlgHelp").open) $("dlgHelp").showModal();
}
$("btnHelp").onclick = () => openHelp();
document.querySelectorAll("#helpTabs button").forEach(b => b.onclick = () => openHelp(b.dataset.t));
if (!IS_MAC) document.querySelectorAll("kbd.mod").forEach(k => k.textContent = "Ctrl");

/* ---------- 快捷键 ---------- */
document.addEventListener("keydown", e => {
  if ($("app").classList.contains("hidden") || document.querySelector("dialog[open]:not(#dlgPreview)")) return;
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    const view = location.hash.slice(1) || "write";
    if (view === "write" && !$("dlgPreview").open) { e.preventDefault(); saveServerDraft(false); }
  } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    if (location.hash.slice(1) !== "write" && location.hash) location.hash = "write";
    if (e.shiftKey) $("dlgPreview").open ? $("btnPublishFromPreview").click() : publish(false);
    else if (!$("dlgPreview").open) $("btnPreview").click();
  } else if (e.key === "?" && !typing && !$("dlgPreview").open) { e.preventDefault(); openHelp(); }
});

/* ---------- 写作：草稿、导入、计数 ---------- */
let draftTimer = 0;
const hasEditorContent = () => DRAFT_FIELDS.some(k => k !== "date" && $(k).value.trim());
const hasUnsavedChanges = () => hasEditorContent() && (!activeDraft || draftDirty);

function setDraftCount(n) {
  const el = $("draftCount");
  if (!el) return;
  el.textContent = n > 0 ? String(n) : "";
  el.classList.toggle("hidden", n <= 0);
}

async function refreshDraftCount() {
  try {
    const list = await api("/api/drafts");
    draftsList = list;
    setDraftCount(list.length);
  } catch {}
}

function renderDraftBar() {
  $("draftBar").classList.toggle("hidden", !activeDraft);
  if (!activeDraft) return;
  $("draftBarId").textContent = String(activeDraft.id);
  const when = activeDraft.updated_at ? activeDraft.updated_at.replace("T", " ").slice(0, 16) : "";
  $("draftBarSub").textContent = draftDirty
    ? t("有未保存的修改 · 按 ⌘S 或点「存草稿」更新")
    : (when ? t("上次保存于 {time} · 发布成功后会自动移出草稿箱", { time: when }) : t("发布成功后会自动移出草稿箱"));
}

function updateSavedStatus() {
  if (activeDraft && draftDirty) {
    $("saved").textContent = t("草稿 #{id} · 有未保存修改", { id: activeDraft.id });
    return;
  }
  if (activeDraft && !draftDirty) {
    const when = activeDraft.updated_at ? activeDraft.updated_at.replace("T", " ").slice(11, 16) : "";
    $("saved").textContent = when
      ? t("服务器草稿 #{id} 已保存 {time}", { id: activeDraft.id, time: when })
      : t("服务器草稿 #{id} 已保存", { id: activeDraft.id });
    return;
  }
  const empty = !hasEditorContent();
  if (empty) { $("saved").textContent = "Markdown"; return; }
  const now = new Date();
  $("saved").textContent = t("本地已暂存 {time}", { time: `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}` });
}

function setActiveDraft(d) {
  activeDraft = d && d.id ? { id: d.id, updated_at: d.updated_at || "" } : null;
  store.set(DRAFT_META_KEY, activeDraft ? JSON.stringify(activeDraft) : null);
  renderDraftBar();
  updateSavedStatus();
}

function writeDraft() {
  clearTimeout(draftTimer); draftTimer = 0;
  const d = Object.fromEntries(DRAFT_FIELDS.map(k => [k, $(k).value]));
  const empty = DRAFT_FIELDS.every(k => k === "date" || !d[k].trim());
  store.set(DRAFT_KEY, empty ? null : JSON.stringify(d));
  updateSavedStatus();
}
function saveDraft(markDirty = true) {
  if (markDirty) { draftDirty = true; if (activeDraft) renderDraftBar(); }
  clearTimeout(draftTimer); draftTimer = setTimeout(writeDraft, 400);
}
// 刷新 / 关标签页 / 切走时立刻写，避免丢掉最后 0.4 秒的输入
addEventListener("pagehide", () => { if (draftTimer) writeDraft(); });
document.addEventListener("visibilitychange", () => { if (document.hidden && draftTimer) writeDraft(); });
function restoreDraft() {
  let d = null;
  try { d = JSON.parse(store.get(DRAFT_KEY) || "null"); } catch {}
  if (d && !$("body").value) { DRAFT_FIELDS.forEach(k => { if (d[k] != null) $(k).value = d[k]; }); $("saved").textContent = t("已恢复上次的草稿"); }
  if (!$("date").value) $("date").value = localNow();
  updateCount(); checkSlug(); descHint();
}
DRAFT_FIELDS.forEach(k => $(k).addEventListener("input", () => saveDraft(true)));

function updateCount() {
  const n = $("body").value.replace(/\s/g, "").length;
  $("count").textContent = n.toLocaleString();
  $("readMin").textContent = Math.max(n ? 1 : 0, Math.round(n / 400));
}
$("body").addEventListener("input", updateCount);

/* 粘贴富文本（飞书、公众号后台、网页）→ Markdown；⌘⇧V 按纯文本粘贴 */
let plainPaste = false;
$("body").addEventListener("keydown", e => { if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "v") plainPaste = true; });
$("body").addEventListener("paste", e => {
  const plain = plainPaste; plainPaste = false;
  const cd = e.clipboardData;
  if (plain || !cd) return;
  const html = cd.getData("text/html"), text = cd.getData("text/plain");
  if (!window.looksRich(html, text)) return;
  let md;
  try { md = window.htmlToMarkdown(html); } catch { return; }
  if (!md.trim()) return;
  e.preventDefault();
  const ta = $("body");
  ta.focus();
  // execCommand 保留撤销记录（⌘Z 能撤回转换）；不支持时退回直接替换
  if (!document.execCommand("insertText", false, md)) {
    ta.setRangeText(md, ta.selectionStart, ta.selectionEnd, "end");
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const imgs = [...md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(m => m[1]);
  const locked = imgs.filter(u => /feishu\.cn|larksuite\.com|feishucdn|mmbiz\.q(pic|logo)\.cn/.test(u)).length;
  const local = md.split(t(window.LOCAL_IMAGE_NOTE)).length - 1;
  toast(t("已转成 Markdown · ⌘Z 撤销 · ⌘⇧V 粘贴纯文本") + (locked || local ? t("；{n} 张图片发布前要换成图床链接（飞书需登录 / 公众号防盗链）", { n: locked + local }) : ""),
        locked || local ? "err" : "");
});

function checkSlug() {
  const v = $("slug").value.trim(), bad = v && !SLUG_RE.test(v);
  const soft = v && !bad && !SLUG_RECOMMENDED.test(v) && !editing;
  $("slugHint").textContent = bad ? t("只能用字母、数字、中文，用 - 或 _ 连接（不能有空格和其他符号）")
    : editing ? t("已发布文章的网址不能改（改了老链接会 404）")
    : soft ? t("可以用，但推荐小写英文 + 连字符，网址更干净") : t("点「AI 生成」按标题提炼英文主题词，如 {eg}", { eg: SLUG_EXAMPLE });
  $("slugHint").classList.toggle("err", !!bad);
}
$("slug").addEventListener("input", checkSlug);

/* 按标题生成拼音网址：slug 为空或还是上次自动生成的就跟着标题变；手动改过不覆盖；编辑已发布文章时不动 */
let autoSlug = "", slugTimer = 0;
async function genSlug(force = false) {
  const title = $("title").value.trim();
  if (!title || editing) return;
  const cur = $("slug").value.trim();
  if (!force && cur && cur !== autoSlug) return;
  try {
    const { slug } = await api(`/api/slug?title=${encodeURIComponent(title)}`);
    if (!force && $("slug").value.trim() !== cur) return;  // 请求期间用户自己改了
    $("slug").value = autoSlug = slug; checkSlug(); saveDraft();
  } catch {}
}
// 网址由「AI 生成」按标题提炼英文主题词；右侧按钮是没有 AI 时的备用（按标题转拼音）
$("btnSlugGen").onclick = () => editing ? toast(t("已发布文章的网址不能改，改了老链接会 404"), "err") : genSlug(true);

/* 描述长度提示：百度电脑端摘要约显示 78 个字 */
function descHint() {
  const n = [...$("description").value.trim()].length, el = $("descHint");
  el.textContent = n ? t("{n} 字 · 建议 100–130 字（第一句讲事实，第二句写读者会搜的问题）", { n }) + (n > 150 ? t("（偏长）") : n < 80 ? t("（偏短）") : "")
    : t("建议 100–130 字：第一句讲事实，第二句写读者会搜的问题");
  el.className = `hint ${n && (n > 150 || n < 80) ? "warn" : ""}`;
}
$("description").addEventListener("input", descHint);

function fillAll(v, markDirty = false) {
  DRAFT_FIELDS.forEach(k => $(k).value = v[k] ?? "");
  autoSlug = "";
  updateCount(); checkSlug(); descHint();
  draftDirty = markDirty;
  writeDraft();
}

$("btnNew").onclick = async () => {
  if (hasUnsavedChanges()) {
    const { ok } = await confirmDialog({
      title: t("开始新文章？"),
      text: activeDraft
        ? t("当前未保存的修改会被清空（服务器上的草稿 #{id} 仍会保留）。", { id: activeDraft.id })
        : t("当前正文和元数据会被清空，本地暂存也会删除。"),
      ok: t("清空"), danger: true,
    });
    if (!ok) return;
  }
  setActiveDraft(null);
  setEditing(null);
  fillAll({ date: localNow() }, false);
  $("result").classList.add("hidden"); stopPolling();
  $("body").focus();
};

async function importFile(file) {
  if (!file) return;
  if (!/\.(md|markdown|txt)$/i.test(file.name) && !/^text\//.test(file.type)) return toast(t("只支持 .md / .markdown / .txt"), "err");
  if ($("body").value.trim()) {
    const { ok } = await confirmDialog({ title: t("导入「{name}」？", { name: file.name }), text: t("会替换当前正文。"), ok: t("替换") });
    if (!ok) return;
  }
  let text = await file.text();
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);  // 自带 front matter 的：取 title，正文去掉 front matter
  if (fm) {
    const title = fm[1].match(/^title:\s*["']?(.+?)["']?\s*$/m);
    if (title && !$("title").value) $("title").value = title[1];
    text = text.slice(fm[0].length);
  }
  const base = file.name.replace(/\.[^.]+$/, "").toLowerCase();
  if (!$("slug").value && SLUG_RE.test(base)) $("slug").value = base;
  $("body").value = text.replace(/^\s+/, "");
  updateCount(); checkSlug(); saveDraft();
  toast(t("已导入 {name}", { name: file.name }));
}
$("btnImport").onclick = () => $("fileInput").click();
$("fileInput").onchange = () => { importFile($("fileInput").files[0]); $("fileInput").value = ""; };
const editorCard = document.querySelector(".editor");
editorCard.addEventListener("dragover", e => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); editorCard.classList.add("dragging"); } });
editorCard.addEventListener("dragleave", e => { if (!editorCard.contains(e.relatedTarget)) editorCard.classList.remove("dragging"); });
editorCard.addEventListener("drop", e => { e.preventDefault(); editorCard.classList.remove("dragging"); importFile(e.dataTransfer.files[0]); });

/* ---------- 写作：发布 ---------- */
function renderTargets() {
  const checked = new Set([...document.querySelectorAll("#targets input:checked")].map(i => i.value));
  const fresh = !document.querySelector("#targets input");
  $("targets").innerHTML = blogs.map(b => `
    <label class="target"><input type="checkbox" value="${esc(b.id)}" ${fresh || checked.has(b.id) ? "checked" : ""}>
      <span class="box"></span>
      <span class="t-main"><span class="t-name">${esc(b.name)}</span><span class="t-sub">${esc(b.repo)} · ${esc(b.branch)}</span></span>
      <span class="tag">${esc(b.adapter)}</span></label>`).join("");
  $("targets").querySelectorAll("input").forEach(i => i.addEventListener("change", () => {
    draftDirty = true;
    if (activeDraft) { renderDraftBar(); updateSavedStatus(); }
  }));
  $("noBlogs").classList.toggle("hidden", blogs.length > 0);
  ["btnPreview", "btnPublish"].forEach(id => $(id).disabled = !blogs.length);
}

function draftPayload() {
  return {
    title: $("title").value.trim(),
    slug: $("slug").value.trim(),
    date: $("date").value,
    tags: list($("tags").value),
    categories: list($("categories").value),
    description: $("description").value.trim(),
    keywords: list($("keywords").value),
    cover: $("cover").value.trim(),
    body: $("body").value,
    blog_ids: [...document.querySelectorAll("#targets input:checked")].map(i => i.value),
    editing: editing ? { blog_id: editing.blog_id, path: editing.path } : null,
  };
}

async function saveServerDraft(asNew = false) {
  const data = draftPayload();
  const hasAny = [data.title, data.slug, data.description, data.cover, data.body.trim()].some(Boolean)
    || [data.tags, data.categories, data.keywords].some(a => a.length);
  if (!hasAny) { toast(t("草稿内容为空，至少填标题或正文"), "err"); $("body").focus(); return; }
  const btn = asNew ? $("btnDraftSaveAs") : $("btnSaveDraft");
  await busy(btn, async () => {
    try {
      let saved, msg;
      if (activeDraft && !asNew) {
        try {
          saved = await api(`/api/drafts/${activeDraft.id}`, data);
          msg = t("草稿已更新");
        } catch (err) {
          if (!/不存在|not found/i.test(err.message)) throw err;
          saved = await api("/api/drafts", data);
          msg = t("原草稿已不存在，已另存为新草稿");
        }
      } else {
        saved = await api("/api/drafts", data);
        msg = t(asNew ? "已另存为新草稿" : "已存入草稿箱");
      }
      draftDirty = false;
      setActiveDraft({ id: saved.id, updated_at: saved.updated_at });
      await refreshDraftCount();
      toast(msg);
    } catch (e) { toast(e.message, "err"); }
  });
}
$("btnSaveDraft").onclick = () => saveServerDraft(false);
$("btnDraftSaveAs").onclick = () => saveServerDraft(true);
$("btnStopDraft").onclick = () => {
  setActiveDraft(null);
  draftDirty = hasEditorContent();
  updateSavedStatus();
  toast(t("已取消草稿关联，原草稿仍保留在草稿箱"));
};

$("btnEnrich").onclick = () => {
  if (!$("body").value.trim()) { toast(t("先粘贴正文"), "err"); $("body").focus(); return; }
  busy($("btnEnrich"), async () => {
    try {
      // 标题是你定的，AI 不改；只填网址（按标题生成拼音）、描述、关键词，标签和分类不动
      const m = await api("/api/enrich", { title: $("title").value.trim(), body: $("body").value });
      if (!$("title").value.trim()) $("title").value = m.title;  // 标题框空着时用了正文开头的「# 标题」
      if (!editing) $("slug").value = autoSlug = m.slug;  // 已发布文章不改网址
      $("description").value = m.description; $("keywords").value = m.keywords.join(", ");
      checkSlug(); descHint(); saveDraft();
      toast(t("已生成网址、描述、关键词；标题没改"));
    } catch (e) { toast(e.message, "err"); }
  });
};

function payload() {
  return {
    post: { title: $("title").value.trim(), slug: $("slug").value.trim(), date: $("date").value,
            tags: list($("tags").value), categories: list($("categories").value), description: $("description").value.trim(),
            keywords: list($("keywords").value), cover: $("cover").value.trim(), body: $("body").value },
    blog_ids: [...document.querySelectorAll("#targets input:checked")].map(i => i.value),
    overwrite: $("overwrite").checked,
    paths: editing ? { [editing.blog_id]: editing.path } : {},
    draft_id: activeDraft ? activeDraft.id : null,
  };
}

function validate(p) {
  if (!p.post.date) p.post.date = null;  // 老文章可以没有日期；新文章由后端要求必填
  const miss = [!p.post.body.trim() && "正文", !p.post.title && "标题", !p.post.slug && "Slug",
                !p.post.date && !editing && "发布时间"].filter(Boolean);
  if (miss.length) { toast(t("还没填：{list}", { list: miss.map(m => t(m)).join(t("、")) }), "err"); return false; }
  if (!SLUG_RE.test(p.post.slug)) { toast(t("Slug 格式不对"), "err"); $("slug").focus(); return false; }
  if (!p.blog_ids.length) { toast(t("至少选一个博客"), "err"); return false; }
  return true;
}

function renderPreview(i) {
  document.querySelectorAll("#previewTabs button").forEach((b, j) => b.classList.toggle("on", i === j));
  const p = previews[i];
  const state = p.exists ? `<span class="badge warn"><span class="dot"></span>${t($("overwrite").checked ? "已存在，将覆盖" : "已存在，需打开覆盖")}</span>`
    : p.check_error ? `<span class="badge err" title="${esc(t(p.check_error))}">${t("无法检查是否已存在")}</span>` : `<span class="badge ok">${t("新文件")}</span>`;
  $("previewMeta").innerHTML = `${state}${p.editing ? `<span class="badge run">${t("编辑原文件 · 只改动过的部分")}</span>` : ""}<code>${esc(p.path)}</code>`;
  $("previewBody").textContent = p.content;
}

$("btnPreview").onclick = () => {
  const p = payload();
  if (!validate(p)) return;
  busy($("btnPreview"), async () => {
    try {
      previews = await api("/api/preview", p);
      $("previewSub").textContent = t("{n} 个博客 · 未提交，只是看看", { n: previews.length });
      $("previewTabs").innerHTML = previews.map((x, i) => `<button data-i="${i}">${esc(x.name)}${x.exists ? '<span class="dot" style="color:var(--warn)"></span>' : ""}</button>`).join("");
      $("previewTabs").querySelectorAll("button").forEach(b => b.onclick = () => renderPreview(+b.dataset.i));
      renderPreview(0);
      $("dlgPreview").showModal();
    } catch (e) { toast(e.message, "err"); }
  });
};

async function publish(skipConfirm) {
  const p = payload();
  if (!validate(p)) return;
  if (!skipConfirm) {
    const names = blogs.filter(b => p.blog_ids.includes(b.id)).map(b => b.name).join(t("、"));
    const { ok } = await confirmDialog({ title: t("发布这篇文章？"), text: t("「{title}」将提交到 {names}，提交后各仓库会自动构建部署。", { title: p.post.title, names }), ok: t("发布") });
    if (!ok) return;
  }
  await busy($("btnPublish"), async () => {
    try {
      const rec = await api("/api/publish", p);
      currentId = rec.id;
      const okN = rec.results.filter(r => r.ok).length;
      if (rec.draft_deleted) {
        draftDirty = false;
        setActiveDraft(null);
        refreshDraftCount();
      }
      toast(okN === rec.results.length
        ? t(rec.draft_deleted ? "已提交，等待构建；草稿已自动移出" : "已提交，等待构建")
        : t("{n} 个失败，见发布结果", { n: rec.results.length - okN }), okN === rec.results.length ? "" : "err");
      await refresh(true);
    } catch (e) { toast(e.message, "err"); }
  });
}
$("btnPublish").onclick = () => publish(false);
$("btnPublishFromPreview").onclick = () => { $("dlgPreview").close(); publish(true); };

/* ---------- 发布结果（自动轮询 Actions 状态） ---------- */
const RUN_LABELS = { failure: "部署失败", cancelled: "已取消", timed_out: "构建超时", skipped: "已跳过" };
function runBadge(r) {
  if (r.conclusion === "success") return `<span class="badge ok"><span class="dot"></span>${t("已部署")}</span>`;
  if (r.conclusion) return `<span class="badge err"><span class="dot"></span>${esc(t(RUN_LABELS[r.conclusion] || r.conclusion))}</span>`;
  return `<span class="badge run"><span class="dot"></span>${t(r.status === "queued" ? "排队中" : "构建中")}</span>`;
}
const blogName = id => blogs.find(b => b.id === id)?.name || id;
const hasRunFail = r => r.ok && (r.runs || []).some(x => x.conclusion && x.conclusion !== "success");

function resultRows(rec) {
  return rec.results.map(r => {
    const failedRuns = (r.runs || []).filter(x => x.conclusion && x.conclusion !== "success");
    return `
    <div class="row"><div class="r-main">
      <div class="r-title">${esc(blogName(r.blog_id))}
        ${r.ok ? `<span class="badge ok">${t("已提交")}</span>` : `<span class="badge err">${t("失败")}</span>`}
        ${r.ok ? (r.runs?.length ? r.runs.map(runBadge).join("") : `<span class="badge">${t("Actions 未开始")}</span>`) : ""}</div>
      <div class="r-sub mono">${esc(r.path)}</div>
      ${r.ok ? `<div class="r-links"><a href="${esc(r.commit_url)}" target="_blank" rel="noopener">${icon("external")}${t("提交 {sha}", { sha: esc(r.commit_sha.slice(0, 7)) })}</a>
        ${r.runs?.map(x => `<a href="${esc(x.job_url || x.url)}" target="_blank" rel="noopener">${icon("external")}${esc(x.name)}</a>`).join("") || ""}
        ${r.post_url ? `<a href="${esc(r.post_url)}" target="_blank" rel="noopener">${icon("external")}${t("文章")}</a>` : ""}</div>` : ""}
      ${r.error ? `<div class="r-err">${esc(t(r.error))}</div>` : ""}
      ${r.runs_error ? `<div class="r-err">${esc(t(r.runs_error))}</div>` : ""}
      ${failedRuns.map(x => `
        <div class="r-err">${x.failed_steps?.length
          ? esc(t("失败步骤：{steps}", { steps: x.failed_steps.join(t("、")) }))
          : esc(t("构建部署失败，点上方 {name} 链接查看完整日志", { name: x.name }))}</div>
        ${x.error_summary ? `<pre class="r-log">${esc(x.error_summary)}</pre>` : ""}`).join("")}
    </div></div>`;
  }).join("");
}

let pollTimer = 0, pollLeft = 0, notifiedPublishId = null;
const pending = rec => rec.results.some(r => r.ok && !r.runs_error && (!r.runs?.length || r.runs.some(x => !x.conclusion)));
function stopPolling() { clearTimeout(pollTimer); pollTimer = 0; $("liveBadge").classList.add("hidden"); }

function renderResultAlert(rec, stillPending) {
  const box = $("resultAlert");
  const bad = rec.results.filter(r => !r.ok || hasRunFail(r));
  if (bad.length) {
    const names = bad.map(r => blogName(r.blog_id)).join(t("、"));
    box.className = "result-alert err";
    box.textContent = t("部署失败：{names}（共 {n} 个博客未上线，见下方失败原因）", { names, n: bad.length });
    return;
  }
  if (!stillPending && rec.results.length && rec.results.every(r => r.ok && !r.runs_error && r.runs?.length && r.runs.every(x => x.conclusion === "success"))) {
    box.className = "result-alert ok";
    box.textContent = t("全部博客已部署上线");
    return;
  }
  box.className = "result-alert hidden";
  box.textContent = "";
}

async function refresh(scroll = false) {
  if (!currentId) return;
  const wasPolling = !!pollTimer || scroll;
  const rec = await api(`/api/status/${currentId}`);
  const stillPending = pending(rec);
  $("resultSub").textContent = `#${rec.id} · ${rec.post.title}`;
  $("resultBody").innerHTML = resultRows(rec);
  renderResultAlert(rec, stillPending);
  $("result").classList.remove("hidden");
  if (scroll) {
    notifiedPublishId = null;
    if (location.hash.slice(1) !== "write") location.hash = "write";
    $("result").scrollIntoView({ behavior: "smooth", block: "start" });
    pollLeft = 40;  // 约 5 分钟
  }
  stopPolling();
  if (stillPending && pollLeft-- > 0) {
    $("liveBadge").classList.remove("hidden");
    const id = currentId;
    pollTimer = setTimeout(() => { if (id === currentId) refresh().catch(stopPolling); }, 8000);
  } else if (!stillPending && wasPolling && notifiedPublishId !== rec.id) {
    notifiedPublishId = rec.id;
    const bad = rec.results.filter(r => !r.ok || hasRunFail(r));
    if (bad.length) {
      toast(t("{names} 部署失败，请查看下方失败原因", { names: bad.map(r => blogName(r.blog_id)).join(t("、")) }), "err", 8000);
    } else if (rec.results.length && rec.results.every(r => r.ok && !r.runs_error)) {
      toast(t("全部博客已部署上线"));
    }
  }
}
$("btnRefresh").onclick = () => busy($("btnRefresh"), () => { pollLeft = Math.max(pollLeft, 10); return refresh().catch(e => toast(e.message, "err")); });
$("btnCloseResult").onclick = () => { $("result").classList.add("hidden"); stopPolling(); };

/* ---------- 历史 ---------- */
async function loadHistory() {
  try { records = await api("/api/history"); } catch (e) { return toast(e.message, "err"); }
  renderHistory();
}

function renderHistory() {
  const q = $("histSearch").value.trim().toLowerCase();
  const items = records.filter(h => !q || h.post.title.toLowerCase().includes(q) || h.post.slug.includes(q));
  $("historyBody").innerHTML = items.length ? items.map(h => {
    const failed = h.results.filter(r => !r.ok).map(r => r.blog_id);
    const done = new Set(h.results.map(r => r.blog_id));
    const missing = blogs.map(b => b.id).filter(id => !done.has(id));
    return `<div class="row"><div class="r-main">
        <div class="r-title">${esc(h.post.title)}</div>
        <div class="r-sub">#${h.id} · ${esc(h.created_at.replace("T", " ").slice(0, 16))} · <span class="mono">${esc(h.post.slug)}</span></div>
        <div class="pills">${h.results.map(r => `<span class="badge ${r.ok ? "ok" : "err"}">${esc(blogName(r.blog_id))} ${r.ok ? "✓" : "✗"}</span>`).join("")}</div>
      </div><div class="r-actions">
        ${failed.length ? `<button class="btn secondary sm" data-act="retry" data-id="${h.id}" data-blogs="${esc(failed.join(","))}">${t("重发失败的")}</button>` : ""}
        ${missing.length ? `<button class="btn secondary sm" data-act="retry" data-id="${h.id}" data-blogs="${esc(missing.join(","))}">${t("补发 {n} 个", { n: missing.length })}</button>` : ""}
        <button class="btn ghost sm" data-act="load" data-id="${h.id}">${t("载入编辑")}</button>
        <button class="btn ghost sm" data-act="status" data-id="${h.id}">${t("查看状态")}</button>
      </div></div>`;
  }).join("") : `<div class="empty-row">${t(q ? "没有匹配的记录" : "还没有发布记录")}</div>`;
  $("historyBody").querySelectorAll("button").forEach(b => b.onclick = () => historyAction(b));
}
$("histSearch").addEventListener("input", renderHistory);

async function historyAction(b) {
  const h = records.find(x => x.id === +b.dataset.id);
  if (b.dataset.act === "load") {
    if (hasUnsavedChanges()) {
      const { ok } = await confirmDialog({ title: t("载入「{title}」？", { title: h.post.title }), text: t("会替换编辑器里当前未保存的内容。"), ok: t("载入") });
      if (!ok) return;
    }
    const p = h.post, j = a => (a || []).join(", ");
    setActiveDraft(null);
    const [bid, path] = Object.entries(p._paths || {})[0] || [];
    setEditing(bid ? { blog_id: bid, path } : null);
    fillAll({ ...p, date: p.date ? String(p.date).slice(0, 16) : "", tags: j(p.tags), categories: j(p.categories), keywords: j(p.keywords) }, false);
    location.hash = "write"; toast(t(bid ? "已载入，发布会写回原文件" : "已载入，修改后可重新发布（同 slug 需打开覆盖）"));
    return;
  }
  currentId = h.id;
  if (b.dataset.act === "retry") {
    const ids = b.dataset.blogs.split(",");
    const { ok, overwrite } = await confirmDialog({ title: t("发布到 {names}？", { names: ids.map(blogName).join(t("、")) }), text: t("用当时保存的文章内容重新生成并提交。"), ok: t("发布"), overwrite: false });
    if (!ok) return;
    try { await busy(b, () => api(`/api/publish/${currentId}/retry`, { blog_ids: ids, overwrite })); }
    catch (e) { return toast(e.message, "err"); }
  }
  refresh(true).catch(e => toast(e.message, "err"));
}

/* ---------- 草稿箱 ---------- */
async function loadDrafts() {
  $("draftBody").innerHTML = `<div class="empty-row">${t("正在读取草稿箱…")}</div>`; $("draftListCount").textContent = "";
  try { draftsList = await api("/api/drafts"); }
  catch (e) { $("draftBody").innerHTML = `<div class="empty-row">${esc(e.message)}</div>`; return; }
  setDraftCount(draftsList.length);
  renderDrafts();
}

function renderDrafts() {
  const q = $("draftSearch").value.trim().toLowerCase();
  const items = draftsList.filter(d => {
    if (!q) return true;
    const p = d.data || {};
    return [p.title, p.slug, p.body, ...(p.tags || []), ...(p.categories || [])]
      .some(x => String(x || "").toLowerCase().includes(q));
  });
  $("draftListCount").textContent = draftsList.length
    ? t("{shown} / {total} 篇草稿", { shown: items.length, total: draftsList.length }) : "";
  $("draftBody").innerHTML = items.length ? items.map(d => {
    const p = d.data || {};
    const title = p.title || t("（未命名草稿）");
    const chars = (p.body || "").replace(/\s/g, "").length;
    const excerpt = (p.body || "").replace(/\s+/g, " ").trim().slice(0, 120);
    const when = (d.updated_at || "").replace("T", " ").slice(0, 16);
    const targetPills = (p.blog_ids || []).filter(id => blogs.some(b => b.id === id))
      .map(id => `<span class="badge">${esc(blogName(id))}</span>`).join("");
    return `<div class="row" data-id="${d.id}"><div class="r-main">
        <div class="r-title">${esc(title)}${activeDraft?.id === d.id ? `<span class="badge run">${t("编辑中")}</span>` : ""}${p.editing ? `<span class="badge">${t("编辑已发布文章")}</span>` : ""}</div>
        <div class="r-sub">#${d.id} · ${t("更新于 {time}", { time: esc(when) })} · ${t("{n} 字", { n: chars })}${p.slug ? ` · <span class="mono">${esc(p.slug)}</span>` : ""}</div>
        ${excerpt ? `<div class="draft-excerpt">${esc(excerpt)}</div>` : ""}
        ${targetPills ? `<div class="pills">${targetPills}</div>` : ""}
      </div><div class="r-actions">
        <button class="btn secondary sm" data-act="continue">${t("继续编辑")}</button>
        <button class="btn danger-ghost sm" data-act="delete">${t("删除")}</button>
      </div></div>`;
  }).join("") : `<div class="empty-row">${t(q ? "没有匹配的草稿" : "草稿箱还是空的")}</div>`;
  $("draftBody").querySelectorAll("button").forEach(b => b.onclick = () => draftAction(b, +b.closest(".row").dataset.id));
}
$("draftSearch").addEventListener("input", renderDrafts);
$("btnDraftRefresh").onclick = () => busy($("btnDraftRefresh"), () => loadDrafts());
$("btnDraftNew").onclick = async () => {
  if (hasUnsavedChanges()) {
    const { ok } = await confirmDialog({ title: t("新建草稿？"), text: t("写作页里当前未保存的内容会被清空。"), ok: t("清空"), danger: true });
    if (!ok) return;
  }
  setActiveDraft(null);
  setEditing(null);
  fillAll({ date: localNow() }, false);
  location.hash = "write";
  $("body").focus();
};

async function draftAction(btn, id) {
  const d = draftsList.find(x => x.id === id);
  if (!d) return;
  if (btn.dataset.act === "continue") {
    if (hasUnsavedChanges() && activeDraft?.id !== d.id) {
      const { ok } = await confirmDialog({
        title: t("载入草稿「{title}」？", { title: d.data?.title || `#${d.id}` }),
        text: t("会替换写作页里当前未保存的内容。"), ok: t("载入"),
      });
      if (!ok) return;
    }
    const p = d.data || {}, j = a => (a || []).join(", ");
    setEditing(p.editing || null);
    if (Array.isArray(p.blog_ids) && p.blog_ids.length) {
      const wanted = new Set(p.blog_ids);
      document.querySelectorAll("#targets input").forEach(i => i.checked = wanted.has(i.value));
    }
    setActiveDraft({ id: d.id, updated_at: d.updated_at });
    fillAll({ ...p, date: p.date ? String(p.date).slice(0, 16) : localNow(), tags: j(p.tags), categories: j(p.categories), keywords: j(p.keywords) }, false);
    setActiveDraft({ id: d.id, updated_at: d.updated_at });
    location.hash = "write";
    toast(t("已载入草稿 #{id}", { id: d.id }));
    return;
  }
  const { ok } = await confirmDialog({
    title: t("删除这条草稿？"), danger: true, ok: t("删除"),
    text: t("「{title}」会从服务器草稿箱永久删除。", { title: d.data?.title || `#${d.id}` }),
  });
  if (!ok) return;
  await busy(btn, async () => {
    try {
      await api(`/api/drafts/${d.id}/delete`, {});
      if (activeDraft?.id === d.id) setActiveDraft(null);
      toast(t("草稿已删除"));
      await loadDrafts();
    } catch (e) { toast(e.message, "err"); }
  });
}

/* ---------- 文章：仓库里已发布的文章 ---------- */
function setEditing(e) {
  editing = e && blogs.some(b => b.id === e.blog_id) ? e : null;
  store.set("pf-editing", editing ? JSON.stringify(editing) : null);
  $("editingBar").classList.toggle("hidden", !editing);
  if (!editing) return;
  $("editingName").textContent = blogName(editing.blog_id);
  $("editingPath").textContent = editing.path;
  document.querySelectorAll("#targets input").forEach(i => i.checked = i.value === editing.blog_id);
  $("overwrite").checked = true;
}
$("btnStopEditing").onclick = () => { setEditing(null); toast(t("已取消关联，之后发布当作新文章")); };

async function loadArticles(force = false) {
  if (!blogs.length) { $("artBody").innerHTML = `<div class="empty-row">${t("还没有博客，先去「设置」添加")}</div>`; return; }
  const sel = $("artBlog");
  if (!sel.options.length || force) {
    const cur = sel.value || store.get("pf-art-blog");
    sel.innerHTML = blogs.map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join("");
    if (blogs.some(b => b.id === cur)) sel.value = cur;
  }
  $("artBody").innerHTML = `<div class="empty-row">${t("正在读取仓库…")}</div>`; $("artCount").textContent = "";
  try { articles = await api(`/api/blogs/${encodeURIComponent(sel.value)}/articles`); }
  catch (e) { $("artBody").innerHTML = `<div class="empty-row">${esc(e.message)}</div>`; return; }
  renderArticles();
}

function renderArticles() {
  const q = $("artSearch").value.trim().toLowerCase();
  const items = articles.filter(a => !q || a.path.toLowerCase().includes(q));
  $("artCount").textContent = t("{shown} / {total} 篇", { shown: items.length, total: articles.length });
  $("artBody").innerHTML = items.length ? items.map(a => `
    <div class="row" data-path="${esc(a.path)}"><div class="r-main">
      <div class="r-title">${esc(a.slug)}${a.dir ? ` <span class="tag">${esc(a.dir)}</span>` : ""}</div>
      <div class="r-sub mono">${esc(a.path)}</div>
    </div><div class="r-actions">
      ${a.url ? `<a class="btn ghost sm" href="${esc(a.url)}" target="_blank" rel="noopener">${icon("external")}${t("查看")}</a>` : ""}
      <button class="btn secondary sm" data-act="edit">${t("编辑")}</button>
      <button class="btn danger-ghost sm" data-act="delete">${t("删除")}</button>
    </div></div>`).join("") : `<div class="empty-row">${t(q ? "没有匹配的文章" : "这个博客的文章目录里还没有文章")}</div>`;
  $("artBody").querySelectorAll("button").forEach(b => b.onclick = () => articleAction(b, b.closest(".row").dataset.path));
}
$("artBlog").onchange = () => { store.set("pf-art-blog", $("artBlog").value); loadArticles(); };
$("artSearch").addEventListener("input", renderArticles);
$("btnArtRefresh").onclick = () => busy($("btnArtRefresh"), () => loadArticles());

async function articleAction(btn, path) {
  const blogId = $("artBlog").value;
  if (btn.dataset.act === "edit") {
    if (hasUnsavedChanges()) {
      const { ok } = await confirmDialog({ title: t("载入这篇文章？"), text: t("会替换写作页里当前未保存的内容。"), ok: t("载入") });
      if (!ok) return;
    }
    await busy(btn, async () => {
      try {
        const { post } = await api(`/api/blogs/${encodeURIComponent(blogId)}/articles/file?path=${encodeURIComponent(path)}`);
        const j = a => (a || []).join(", ");
        setActiveDraft(null);
        setEditing({ blog_id: blogId, path });
        fillAll({ ...post, date: post.date ? String(post.date).slice(0, 16) : "", tags: j(post.tags), categories: j(post.categories), keywords: j(post.keywords) }, false);
        location.hash = "write";
        toast(t("已载入，改完点发布会写回原文件"));
      } catch (e) { toast(e.message, "err"); }
    });
    return;
  }
  const { ok } = await confirmDialog({
    title: t("删除这篇文章？"), danger: true, ok: t("删除"),
    text: t("将从「{blog}」仓库删除 {path}，并登记到放行名单；约 2 分钟后线上页面消失。已被搜索引擎收录的链接会变成 404，能改就尽量别删。", { blog: blogName(blogId), path }),
  });
  if (!ok) return;
  await busy(btn, async () => {
    try {
      await api(`/api/blogs/${encodeURIComponent(blogId)}/articles/delete`, { path });
      if (editing && editing.blog_id === blogId && editing.path === path) setEditing(null);
      toast(t("已删除，约 2 分钟后从线上消失"));
      await loadArticles();
    } catch (e) { toast(e.message, "err"); }
  });
}

/* ---------- 设置 ---------- */
const adapterLabel = name => t(adapters.find(a => a.name === name)?.label || name);
const mcpSnippet = token => JSON.stringify({
  mcpServers: { postflow: { url: `${location.origin}/mcp`, headers: { Authorization: `Bearer ${token}` } } },
}, null, 2);

async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); }
  catch { toast(t("复制失败，请手动全选复制"), "err"); }
}

async function loadConfig() {
  let cfg;
  try { cfg = await api("/api/config"); } catch (e) { return toast(e.message, "err"); }
  adapters = cfg.adapters;
  for (const key of ["github_token", "anthropic_api_key"]) {
    const s = cfg.secrets[key], el = $(`st_${key}`);
    el.className = `badge ${s.set ? "ok" : "warn"}`;
    el.textContent = s.set ? t("已设置 {hint}", { hint: t(s.hint) }) + (s.source === "env" ? t(" · 环境变量") : "") : t("未设置");
    document.querySelector(`[data-clear="${key}"]`).classList.toggle("hidden", s.source !== "page");
  }
  const mt = cfg.secrets.mcp_token || { set: false, hint: "", source: "" };
  $("mcpUrl").textContent = `${location.origin}/mcp`;
  $("mcpExample").textContent = mcpSnippet("<YOUR_MCP_TOKEN>");
  $("mcpState").className = `badge ${mt.set ? "ok" : "warn"}`;
  $("mcpState").textContent = t(mt.set ? "已启用" : "未配置");
  $("st_mcp_token").className = `badge ${mt.set ? "ok" : "warn"}`;
  $("st_mcp_token").textContent = mt.set ? t("已设置 {hint}", { hint: t(mt.hint) }) + (mt.source === "env" ? t(" · 环境变量") : "") : t("未设置");
  $("btnGenMcp").textContent = t(mt.set ? "重新生成" : "生成 Token");
  $("btnGenMcp").dataset.hasToken = mt.set ? "1" : "";
  $("btnClearMcp").classList.toggle("hidden", mt.source !== "page");
  $("model").value = cfg.secrets.anthropic_model;
  $("aiProvider").innerHTML = Object.entries(cfg.ai_providers).map(([k, v]) => `<option value="${esc(k)}">${esc(t(v))}</option>`).join("");
  $("aiProvider").value = cfg.secrets.ai_provider; $("aiBaseUrl").value = cfg.secrets.ai_base_url || "";
  aiFormHints(); $("aiTestMsg").textContent = "";
  const ak = cfg.secrets.anthropic_api_key;
  $("aiState").className = `badge ${ak.set ? "ok" : "warn"}`;
  $("aiState").textContent = t(ak.set ? (cfg.secrets.ai_base_url ? "中转站" : (cfg.secrets.ai_provider === "anthropic" ? "官方" : "已配置")) : "未配置");
  $("blogList").innerHTML = cfg.blogs.length ? cfg.blogs.map(b => `
    <div class="row" data-id="${esc(b.id)}"><div class="r-main">
      <div class="r-title">${esc(b.name)} <span class="tag">${esc(b.id)}</span>${b.token_set ? `<span class="badge" title="${t("这个博客用自己的 GitHub Token")}">${t("专用 Token {hint}", { hint: esc(t(b.token_hint)) })}</span>` : ""}<span class="badge" data-check></span></div>
      <div class="r-sub">${esc(adapterLabel(b.adapter))}</div>
      <div class="r-sub mono">${esc(b.repo)}@${esc(b.branch)} → ${esc(b.posts_dir)}/${esc(b.filename)}</div>
    </div><div class="r-actions">
      <button class="btn ghost sm" data-act="check">${t("检查连接")}</button>
      <button class="btn ghost sm" data-act="edit">${t("编辑")}</button>
      <button class="btn danger-ghost sm" data-act="delete">${t("删除")}</button>
    </div></div>`).join("") : `<div class="empty-row">${t("还没有博客，点右上角「添加博客」")}</div>`;
  $("blogList").querySelectorAll("button").forEach(btn => btn.onclick = () => blogAction(btn, cfg.blogs.find(b => b.id === btn.closest(".row").dataset.id)));
}

async function blogAction(btn, blog) {
  if (btn.dataset.act === "edit") return openBlogForm(blog);
  if (btn.dataset.act === "delete") {
    const { ok } = await confirmDialog({ title: t("删除「{name}」？", { name: blog.name }), text: t("只删除这里的配置，不会动 GitHub 仓库；历史记录保留。"), ok: t("删除"), danger: true });
    if (!ok) return;
    try { await api(`/api/config/blogs/${encodeURIComponent(blog.id)}/delete`, {}); toast(t("已删除")); await afterBlogsChanged(); }
    catch (e) { toast(e.message, "err"); }
    return;
  }
  const badge = btn.closest(".row").querySelector("[data-check]");
  await busy(btn, async () => {
    try {
      const r = await api(`/api/config/blogs/${encodeURIComponent(blog.id)}/check`, {});
      badge.className = `badge ${r.ok ? "ok" : "err"}`;
      badge.textContent = t(r.ok ? "连接正常" : "有问题");
      if (!r.ok) toast(r.problems.map(x => t(x)).join(t("；")), "err");
    } catch (e) { toast(e.message, "err"); }
  });
}

async function afterBlogsChanged() {
  blogs = (await api("/api/me")).blogs;
  renderTargets();
  await loadConfig();
}

function openBlogForm(blog) {
  editingBlog = blog || null;
  $("blogFormTitle").textContent = blog ? t("编辑「{name}」", { name: blog.name }) : t("添加博客");
  $("f_adapter").innerHTML = adapters.map(a => `<option value="${esc(a.name)}">${esc(t(a.label))}</option>`).join("");
  const b = blog || { id: "", name: "", repo: "", branch: "main", adapter: "classic-hexo", post_url: "",
                      category_dirs_yaml: "", default_category_dir: "", options_yaml: "" };
  const preset = adapters.find(a => a.name === b.adapter) || adapters[0];
  for (const k of ["id", "name", "repo", "branch", "post_url", "default_category_dir"]) $(`f_${k}`).value = b[k] || "";
  $("f_adapter").value = b.adapter;
  $("f_posts_dir").value = b.posts_dir || preset?.posts_dir || "";
  $("f_filename").value = b.filename || preset?.filename || "{slug}.md";
  $("f_category_dirs").value = b.category_dirs_yaml || "";
  $("f_options").value = b.options_yaml || "";
  $("f_id").disabled = !!blog;
  $("f_token").value = ""; clearBlogToken = false;
  setTokenState(!!b.token_set, b.token_hint);
  $("blogMsg").textContent = "";
  $("dlgBlog").querySelector(".adv").open = !!(b.post_url || b.category_dirs_yaml || b.options_yaml);
  $("f_adapter").dataset.prev = b.adapter;
  $("dlgBlog").showModal();
  (blog ? $("f_name") : $("f_adapter")).focus();
}

$("f_adapter").onchange = () => {
  // 只替换还是上一个预设默认值的目录/文件名，手改过的不动
  const prev = adapters.find(a => a.name === $("f_adapter").dataset.prev), next = adapters.find(a => a.name === $("f_adapter").value);
  for (const k of ["posts_dir", "filename"]) if (!$(`f_${k}`).value || $(`f_${k}`).value === prev?.[k]) $(`f_${k}`).value = next[k];
  $("f_adapter").dataset.prev = next.name;
};

let clearBlogToken = false;
function setTokenState(set, hint = "") {
  $("f_token_state").className = `badge ${set ? "ok" : ""}`;
  $("f_token_state").textContent = set ? t("已设置 {hint}", { hint: t(hint) }) : "";
  $("btnClearBlogToken").classList.toggle("hidden", !set);
}
$("btnClearBlogToken").onclick = () => { clearBlogToken = true; $("f_token").value = ""; setTokenState(false); toast(t("保存后改用全局 Token")); };

$("btnNewBlog").onclick = () => openBlogForm(null);

$("blogForm").onsubmit = e => {
  e.preventDefault();
  const data = {};
  for (const k of ["id", "name", "repo", "branch", "posts_dir", "filename", "adapter", "post_url", "default_category_dir"]) data[k] = $(`f_${k}`).value.trim();
  data.category_dirs_yaml = $("f_category_dirs").value; data.options_yaml = $("f_options").value;
  if ($("f_token").value.trim()) data.token = $("f_token").value.trim();
  else if (clearBlogToken) data.token = "";
  busy($("btnSaveBlog"), async () => {
    try {
      await api(editingBlog ? `/api/config/blogs/${encodeURIComponent(editingBlog.id)}` : "/api/config/blogs", data);
      $("dlgBlog").close(); toast(t("已保存")); await afterBlogsChanged();
    } catch (err) { $("blogMsg").textContent = err.message; }
  });
};

$("btnSaveGithub").onclick = () => {
  if (!$("ghToken").value.trim()) return toast(t("先填 Token"), "err");
  busy($("btnSaveGithub"), async () => {
    try { await api("/api/config/secrets", { github_token: $("ghToken").value.trim() }); $("ghToken").value = ""; toast(t("已保存")); await loadConfig(); }
    catch (e) { toast(e.message, "err"); }
  });
};

/* AI 接口：两种格式的地址、模型提示不同 */
const AI_HINTS = {
  anthropic: { base: "留空 = 官方 api.anthropic.com；中转站填它给的地址", placeholder: "https://api.anthropic.com",
               models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] },
  openai: { base: "必填，一般到 /v1，如 https://api.deepseek.com/v1", placeholder: "https://api.deepseek.com/v1",
            models: ["deepseek-chat", "kimi-k2", "qwen-plus", "gpt-5"] },
};
function aiFormHints() {
  const h = AI_HINTS[$("aiProvider").value] || AI_HINTS.anthropic;
  $("aiBaseHint").textContent = t(h.base); $("aiBaseUrl").placeholder = h.placeholder;
  $("modelList").innerHTML = h.models.map(m => `<option value="${m}">`).join("");
}
$("aiProvider").onchange = () => { aiFormHints(); $("aiTestMsg").textContent = ""; };

function aiForm() {
  const body = { ai_provider: $("aiProvider").value, ai_base_url: $("aiBaseUrl").value.trim(), anthropic_model: $("model").value.trim() };
  if ($("akKey").value.trim()) body.anthropic_api_key = $("akKey").value.trim();
  return body;
}

$("btnTestAI").onclick = () => busy($("btnTestAI"), async () => {
  const f = aiForm(), msg = $("aiTestMsg");
  msg.className = "hint"; msg.textContent = t("正在测试…");
  try {
    const r = await api("/api/config/ai/test", { provider: f.ai_provider, base_url: f.ai_base_url, model: f.anthropic_model, api_key: f.anthropic_api_key || null });
    msg.className = `hint ${r.ok ? "ok-text" : "err"}`;
    msg.textContent = r.ok ? t("✓ 连接正常：{model} 回复「{reply}」，用时 {s} 秒", { model: r.model, reply: r.reply, s: (r.ms / 1000).toFixed(1) }) : `✗ ${t(r.error)}`;
  } catch (e) { msg.className = "hint err"; msg.textContent = `✗ ${e.message}`; }
});

$("btnSaveAI").onclick = () => {
  const f = aiForm();
  if (!f.anthropic_model) return toast(t("先填模型名"), "err");
  busy($("btnSaveAI"), async () => {
    try { await api("/api/config/secrets", f); $("akKey").value = ""; toast(t("已保存")); await loadConfig(); }
    catch (e) { toast(e.message, "err"); }
  });
};

document.querySelectorAll("[data-clear]").forEach(b => b.onclick = async () => {
  const label = b.dataset.clear === "github_token" ? "GitHub Token" : "AI API Key";
  const { ok } = await confirmDialog({ title: t("清除 {label}？", { label }), text: t("清除页面里保存的值；若环境变量里也有，会改用环境变量的。"), ok: t("清除"), danger: true });
  if (!ok) return;
  try { await api("/api/config/secrets", { [b.dataset.clear]: "" }); toast(t("已清除")); await loadConfig(); }
  catch (e) { toast(e.message, "err"); }
});

$("btnCopyMcpUrl").onclick = () => copyText($("mcpUrl").textContent, t("已复制接入地址"));
$("btnCopyMcpToken").onclick = () => copyText($("mcpNewToken").textContent, t("已复制 MCP Token"));
$("btnCopyMcpSnippet").onclick = () => copyText($("mcpNewSnippet").textContent, t("已复制 MCP 配置"));

$("btnGenMcp").onclick = async () => {
  if ($("btnGenMcp").dataset.hasToken) {
    const { ok } = await confirmDialog({
      title: t("重新生成 MCP Token？"),
      text: t("旧 Token 会立即失效，已接入的 AI 客户端需要换新 Token。"),
      ok: t("重新生成"), danger: true,
    });
    if (!ok) return;
  }
  await busy($("btnGenMcp"), async () => {
    try {
      const r = await api("/api/config/mcp/generate", {});
      $("mcpNewToken").textContent = r.token;
      $("mcpNewSnippet").textContent = mcpSnippet(r.token);
      $("mcpNewBox").classList.remove("hidden");
      await loadConfig();
      toast(t("已生成 MCP Token，请及时复制保存"));
    } catch (e) { toast(e.message, "err"); }
  });
};

$("btnClearMcp").onclick = async () => {
  const { ok } = await confirmDialog({
    title: t("清除 MCP Token？"),
    text: t("清除后外部 AI 客户端将无法接入，直到重新生成。"),
    ok: t("清除"), danger: true,
  });
  if (!ok) return;
  try {
    await api("/api/config/mcp/clear", {});
    $("mcpNewBox").classList.add("hidden");
    $("mcpNewToken").textContent = $("mcpNewSnippet").textContent = "";
    await loadConfig();
    toast(t("已清除"));
  } catch (e) { toast(e.message, "err"); }
};

$("btnChangePw").onclick = () => {
  if ($("pwNew").value.length < 8) return toast(t("新密码至少 8 位"), "err");
  busy($("btnChangePw"), async () => {
    try { const r = await api("/api/password", { current: $("pwCur").value, new: $("pwNew").value }); csrf = r.csrf || csrf; $("pwCur").value = $("pwNew").value = ""; toast(t("密码已修改，其他设备需要重新登录")); }
    catch (e) { toast(e.message, "err"); }
  });
};

boot();
