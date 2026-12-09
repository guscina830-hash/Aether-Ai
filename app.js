import { animate, stagger } from "https://cdn.jsdelivr.net/npm/motion@11.11.13/+esm";
import Lenis from "https://cdn.jsdelivr.net/npm/lenis@1.1.18/+esm";

/* ---------- Utilitas ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

const KEYS = { settings: "aether.settings", chat: "aether.chat", pins: "aether.pins" };
const DEFAULTS = {
  endpoint: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
  apiKey: "",
  accent: "blue",
  glow: "on",
  motion: "normal",
};
const MAX_PINS = 12;
const MAX_CONTEXT = 30;
const MAX_HISTORY = 200;
const RIPPLE_SEL = ".btn, .card, .tool-btn, .nav-item, .pin-del";
const SYSTEM_CHAT = "Kamu adalah AETHER AI, asisten pribadi yang membantu, jelas, dan ringkas. Jawab dalam bahasa yang sama dengan pengguna.";

const storage = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
};

/* ---------- State ---------- */
const reduceMq = window.matchMedia("(prefers-reduced-motion: reduce)");
let settings = { ...DEFAULTS, ...storage.get(KEYS.settings, {}) };
let chat = storage.get(KEYS.chat, []);
let pins = storage.get(KEYS.pins, []);
let lenis = null;
let busy = false;
let activeTool = null;

const motionOn = () => settings.motion !== "off" && !reduceMq.matches;

/* ---------- Elemen ---------- */
const navItems = $$(".nav-item");
const indicator = $(".pill-indicator");
const log = $("#chatLog");
const chatInput = $("#chatInput");
const sendBtn = $("#sendBtn");
const pinList = $("#pinList");
const pinInput = $("#pinInput");
const pinAdd = $("#pinAdd");
const pinCount = $("#pinCount");
const pinEmpty = $("#pinEmpty");
const form = $("#settingsForm");

/* ---------- Feedback global ---------- */
function toast(message, type = "info") {
  const node = el("div", `toast ${type}`, message);
  $("#toasts").appendChild(node);
  setTimeout(() => node.classList.add("out"), 2600);
  setTimeout(() => node.remove(), 3000);
}

window.addEventListener("error", (e) => {
  console.error(e.error || e.message);
  toast("Terjadi kesalahan. Periksa koneksi lalu coba lagi.", "warn");
});
window.addEventListener("unhandledrejection", (e) => {
  console.error(e.reason);
  toast("Operasi gagal. Coba lagi.", "warn");
});

/* ---------- Animasi (Motion + Lenis) ---------- */
function enter(nodes, { y = 18 } = {}) {
  const list = [...nodes];
  if (!list.length || !motionOn()) return;
  const minimal = settings.motion === "minimal";
  animate(
    list,
    { opacity: [0, 1], y: [minimal ? 0 : y, 0] },
    {
      duration: 0.55,
      delay: stagger(minimal ? 0 : 0.07),
      ease: [0.22, 1, 0.36, 1],
    }
  );
}

function applyTheme(s = settings) {
  const root = document.documentElement;
  root.dataset.accent = s.accent;
  root.dataset.glow = s.glow;
  root.dataset.motion = s.motion;
}

function initSmoothScroll() {
  lenis = new Lenis({ duration: 1.1, smoothWheel: true });
  const frame = (time) => {
    lenis.raf(time);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  applyMotionSettings();
}

function applyMotionSettings() {
  if (!lenis) return;
  if (motionOn() && settings.motion === "normal") lenis.start();
  else lenis.stop();
}

// Ripple / press feedback
document.addEventListener(
  "pointerdown",
  (e) => {
    const target = e.target.closest(RIPPLE_SEL);
    if (!target || target.disabled || !motionOn()) return;
    const rect = target.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height) * 2;
    const wave = el("span", "ripple-wave");
    wave.style.width = wave.style.height = `${size}px`;
    wave.style.left = `${e.clientX - rect.left - size / 2}px`;
    wave.style.top = `${e.clientY - rect.top - size / 2}px`;
    target.appendChild(wave);
    wave.addEventListener("animationend", () => wave.remove());
  },
  { passive: true }
);

/* ---------- Navigasi ---------- */
function currentView() {
  return $(".view.active")?.dataset.view || "home";
}

function moveIndicator(name) {
  const btn = navItems.find((b) => b.dataset.nav === name);
  if (!btn) return;
  indicator.style.width = `${btn.offsetWidth}px`;
  indicator.style.transform = `translateX(${btn.offsetLeft}px)`;
}

function showView(name) {
  $$(".view").forEach((v) => v.classList.toggle("active", v.dataset.view === name));
  navItems.forEach((b) => {
    const on = b.dataset.nav === name;
    b.classList.toggle("active", on);
    b.setAttribute("aria-current", on ? "page" : "false");
  });
  moveIndicator(name);
  enter($$("[data-anim]", $(`#view-${name}`)));
  if (name === "chat") scrollChat(false);
  window.scrollTo({ top: 0, behavior: "auto" });
}

/* ---------- Status ---------- */
function refreshStatus() {
  const chip = $("#statusChip");
  const offline = !navigator.onLine;
  chip.className = `status-chip ${offline ? "err" : settings.apiKey ? "ok" : ""}`;
  $("#statusText").textContent = offline ? "Offline" : settings.apiKey ? "API siap" : "Belum terhubung";
}

function renderHome() {
  $("#statUser").textContent = chat.filter((m) => m.role === "user").length;
  $("#statPins").textContent = `${pins.length}/${MAX_PINS}`;
  $("#heroStatus").textContent = settings.apiKey
    ? "API terhubung. Siap digunakan."
    : "Hubungkan API AI di Settings untuk mulai.";
}

/* ---------- Pemanggilan API (format OpenAI Chat Completions) ---------- */
async function callAI(messages, temperature = 0.7) {
  const { endpoint, model, apiKey } = settings;
  if (!apiKey) throw new Error("API key belum diisi. Buka Settings lalu isi API key.");
  if (!navigator.onLine) throw new Error("Tidak ada koneksi internet.");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch(`${endpoint}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, messages, temperature }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const detail = data?.error?.message || data?.message || `HTTP ${res.status}`;
      throw new Error(`API menolak permintaan: ${detail}`);
    }
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("Respons API kosong atau formatnya tidak dikenali.");
    }
    return content.trim();
  } catch (err) {
    if (err.name === "AbortError") throw new Error("Permintaan melewati 60 detik dan dibatalkan.");
    if (err instanceof TypeError) {
      throw new Error("Gagal terhubung ke endpoint. Periksa URL, koneksi, atau pengaturan CORS API.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/* ---------- AI Chat ---------- */
function saveChat() {
  chat = chat.slice(-MAX_HISTORY);
  if (!storage.set(KEYS.chat, chat)) toast("Riwayat tidak bisa disimpan (penyimpanan penuh).", "warn");
}

function addBubble(role, text) {
  const node = el("div", `msg ${role}`, text);
  log.appendChild(node);
  return node;
}

function scrollChat(smooth = true) {
  log.scrollTo({ top: log.scrollHeight, behavior: smooth && motionOn() ? "smooth" : "auto" });
}

function renderChat() {
  log.replaceChildren();
  if (!chat.length) {
    log.appendChild(el("div", "chat-empty", "Belum ada percakapan. Tulis pesan pertama Anda di bawah."));
    return;
  }
  chat.forEach((m) => addBubble(m.role === "user" ? "user" : "ai", m.content));
  scrollChat(false);
}

function autoResize() {
  chatInput.style.height = "auto";
  chatInput.style.height = `${Math.min(chatInput.scrollHeight, 120)}px`;
}

async function sendMessage() {
  const text = chatInput.value.trim();
  if (!text || busy) return;
  busy = true;
  sendBtn.disabled = true;
  chatInput.value = "";
  autoResize();

  chat.push({ role: "user", content: text });
  saveChat();
  log.querySelector(".chat-empty")?.remove();
  addBubble("user", text);

  const typing = el("div", "msg ai typing");
  typing.append(el("div", "skeleton w80"), el("div", "skeleton w60"));
  log.appendChild(typing);
  scrollChat(true);

  try {
    const context = chat.slice(-MAX_CONTEXT).map(({ role, content }) => ({ role, content }));
    const reply = await callAI([{ role: "system", content: SYSTEM_CHAT }, ...context]);
    chat.push({ role: "assistant", content: reply });
    saveChat();
    typing.remove();
    addBubble("ai", reply);
  } catch (err) {
    typing.remove();
    addBubble("error", `⚠ ${err.message}`);
  } finally {
    busy = false;
    sendBtn.disabled = false;
    renderHome();
    scrollChat(true);
    chatInput.focus();
  }
}

function clearChat() {
  chat = [];
  storage.set(KEYS.chat, chat);
  renderChat();
  renderHome();
  toast("Percakapan dihapus.", "ok");
}

/* ---------- Konfirmasi dua ketukan (tanpa dialog browser) ---------- */
function twoTap(button, label, onConfirm) {
  let armed = null;
  button.addEventListener("click", () => {
    if (!armed) {
      button.textContent = "Ketuk lagi untuk konfirmasi";
      armed = setTimeout(() => {
        armed = null;
        button.textContent = label;
      }, 3000);
      return;
    }
    clearTimeout(armed);
    armed = null;
    button.textContent = label;
    onConfirm();
  });
}

/* ---------- AI Tools ---------- */
const TOOLS = {
  summarize: {
    icon: "🧾",
    name: "AI Summarizer",
    desc: "Ringkas teks panjang menjadi poin-poin inti.",
    inLabel: "Teks yang akan diringkas",
    inPh: "Tempel teks panjang di sini…",
    system: () =>
      "Kamu adalah peringkas profesional. Ringkas teks dari pengguna menjadi maksimal 7 poin inti dalam bahasa yang sama dengan teks asli. Jangan menambahkan informasi di luar teks.",
  },
  translate: {
    icon: "🌐",
    name: "AI Translator",
    desc: "Terjemahkan teks sambil menjaga makna dan nada.",
    inLabel: "Teks sumber",
    inPh: "Tulis teks yang ingin diterjemahkan…",
    optLabel: "Bahasa target",
    optPh: "contoh: Inggris",
    optDefault: "Inggris",
    system: (o) =>
      `Terjemahkan teks dari pengguna ke bahasa ${o}. Jaga makna dan nada. Keluarkan hanya hasil terjemahan tanpa penjelasan.`,
  },
  ideas: {
    icon: "💡",
    name: "AI Idea Generator",
    desc: "Hasilkan 10 ide konkret yang bisa langsung dieksekusi.",
    inLabel: "Topik atau masalah",
    inPh: "contoh: aplikasi produktivitas untuk mahasiswa",
    optLabel: "Konteks tambahan (opsional)",
    optPh: "contoh: budget terbatas, target remaja",
    optDefault: "",
    system: (o) =>
      `Buat 10 ide kreatif dan konkret untuk topik dari pengguna dalam bahasa Indonesia. Format daftar bernomor, tiap ide satu kalimat penjelas singkat.${o ? ` Konteks tambahan: ${o}.` : ""}`,
  },
  improve: {
    icon: "✍️",
    name: "AI Text Improver",
    desc: "Perbaiki tata bahasa, ejaan, dan kejelasan tulisan.",
    inLabel: "Teks yang akan diperbaiki",
    inPh: "Tempel tulisan Anda…",
    optLabel: "Gaya tulisan",
    optPh: "formal, santai, profesional, ringkas",
    optDefault: "profesional",
    system: (o) =>
      `Perbaiki tata bahasa, ejaan, dan kejelasan teks dari pengguna dengan gaya ${o}. Pertahankan makna asli. Keluarkan teks hasil perbaikan saja.`,
  },
  code: {
    icon: "🧑‍💻",
    name: "AI Code Helper",
    desc: "Tinjau kode, temukan bug, dan berikan perbaikan.",
    inLabel: "Kode atau deskripsi masalah",
    inPh: "Tempel kode atau jelaskan error yang Anda alami…",
    optLabel: "Bahasa pemrograman (opsional)",
    optPh: "contoh: Python",
    optDefault: "",
    system: (o) =>
      `Kamu asisten pemrograman. Bantu pengguna dengan kode berikut${o ? ` (bahasa: ${o})` : ""}: jelaskan singkat masalah atau fungsinya, berikan kode perbaikan dalam blok kode, dan sebutkan potensi bug atau risiko keamanan.`,
  },
  explain: {
    icon: "🔎",
    name: "AI Explainer",
    desc: "Jelaskan konsep rumit dengan bahasa sederhana.",
    inLabel: "Konsep yang ingin dijelaskan",
    inPh: "contoh: blockchain, inflasi, fotosintesis",
    optLabel: "Tingkat pemahaman",
    optPh: "pemula, menengah, ahli",
    optDefault: "pemula",
    system: (o) =>
      `Jelaskan konsep dari pengguna untuk tingkat ${o}. Gunakan bahasa sederhana, sertakan satu contoh konkret, dan analogi jika membantu.`,
  },
  email: {
    icon: "📧",
    name: "AI Email Writer",
    desc: "Susun email profesional dari poin-poin Anda.",
    inLabel: "Poin yang ingin disampaikan",
    inPh: "contoh: minta perpanjangan deadline 3 hari karena…",
    optLabel: "Nada",
    optPh: "sopan, tegas, hangat",
    optDefault: "sopan",
    system: (o) =>
      `Tulis email profesional dalam bahasa Indonesia dengan nada ${o}, berdasarkan poin dari pengguna. Sertakan baris "Subjek:", salam pembuka, isi, dan penutup.`,
  },
  content: {
    icon: "🎬",
    name: "AI Content Generator",
    desc: "Buat hook, caption, dan hashtag untuk media sosial.",
    inLabel: "Topik atau produk",
    inPh: "contoh: kopi susu gula aren untuk pekerja kantoran",
    optLabel: "Platform",
    optPh: "Instagram, TikTok, LinkedIn",
    optDefault: "Instagram",
    system: (o) =>
      `Buat konten untuk platform ${o} berdasarkan topik dari pengguna. Sertakan 3 pilihan hook, satu caption utama, 5 hashtag relevan, dan ajakan bertindak.`,
  },
};

function renderToolGrid() {
  const grid = $("#toolGrid");
  Object.entries(TOOLS).forEach(([key, tool]) => {
    const btn = el("button", "card tool-btn");
    btn.type = "button";
    btn.dataset.tool = key;
    btn.append(el("span", "ti", tool.icon), el("strong", "", tool.name), el("small", "", tool.desc));
    btn.addEventListener("click", () => openTool(key));
    grid.appendChild(btn);
  });
}

function openTool(key) {
  const tool = TOOLS[key];
  activeTool = key;
  $$(".tool-btn").forEach((b) => b.classList.toggle("active", b.dataset.tool === key));
  $("#toolTitle").textContent = `${tool.icon} ${tool.name}`;
  $("#toolDesc").textContent = tool.desc;
  $("#toolInLabel").textContent = tool.inLabel;
  $("#toolInput").placeholder = tool.inPh;
  $("#toolInput").value = "";
  $("#toolOptWrap").hidden = !tool.optLabel;
  if (tool.optLabel) {
    $("#toolOptLabel").textContent = tool.optLabel;
    $("#toolOpt").placeholder = tool.optPh;
    $("#toolOpt").value = "";
  }
  $("#toolCopy").hidden = true;
  $("#toolOutput").className = "output muted";
  $("#toolOutput").textContent = "Hasil akan tampil di sini.";

  const panel = $("#toolPanel");
  panel.hidden = false;
  enter([panel], { y: 14 });
  panel.scrollIntoView({ behavior: motionOn() ? "smooth" : "auto", block: "start" });
}

async function runTool() {
  const tool = TOOLS[activeTool];
  const text = $("#toolInput").value.trim();
  if (!text) return toast("Isi kolom input terlebih dahulu.", "warn");

  const option = $("#toolOpt").value.trim() || tool.optDefault || "";
  const out = $("#toolOutput");
  const runBtn = $("#toolRun");
  runBtn.disabled = true;
  $("#toolCopy").hidden = true;
  out.className = "output";
  out.replaceChildren(el("div", "skeleton w80"), el("div", "skeleton w60"), el("div", "skeleton w40"));

  try {
    const result = await callAI(
      [
        { role: "system", content: tool.system(option) },
        { role: "user", content: text },
      ],
      0.6
    );
    out.textContent = result;
    $("#toolCopy").hidden = false;
  } catch (err) {
    out.className = "output error";
    out.textContent = `⚠ ${err.message}`;
  } finally {
    runBtn.disabled = false;
  }
}

async function copyOutput() {
  try {
    await navigator.clipboard.writeText($("#toolOutput").textContent);
    toast("Hasil disalin.", "ok");
  } catch {
    toast("Gagal menyalin. Salin manual dari hasil.", "warn");
  }
}

/* ---------- Pinned Space ---------- */
function savePins() {
  return storage.set(KEYS.pins, pins);
}

function renderPins() {
  pinList.replaceChildren();
  pins.forEach((pin, i) => {
    const li = el("li", "pin-item");
    li.dataset.id = pin.id;
    const del = el("button", "pin-del", "×");
    del.type = "button";
    del.setAttribute("aria-label", `Hapus catatan ${i + 1}`);
    del.addEventListener("click", () => removePin(pin.id));
    li.append(el("span", "pin-num", String(i + 1)), el("p", "pin-text", pin.text), del);
    pinList.appendChild(li);
  });

  const full = pins.length >= MAX_PINS;
  pinCount.textContent = `${pins.length}/${MAX_PINS}`;
  pinEmpty.hidden = pins.length > 0;
  pinInput.disabled = full;
  pinAdd.disabled = full;
  pinInput.placeholder = full ? "Frame penuh (maks. 12)" : "Tulis catatan…";
}

function addPin() {
  const text = pinInput.value.trim();
  if (!text) return toast("Tulis catatan terlebih dahulu.", "warn");
  if (pins.length >= MAX_PINS) return toast(`Maksimal ${MAX_PINS} catatan.`, "warn");

  pins.push({ id: uid(), text: text.slice(0, 280) });
  if (!savePins()) {
    pins.pop();
    return toast("Penyimpanan penuh. Hapus catatan lain.", "warn");
  }
  pinInput.value = "";
  renderPins();
  renderHome();

  const node = pinList.lastElementChild;
  if (node && motionOn()) {
    animate(node, { opacity: [0, 1], x: [-24, 0], scale: [0.94, 1] }, { duration: 0.45, ease: [0.22, 1, 0.36, 1] });
  }
  toast("Catatan ditambahkan.", "ok");
}

async function removePin(id) {
  const node = pinList.querySelector(`[data-id="${id}"]`);
  if (node && motionOn()) {
    await animate(node, { opacity: [1, 0], x: [0, 36] }, { duration: 0.28 }).finished;
  }
  pins = pins.filter((p) => p.id !== id);
  savePins();
  renderPins();
  renderHome();
}

/* ---------- Settings ---------- */
function setMsg(text, type) {
  const node = $("#settingsMsg");
  node.textContent = text;
  node.className = `small ${type === "ok" ? "ok-text" : "err-text"}`;
}

function fillForm() {
  $("#setEndpoint").value = settings.endpoint;
  $("#setModel").value = settings.model;
  $("#setKey").value = settings.apiKey;
  $("#setAccent").value = settings.accent;
  $("#setGlow").checked = settings.glow === "on";
  $("#setMotion").value = settings.motion;
}

function readForm() {
  return {
    endpoint: $("#setEndpoint").value.trim().replace(/\/+$/, ""),
    model: $("#setModel").value.trim(),
    apiKey: $("#setKey").value.trim(),
    accent: $("#setAccent").value,
    glow: $("#setGlow").checked ? "on" : "off",
    motion: $("#setMotion").value,
  };
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("sw.js").catch((err) => console.warn("Service worker gagal:", err));
}

/* ---------- Event binding ---------- */
function bindEvents() {
  navItems.forEach((b) => b.addEventListener("click", () => showView(b.dataset.nav)));
  $$("[data-go]").forEach((b) => b.addEventListener("click", () => showView(b.dataset.go)));

  window.addEventListener("resize", () => moveIndicator(currentView()));
  window.addEventListener("online", refreshStatus);
  window.addEventListener("offline", refreshStatus);

  sendBtn.addEventListener("click", sendMessage);
  chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  });
  chatInput.addEventListener("input", autoResize);
  twoTap($("#clearChatBtn"), "Clear", clearChat);

  $("#toolRun").addEventListener("click", runTool);
  $("#toolCopy").addEventListener("click", copyOutput);

  pinAdd.addEventListener("click", addPin);
  pinInput.addEventListener("keydown", (e) => {
   
