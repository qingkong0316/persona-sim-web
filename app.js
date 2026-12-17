const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STICKER_RE = /^\[表情:([A-Za-z0-9]{6,12})\]$/;
const API_BASE = (window.__API_BASE__ || "").replace(/\/$/, "");
const TOKEN_KEY = "ps_app_token_v1";
const getAuthToken = () => localStorage.getItem(TOKEN_KEY) || "";
function apiUrl(path, withToken = false) {
  const url = `${API_BASE}${path}`;
  if (!withToken) return url;
  const tok = getAuthToken();
  return tok ? `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(tok)}` : url;
}
function apiFetch(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  const tok = getAuthToken();
  if (tok) headers["X-App-Token"] = tok;
  return fetch(apiUrl(path), { ...opts, headers });
}
function refreshProtectedImages() {
  document.querySelectorAll("img[data-api-src]").forEach((img) => {
    img.src = apiUrl(img.dataset.apiSrc, true);
  });
}

const S = {
  stickers: {},
  sending: false,
  corrections: [],
  turns: [],
  blindCases: [],
  blindIdx: 0,
  blindStats: { total: 0, pickedV2: 0 },
  fbTarget: null,
};

function showToast(msg) {
  const el = $("wx-toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(S._toastTimer);
  S._toastTimer = setTimeout(() => el.classList.add("hidden"), 2800);
}

function getRecentSegmentExcerpt(maxTurns = 4) {
  return S.turns
    .slice(-maxTurns)
    .map((t) => {
      const cands = t.res.candidate_replies || [];
      const rep = (cands[t.candIdx] || []).join(" / ");
      return `严传喆:${t.userMsg} -> 张梦晨:${rep}`;
    })
    .join("\n");
}

function fmtTime(d = new Date()) {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function buildBubbleEl(sender, text, isFirst) {
  const row = document.createElement("div");
  row.className = `msg-row ${sender}`;
  const avatar = document.createElement("img");
  avatar.className = `msg-avatar${isFirst ? "" : " ghost"}`;
  avatar.src = apiUrl(sender === "me" ? "/api/avatar/me" : "/api/avatar/her", true);
  avatar.alt = sender;

  const bubble = document.createElement("div");
  const m = STICKER_RE.exec(String(text).trim());
  if (m && S.stickers[m[1]]) {
    bubble.className = "bubble sticker-bubble";
    const img = document.createElement("img");
    img.className = "sticker-img";
    img.src = apiUrl(`/api/sticker/${m[1]}`, true);
    img.title = S.stickers[m[1]].meaning || "自定义表情包";
    img.alt = img.title;
    bubble.appendChild(img);
  } else {
    bubble.className = `bubble${isFirst ? " first" : ""}`;
    bubble.textContent = text;
  }
  row.append(avatar, bubble);
  return row;
}

function scrollToBottom() {
  const el = $("chat-messages");
  el.scrollTop = el.scrollHeight;
}

function appendTimeDivider(label) {
  const div = document.createElement("div");
  div.className = "time-divider";
  div.textContent = label;
  $("chat-messages").appendChild(div);
}

function appendMeTurn(text) {
  const group = document.createElement("div");
  group.className = "msg-group";
  group.appendChild(buildBubbleEl("me", text, true));
  $("chat-messages").appendChild(group);
  $("contact-preview").textContent = `我: ${text}`;
  $("contact-time").textContent = fmtTime();
  scrollToBottom();
}

async function appendHerTurn(res, userMsg, animate = true) {
  const group = document.createElement("div");
  group.className = "msg-group";
  const bubblesWrap = document.createElement("div");
  bubblesWrap.className = "msg-group";
  group.appendChild(bubblesWrap);
  $("chat-messages").appendChild(group);

  const turnObj = { res, userMsg, candIdx: 0, bubblesWrap, group };
  S.turns.push(turnObj);

  const renderBubbles = async (bubbles, doAnim) => {
    bubblesWrap.innerHTML = "";
    for (let i = 0; i < bubbles.length; i++) {
      if (doAnim && i > 0) await sleep(450 + Math.min(450, bubbles[i].length * 25));
      bubblesWrap.appendChild(buildBubbleEl("her", bubbles[i], i === 0));
      scrollToBottom();
    }
    const last = bubbles[bubbles.length - 1] || "";
    const m = STICKER_RE.exec(last.trim());
    $("contact-preview").textContent = m ? `[动画表情]` : last;
    $("contact-time").textContent = fmtTime();
  };

  const cands = res.candidate_replies && res.candidate_replies.length ? res.candidate_replies : [["咋啦"]];
  await renderBubbles(cands[0], animate);

  const tools = document.createElement("div");
  tools.className = "turn-tools";
  const candBtn = document.createElement("button");
  candBtn.className = "tool-btn";
  candBtn.textContent = `候选 1/${cands.length} ⇄`;
  candBtn.onclick = async () => {
    turnObj.candIdx = (turnObj.candIdx + 1) % cands.length;
    candBtn.textContent = `候选 ${turnObj.candIdx + 1}/${cands.length} ⇄`;
    await renderBubbles(cands[turnObj.candIdx], false);
    if (S.turns[S.turns.length - 1] === turnObj) {
      apiFetch("/api/select_candidate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bubbles: cands[turnObj.candIdx] }),
      });
    }
  };

  const regenBtn = document.createElement("button");
  regenBtn.className = "tool-btn";
  regenBtn.textContent = "↻ 重生成";
  regenBtn.onclick = () => regenerateLast(turnObj);

  const fbBtn = document.createElement("button");
  fbBtn.className = "tool-btn warn";
  fbBtn.textContent = "✏️ 不像她";
  fbBtn.onclick = () => openFeedbackModal(userMsg, cands[turnObj.candIdx].join(" / "), "single", turnObj);

  tools.append(candBtn, regenBtn, fbBtn);
  group.appendChild(tools);
  scrollToBottom();
}

function currentOverrideState() {
  return {
    energy: Number($("ctrl-energy").value),
    mood: $("ctrl-mood").value,
    intimacy_tension: $("ctrl-tension").value,
  };
}

function syncStateUI(st) {
  if (!st) return;
  $("ctrl-energy").value = st.energy ?? 75;
  $("val-energy").textContent = st.energy ?? 75;
  if ([...$("ctrl-mood").options].some((o) => o.value === st.mood)) $("ctrl-mood").value = st.mood;
  if ([...$("ctrl-tension").options].some((o) => o.value === st.intimacy_tension)) $("ctrl-tension").value = st.intimacy_tension;
  $("status-pill").textContent = `精力 ${st.energy ?? 75} · ${st.mood || "平静"}`;
}

function updateDebugDrawer(res) {
  $("debug-mind").textContent = res.mind_monologue || "—";
  $("debug-action").textContent = `预测节奏：${res.predicted_latency_level || "—"} · ${res.predicted_action || ""}（模型：${res.model_used || ""}）`;
  $("last-latency").textContent = `预测回复节奏：${res.predicted_latency_level || "正常"}`;
  syncStateUI(res.state_after);

  const memEl = $("debug-memories");
  const mems = res.retrieved_memories || [];
  if (!mems.length) {
    memEl.innerHTML = '<div class="muted">本轮未命中高相关历史记忆</div>';
    return;
  }
  memEl.innerHTML = mems
    .map(
      (m) => `<div class="mem-item">
        <div class="mem-head"><span>${escapeHtml(m.time_str)}（${m.days_ago}天前）</span><span>匹配 ${m.score}</span></div>
        <div><strong>严传喆：</strong>${escapeHtml((m.stimulus || "").slice(0, 60))}</div>
        <div><strong>张梦晨：</strong>${escapeHtml((m.her_response || "").slice(0, 80))}</div>
      </div>`
    )
    .join("");
}

function renderCorrections(rules) {
  S.corrections = rules || [];
  $("corr-title").textContent = `实时纠偏记忆 (${S.corrections.length} 条生效中)`;
  const el = $("correction-list");
  if (!S.corrections.length) {
    el.innerHTML = '<div class="muted">暂无纠偏规则，遇到不像她的回复随时点「✏️ 不像她」</div>';
    return;
  }
  const labels = { single: "单句", segment: "整段", global: "全局" };
  el.innerHTML = S.corrections
    .map(
      (r) => `<div class="corr-item"><span><span class="scope-badge">${labels[r.scope] || "单句"}</span>${escapeHtml(r.feedback)}</span><button class="corr-del" data-id="${r.id}" title="删除">×</button></div>`
    )
    .join("");
  el.querySelectorAll(".corr-del").forEach((btn) => {
    btn.onclick = async () => {
      const r = await apiFetch(`/api/feedback/${btn.dataset.id}`, { method: "DELETE" });
      const data = await r.json();
      renderCorrections(data.corrections);
      showToast("已删除该条纠偏规则");
    };
  });
}

async function sendMessage(overrideText = null) {
  if (S.sending) return;
  const input = $("chat-input");
  const text = (overrideText !== null ? overrideText : input.value).trim();
  if (!text) return;
  if (overrideText === null) input.value = "";

  S.sending = true;
  $("btn-send").disabled = true;
  $("typing-indicator").classList.remove("hidden");
  appendMeTurn(text);

  try {
    const resp = await apiFetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: text,
        override_state: currentOverrideState(),
        sim_hour: Number($("ctrl-hour").value),
        model: $("model-select").value,
      }),
    });
    const res = await resp.json();
    if (!resp.ok) throw new Error(res.error || "请求失败");
    updateDebugDrawer(res);
    await appendHerTurn(res, text, true);
  } catch (err) {
    appendTimeDivider(`请求失败：${err.message}`);
  } finally {
    S.sending = false;
    $("btn-send").disabled = false;
    $("typing-indicator").classList.add("hidden");
    input.focus();
  }
}

async function regenerateLast(turnObj) {
  if (S.sending || S.turns[S.turns.length - 1] !== turnObj) return;
  S.sending = true;
  $("typing-indicator").classList.remove("hidden");
  try {
    const resp = await apiFetch("/api/regenerate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        override_state: currentOverrideState(),
        sim_hour: Number($("ctrl-hour").value),
        model: $("model-select").value,
      }),
    });
    const res = await resp.json();
    if (!resp.ok) throw new Error(res.error || "重生成失败");
    turnObj.group.remove();
    S.turns.pop();
    updateDebugDrawer(res);
    await appendHerTurn(res, turnObj.userMsg, true);
  } catch (err) {
    appendTimeDivider(`重生成失败：${err.message}`);
  } finally {
    S.sending = false;
    $("typing-indicator").classList.add("hidden");
  }
}

function openFeedbackModal(userMsg, badReply, defaultScope = "single", turnObj = null) {
  const segExcerpt = getRecentSegmentExcerpt(4);
  S.fbTarget = { userMsg: userMsg || "", badReply: badReply || "", scope: defaultScope, segmentExcerpt: segExcerpt, turnObj };
  const updatePreview = () => {
    $("fb-scope-tabs").querySelectorAll(".scope-btn").forEach((b) => b.classList.toggle("active", b.dataset.scope === S.fbTarget.scope));
    if (S.fbTarget.scope === "single") {
      $("fb-bad-preview").textContent = S.fbTarget.badReply ? `针对单句：严传喆「${S.fbTarget.userMsg}」→ 她回「${S.fbTarget.badReply}」` : "（当前无选中单句，可切换为整段对话或全局规则）";
    } else if (S.fbTarget.scope === "segment") {
      $("fb-bad-preview").textContent = S.fbTarget.segmentExcerpt ? `针对当前整段对话：\n${S.fbTarget.segmentExcerpt}` : "（当前暂无多轮对话记录）";
    } else {
      $("fb-bad-preview").textContent = "全局长期生效：适用于之后所有对话场景。";
    }
    const canRegen = S.turns.length > 0 && (!turnObj || S.turns[S.turns.length - 1] === turnObj);
    $("fb-save-regen").classList.toggle("hidden", !canRegen);
  };
  $("fb-scope-tabs").querySelectorAll(".scope-btn").forEach((b) => {
    b.onclick = () => { S.fbTarget.scope = b.dataset.scope; updatePreview(); };
  });
  updatePreview();
  $("fb-reason").value = "";
  $("feedback-modal").classList.remove("hidden");
  $("fb-reason").focus();
}

const BLIND_TAGS = ["太温柔/不够刻薄", "太爱接梗复读", "太长太工整", "顾他不顾自己", "爱叫名字", "不像她口吻"];
const OPT_LABELS = ["A", "B", "C"];
S.blindMode = "truth";
S.scenarioCat = "随机场景";

function updateBlindStatsUI(st) {
  if (!st) return;
  const truthStr = st.total
    ? `真题 ${st.total} 题（迷惑率 ${st.confusion_rate}%）`
    : `真题 0 题（纯文本题库 ${st.pool_size || 0}）`;
  const scenStr = st.scenario_total ? ` · 情景 ${st.scenario_total} 题` : "";
  $("blind-score").textContent = `${truthStr}${scenStr}`;
  $("btn-blind-evolve").textContent = `⚡ 根据标注进化模型 (${st.pending_evolve || 0})`;
}

function renderPureTextBubbles(bubbles) {
  return (bubbles || [])
    .map((b) => `<div class="bubble" style="background:var(--surface);border:1px solid var(--border);max-width:100%">${escapeHtml(b)}</div>`)
    .join("");
}

async function loadNextBlindCase() {
  const stage = $("blind-stage");
  const model = $("model-select").value;
  stage.innerHTML = `<div class="blind-card muted">正在抽取纯文本真题，概括背景并用 <strong>${escapeHtml(model)}</strong> 生成三选一候选…</div>`;
  try {
    const resp = await apiFetch("/api/blind/next", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
    });
    const c = await resp.json();
    if (!resp.ok) throw new Error(c.error || "抽题失败");
    S.currentBlind = c;
    updateBlindStatsUI(c.stats);
    renderLiveBlindCase(c);
  } catch (err) {
    stage.innerHTML = `<div class="blind-card muted">抽题失败：${escapeHtml(err.message)}</div>`;
  }
}

function renderLiveBlindCase(c) {
  const stage = $("blind-stage");
  stage.innerHTML = `<div class="blind-card">
    <div class="muted">纯文本真题（三选一）· 时间：${escapeHtml(c.time_str)} · 现场模型：<strong>${escapeHtml(c.model_used)}</strong></div>
    <div class="bg-summary-box"><strong>对话背景：</strong>${escapeHtml(c.bg_summary || "两人正在微信闲聊。")}</div>
    <div class="msg-row me" style="margin:12px 0"><img class="msg-avatar" src="${apiUrl("/api/avatar/me", true)}" /><div class="bubble first">${escapeHtml(c.stimulus)}</div></div>
    <div class="blind-opts">
      ${(c.options || [])
        .map(
          (o, idx) => `<div class="blind-opt" data-opt-key="${o.key}">
            <strong>选项 ${OPT_LABELS[idx] || idx + 1}</strong>
            ${renderPureTextBubbles(o.bubbles)}
            <button class="wx-send-btn blind-pick" data-key="${o.key}">选 ${OPT_LABELS[idx] || idx + 1} 是她本人</button>
          </div>`
        )
        .join("")}
    </div>
    <div id="blind-feedback"></div>
  </div>`;

  stage.querySelectorAll(".blind-pick").forEach((btn) => {
    btn.onclick = () => {
      const picked = btn.dataset.key;
      const fooled = picked !== "truth";
      stage.querySelectorAll(".blind-pick").forEach((b) => (b.disabled = true));
      stage.querySelectorAll(".blind-opt").forEach((card) => {
        if (card.dataset.optKey === "truth") card.classList.add("is-truth");
      });
      const truthIdx = (c.options || []).findIndex((o) => o.key === "truth");
      const truthLabel = OPT_LABELS[truthIdx] || "?";
      const selectedTags = new Set();
      $("blind-feedback").innerHTML = `<div class="blind-result">
        <div>${fooled ? `🎯 被骗到啦！这条是模拟器生成的（真实回复是 <strong>选项 ${truthLabel}</strong>）。` : `✅ 猜对了！选项 ${truthLabel} 就是张梦晨本人。`}</div>
        <div class="muted" style="margin-top:6px">模拟器内心念头：${escapeHtml(c.ai_mind || "—")}</div>
        <div style="margin-top:10px;font-weight:500">${fooled ? "可选标注（记下哪里像她）：" : "标注一下 AI 哪里露馅了（用于进化模型）："}</div>
        <div class="tag-chips" id="blind-tag-chips">${BLIND_TAGS.map((t) => `<button type="button" class="tag-chip" data-tag="${t}">${t}</button>`).join("")}</div>
        <div class="blind-note-row">
          <input type="text" id="blind-note" placeholder="补充一句你的判断依据（可选，例如：她这里只会回个哦不会解释）" />
          <button type="button" class="wx-send-btn" id="blind-save-next">保存标注并下一题 →</button>
        </div>
      </div>`;
      $("blind-tag-chips").querySelectorAll(".tag-chip").forEach((chip) => {
        chip.onclick = () => {
          chip.classList.toggle("selected");
          const t = chip.dataset.tag;
          selectedTags.has(t) ? selectedTags.delete(t) : selectedTags.add(t);
        };
      });
      $("blind-save-next").onclick = async () => {
        $("blind-save-next").disabled = true;
        const r = await apiFetch("/api/blind/vote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            interaction_id: c.interaction_id, timestamp: c.timestamp, time_str: c.time_str, time_slot: c.time_slot,
            bg_summary: c.bg_summary, context: c.context, stimulus: c.stimulus,
            truth_bubbles: c.truth_bubbles, ai_bubbles: c.ai_bubbles, ai_options: c.ai_options,
            picked_key: picked, tags: [...selectedTags], note: $("blind-note").value.trim(), model_used: c.model_used,
          }),
        });
        updateBlindStatsUI((await r.json()).stats);
        loadNextBlindItem();
      };
    };
  });
}

function loadNextBlindItem() {
  return S.blindMode === "scenario" ? loadNextScenarioCase() : loadNextBlindCase();
}

async function loadNextScenarioCase() {
  const stage = $("blind-stage");
  const model = $("model-select").value;
  stage.innerHTML = `<div class="blind-card muted">正在由 <strong>${escapeHtml(model)}</strong> 构思「${escapeHtml(S.scenarioCat)}」情景并生成 3 个纯文本候选…</div>`;
  try {
    const resp = await apiFetch("/api/blind/scenario/next", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, category: S.scenarioCat }),
    });
    const c = await resp.json();
    if (!resp.ok) throw new Error(c.error || "情景出题失败");
    S.currentBlind = c;
    updateBlindStatsUI(c.stats);
    renderScenarioCase(c);
  } catch (err) {
    stage.innerHTML = `<div class="blind-card muted">情景出题失败：${escapeHtml(err.message)}</div>`;
  }
}

function renderScenarioCase(c) {
  const stage = $("blind-stage");
  stage.innerHTML = `<div class="blind-card">
    <div class="muted">AI 情景模拟偏好训练 · 分类：<strong>${escapeHtml(c.category)}</strong> · 模型：<strong>${escapeHtml(c.model_used)}</strong></div>
    <div class="bg-summary-box"><strong>情景背景：</strong>${escapeHtml(c.scenario_summary)}</div>
    <div class="msg-row me" style="margin:12px 0"><img class="msg-avatar" src="${apiUrl("/api/avatar/me", true)}" /><div class="bubble first">${escapeHtml(c.stimulus)}</div></div>
    <div class="blind-opts">
      ${(c.options || [])
        .map(
          (o, idx) => `<div class="blind-opt" data-opt-key="${o.key}">
            <strong>选项 ${OPT_LABELS[idx] || idx + 1}</strong>
            ${renderPureTextBubbles(o.bubbles)}
            <button class="wx-send-btn scen-pick" data-key="${o.key}">选 ${OPT_LABELS[idx] || idx + 1} 最像她</button>
          </div>`
        )
        .join("")}
    </div>
    <div class="custom-gold-box">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <span class="muted">三个选项都不像她？可以亲自写下她真实会说的话（高权重进化样本）：</span>
        <button type="button" class="btn-ghost" id="btn-toggle-custom">✍️ 都不像，我来写</button>
      </div>
      <div id="custom-gold-form" class="hidden">
        <textarea id="custom-gold-text" placeholder="输入她在这个情景下真实会回的话（换行 = 发多条微信短气泡）"></textarea>
        <div class="blind-note-row" style="margin-top:8px">
          <input type="text" id="custom-gold-note" placeholder="可选：补充一句为什么她会这么回" />
          <button type="button" class="wx-send-btn" id="btn-submit-custom">提交黄金回复并下一题 →</button>
        </div>
      </div>
    </div>
    <div id="blind-feedback"></div>
  </div>`;

  const submitScenario = async (pickedKey, customGold, customText, noteText) => {
    const r = await apiFetch("/api/blind/scenario/vote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenario_id: c.scenario_id, category: c.category, time_slot: c.time_slot,
        scenario_summary: c.scenario_summary, stimulus: c.stimulus, options: c.options,
        picked_key: pickedKey, custom_gold: customGold, custom_reply: customText,
        note: noteText, model_used: c.model_used,
      }),
    });
    updateBlindStatsUI((await r.json()).stats);
    showToast(customGold ? "✅ 已收录你的手写黄金回复！" : "✅ 已记录最像她的偏好选项！");
    loadNextBlindItem();
  };

  stage.querySelectorAll(".scen-pick").forEach((btn) => {
    btn.onclick = () => {
      const picked = btn.dataset.key;
      stage.querySelectorAll(".scen-pick").forEach((b) => (b.disabled = true));
      stage.querySelectorAll(".blind-opt").forEach((card) => {
        if (card.dataset.optKey === picked) card.classList.add("is-truth");
      });
      $("blind-feedback").innerHTML = `<div class="blind-result">
        <div>已选中该选项为“最接近她”（其余两项自动记为负例）。</div>
        <div class="blind-note-row" style="margin-top:8px">
          <input type="text" id="scen-note" placeholder="可选：补充一句为什么这个最像她" />
          <button type="button" class="wx-send-btn" id="scen-save-next">保存并下一题 →</button>
        </div>
      </div>`;
      $("scen-save-next").onclick = () => {
        $("scen-save-next").disabled = true;
        submitScenario(picked, false, "", $("scen-note").value.trim());
      };
    };
  });

  $("btn-toggle-custom").onclick = () => {
    $("custom-gold-form").classList.toggle("hidden");
    if (!$("custom-gold-form").classList.contains("hidden")) $("custom-gold-text").focus();
  };
  $("btn-submit-custom").onclick = () => {
    const txt = $("custom-gold-text").value.trim();
    if (!txt) { showToast("请先输入她真实会说的话"); return; }
    $("btn-submit-custom").disabled = true;
    submitScenario("custom", true, txt, $("custom-gold-note").value.trim());
  };
}

async function loadInsights() {
  const data = await (await apiFetch("/api/insights")).json();
  $("insights-cards").innerHTML = `
    <div class="card"><h3>定量 EDA 报告</h3><pre class="pre-report">${escapeHtml(data.eda_report)}</pre></div>
    <div class="card"><h3>Walk-Forward 三方回测报告</h3><pre class="pre-report">${escapeHtml(data.backtest_report)}</pre></div>
    <div class="card"><h3>长期底层性格档案 (core_profile)</h3><pre class="pre-report">${escapeHtml(JSON.stringify(data.core_profile, null, 2))}</pre></div>
    <div class="card"><h3>共同关系上下文 (relationship_context)</h3><pre class="pre-report">${escapeHtml(JSON.stringify(data.relationship_context, null, 2))}</pre></div>
  `;
}

async function ensureAuthAndBootstrap() {
  const resp = await apiFetch("/api/bootstrap");
  if (resp.status === 401) {
    $("auth-modal").classList.remove("hidden");
    const doLogin = async () => {
      const pw = $("auth-password").value;
      const lr = await apiFetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: pw }),
      });
      if (lr.ok) {
        const ld = await lr.json().catch(() => ({}));
        if (ld.token) localStorage.setItem(TOKEN_KEY, ld.token);
        $("auth-modal").classList.add("hidden");
        $("auth-err").classList.add("hidden");
        bootstrap();
      } else {
        $("auth-err").textContent = "口令错误，请重试";
        $("auth-err").classList.remove("hidden");
      }
    };
    $("auth-submit").onclick = doLogin;
    $("auth-password").onkeydown = (e) => { if (e.key === "Enter") doLogin(); };
    $("auth-password").focus();
    return null;
  }
  return resp.json();
}

async function bootstrap() {
  if (window.innerWidth <= 768) $("mind-drawer").classList.add("collapsed");
  const nowH = new Date().getHours();
  $("ctrl-hour").value = nowH;
  $("val-hour").textContent = `${String(nowH).padStart(2, "0")}:00`;

  const data = await ensureAuthAndBootstrap();
  if (!data) return;
  refreshProtectedImages();
  (data.stickers || []).forEach((st) => (S.stickers[st.id] = st));
  $("mini-stickers").innerHTML = (data.stickers || [])
    .slice(0, 12)
    .map((st) => `<img src="${apiUrl(`/api/sticker/${st.id}`, true)}" title="${escapeHtml(st.meaning)} (她发过${st.her_count}次)" alt="${escapeHtml(st.meaning)}" />`)
    .join("");

  $("model-select").innerHTML = (data.models || [])
    .map((m) => `<option value="${m}" ${m === data.default_model ? "selected" : ""}>${m}</option>`)
    .join("");
  syncStateUI(data.state);
  renderCorrections(data.corrections);
  appendTimeDivider(`今天 ${fmtTime()} · 已锁定身份：张梦晨(小柚子) ↔ 严传喆`);

  // Bind UI events
  $("btn-send").onclick = () => sendMessage();
  $("chat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  });
  $("ctrl-energy").oninput = (e) => ($("val-energy").textContent = e.target.value);
  $("ctrl-hour").oninput = (e) => ($("val-hour").textContent = `${String(e.target.value).padStart(2, "0")}:00`);
  $("btn-drawer").onclick = () => $("mind-drawer").classList.toggle("collapsed");
  $("btn-theme").onclick = () => document.body.classList.toggle("dark");
  $("btn-reset").onclick = () => $("reset-modal").classList.remove("hidden");
  $("reset-cancel").onclick = () => $("reset-modal").classList.add("hidden");
  $("reset-confirm").onclick = async () => {
    $("reset-modal").classList.add("hidden");
    const r = await (await apiFetch("/api/reset", { method: "POST" })).json();
    $("chat-messages").innerHTML = "";
    S.turns = [];
    syncStateUI(r.state);
    appendTimeDivider(`已重置会话 · ${fmtTime()}`);
  };
  $("quick-chips").querySelectorAll("button").forEach((b) => {
    b.onclick = () => {
      if (b.dataset.hour) { $("ctrl-hour").value = b.dataset.hour; $("val-hour").textContent = `${String(b.dataset.hour).padStart(2, "0")}:00`; }
      sendMessage(b.dataset.msg);
    };
  });
  $("btn-segment-fb").onclick = () => openFeedbackModal("", "", "segment", S.turns[S.turns.length - 1] || null);
  $("fb-cancel").onclick = () => $("feedback-modal").classList.add("hidden");
  const saveModalFeedback = async (andRegen) => {
    const reason = $("fb-reason").value.trim();
    if (!reason || !S.fbTarget) { showToast("请先填写哪里不像她"); return; }
    const r = await apiFetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        feedback: reason,
        bad_reply: S.fbTarget.scope === "single" ? S.fbTarget.badReply : "",
        user_msg: S.fbTarget.scope === "single" ? S.fbTarget.userMsg : "",
        scope: S.fbTarget.scope,
        context_excerpt: S.fbTarget.scope === "segment" ? S.fbTarget.segmentExcerpt : "",
      }),
    });
    const data = await r.json();
    renderCorrections(data.corrections);
    $("feedback-modal").classList.add("hidden");
    showToast(`✅ 已记住纠偏（当前共 ${data.corrections.length} 条生效中）`);
    if (andRegen && S.turns.length) {
      await regenerateLast(S.turns[S.turns.length - 1]);
    }
  };
  $("fb-save").onclick = () => saveModalFeedback(false);
  $("fb-save-regen").onclick = () => saveModalFeedback(true);
  const submitGlobalRule = async () => {
    const txt = $("new-rule-input").value.trim();
    if (!txt) { showToast("请输入纠偏规则内容"); return; }
    $("new-rule-input").value = "";
    const r = await apiFetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ feedback: txt, scope: "global" }),
    });
    const data = await r.json();
    renderCorrections(data.corrections);
    showToast(`✅ 已添加全局规则（当前共 ${data.corrections.length} 条生效中）`);
  };
  $("btn-add-rule").onclick = submitGlobalRule;
  $("new-rule-input").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submitGlobalRule(); } });
  $("btn-blind-skip").onclick = () => loadNextBlindItem();
  $("blind-mode-tabs").querySelectorAll(".blind-mode-btn").forEach((btn) => {
    btn.onclick = () => {
      S.blindMode = btn.dataset.mode;
      $("blind-mode-tabs").querySelectorAll(".blind-mode-btn").forEach((x) => x.classList.toggle("active", x === btn));
      $("scenario-cat-bar").classList.toggle("hidden", S.blindMode !== "scenario");
      loadNextBlindItem();
    };
  });
  $("scenario-cat-bar").querySelectorAll(".tag-chip").forEach((chip) => {
    chip.onclick = () => {
      S.scenarioCat = chip.dataset.cat;
      $("scenario-cat-bar").querySelectorAll(".tag-chip").forEach((x) => x.classList.toggle("selected", x === chip));
      if (S.blindMode === "scenario") loadNextScenarioCase();
    };
  });
  $("btn-blind-evolve").onclick = async () => {
    const btn = $("btn-blind-evolve");
    btn.disabled = true;
    btn.textContent = "⚡ 正在反思提炼规则…";
    try {
      const r = await apiFetch("/api/blind/evolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: $("model-select").value }),
      });
      const data = await r.json();
      const banner = $("evolve-banner");
      banner.classList.remove("hidden");
      if (!data.ok) {
        banner.textContent = data.message || "暂无可提炼的新标注";
      } else {
        banner.innerHTML = `<strong>✨ 模型已根据你的盲测标注完成进化！</strong>（新增 ${data.new_rules.length} 条纠偏规则，扩充 ${data.added_fewshots} 段真实 Few-Shot 语料）<br/>`
          + `<div class="muted" style="margin-top:4px">${escapeHtml(data.summary)}</div>`
          + data.new_rules.map((x) => `<div>• ${escapeHtml(x)}</div>`).join("");
        renderCorrections(data.corrections);
      }
      updateBlindStatsUI(data.stats);
    } finally {
      btn.disabled = false;
    }
  };
  document.querySelectorAll(".rail-btn[data-view]").forEach((btn) => {
    btn.onclick = async () => {
      document.querySelectorAll(".rail-btn[data-view]").forEach((x) => x.classList.remove("active"));
      document.querySelectorAll(".view-pane").forEach((x) => x.classList.remove("active"));
      btn.classList.add("active");
      $(`view-${btn.dataset.view}`).classList.add("active");
      if (btn.dataset.view === "blind" && !S.currentBlind) {
        loadNextBlindItem();
      }
      if (btn.dataset.view === "insights") loadInsights();
    };
  });
}
bootstrap();
