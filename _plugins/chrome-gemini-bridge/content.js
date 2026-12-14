(() => {
  if (window.__t3OmniBridgeMounted) return;
  window.__t3OmniBridgeMounted = true;

  let hubUrl = 'http://127.0.0.1:4399';
  let accountId = '';
  let activeJobId = null;

  const host = document.createElement('div');
  host.id = 't3-omnidock-bridge-root';
  host.style.cssText = 'position:fixed;right:18px;bottom:84px;z-index:2147483640;font-family:"Segoe UI","PingFang SC",sans-serif;';
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      .fab {
        display:flex;align-items:center;gap:8px;padding:8px 13px;border-radius:999px;
        background:rgba(7,10,16,0.9);border:1px solid rgba(125,211,252,0.4);
        color:#f8fafc;font-size:12px;font-weight:600;cursor:pointer;
        box-shadow:0 8px 24px rgba(0,0,0,0.45);backdrop-filter:blur(12px);
      }
      .dot { width:8px;height:8px;border-radius:50%;background:#38bdf8;box-shadow:0 0 8px #38bdf8; }
      .panel {
        display:none;width:330px;max-height:460px;overflow:auto;margin-bottom:8px;
        background:rgba(9,13,22,0.95);border:1px solid rgba(148,163,184,0.26);
        border-radius:14px;padding:12px;color:#f1f5f9;font-size:12px;
        box-shadow:0 16px 40px rgba(0,0,0,0.55);backdrop-filter:blur(16px);
      }
      .panel.open { display:block; }
      .head { display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-weight:700;color:#7dd3fc; }
      .job { padding:9px;border-radius:10px;background:rgba(15,23,42,0.8);border:1px solid rgba(148,163,184,0.18);margin-bottom:8px; }
      .job-title { font-weight:600;margin-bottom:4px; }
      .job-body { color:#94a3b8;font-size:11.5px;margin-bottom:7px;max-height:70px;overflow:hidden; }
      .row { display:flex;gap:6px; }
      button.btn {
        flex:1;padding:6px 8px;border-radius:8px;border:1px solid rgba(56,189,248,0.4);
        background:rgba(56,189,248,0.2);color:#f8fafc;font-size:11.5px;cursor:pointer;
      }
      button.btn.ok { border-color:rgba(52,211,153,0.45);background:rgba(52,211,153,0.2); }
      .msg { font-size:11px;color:#6ee7b7;margin-top:6px; }
    </style>
    <div class="panel" id="panel">
      <div class="head">
        <span>CareyDock 桥接队列</span>
        <button class="btn" style="flex:0;padding:3px 8px;" id="btnReload">刷新</button>
      </div>
      <div id="jobList">正在连接中枢...</div>
      <div class="row" style="margin-top:8px;">
        <button class="btn ok" id="btnCapture">↑ 抓取最新 Gemini 回答回传 T3</button>
      </div>
      <div class="msg" id="msg"></div>
    </div>
    <div class="fab" id="fab">
      <span class="dot"></span>
      <span id="fabText">T3 桥接</span>
    </div>
  `;

  const panel = shadow.getElementById('panel');
  const jobList = shadow.getElementById('jobList');
  const msgEl = shadow.getElementById('msg');
  const fabText = shadow.getElementById('fabText');

  shadow.getElementById('fab').addEventListener('click', () => {
    panel.classList.toggle('open');
    if (panel.classList.contains('open')) fetchJobs();
  });
  shadow.getElementById('btnReload').addEventListener('click', fetchJobs);

  function setMsg(text, isErr = false) {
    msgEl.style.color = isErr ? '#fda4af' : '#6ee7b7';
    msgEl.textContent = text;
  }

  function findGeminiComposer() {
    return (
      document.querySelector('rich-textarea .ql-editor[contenteditable="true"]') ||
      document.querySelector('div[contenteditable="true"][role="textbox"]') ||
      document.querySelector('textarea')
    );
  }

  function fillComposer(text) {
    const el = findGeminiComposer();
    if (!el) {
      navigator.clipboard.writeText(text).catch(() => {});
      setMsg('未定位到输入框，已自动复制到剪贴板，请直接 Ctrl+V 粘贴！', true);
      return;
    }
    el.focus();
    if (el.tagName === 'TEXTAREA') {
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
    setMsg('已安全填入输入框，请核对后点击发送！（人工发送零风控）');
  }

  function extractLatestResponse() {
    const selectors = [
      'model-response .markdown',
      'message-content .markdown',
      '.model-response-text',
      '[data-message-author-role="model"]'
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      if (nodes.length > 0) {
        const last = nodes[nodes.length - 1];
        const txt = (last.innerText || last.textContent || '').trim();
        if (txt) return txt;
      }
    }
    return '';
  }

  async function loadSettings() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['hubUrl', 'accountId'], (res) => {
        hubUrl = (res.hubUrl || 'http://127.0.0.1:4399').replace(/\/$/, '');
        accountId = res.accountId || '';
        resolve();
      });
    });
  }

  async function fetchJobs() {
    await loadSettings();
    try {
      const q = accountId ? `?account=${encodeURIComponent(accountId)}` : '';
      const r = await fetch(`${hubUrl}/api/gemini-web/queue${q}`);
      const jobs = await r.json();
      const pending = jobs.filter((j) => j.status === 'pending');
      fabText.textContent = pending.length > 0 ? `T3 待办 (${pending.length})` : 'T3 桥接';

      if (!pending.length) {
        jobList.innerHTML = '<div style="color:#94a3b8;padding:6px 0;">当前无待处理派单。你在 T3 里调 careydock_dispatch_gemini_web 后任务会出现在这里。</div>';
        return;
      }

      jobList.innerHTML = '';
      for (const j of pending.slice(0, 6)) {
        const div = document.createElement('div');
        div.className = 'job';
        div.innerHTML = `
          <div class="job-title">${j.title} <span style="color:#7dd3fc;font-weight:400;">(${j.targetAccountId})</span></div>
          <div class="job-body">${j.prompt}</div>
          <div class="row">
            <button class="btn">↓ 一键填入对话框</button>
          </div>
        `;
        div.querySelector('button').addEventListener('click', () => {
          activeJobId = j.id;
          fillComposer(j.fullPayload || j.prompt);
        });
        jobList.appendChild(div);
      }
    } catch (err) {
      fabText.textContent = 'T3 离线';
      jobList.innerHTML = `<div style="color:#fda4af;">无法连上中枢 ${hubUrl}：${err.message}</div>`;
    }
  }

  shadow.getElementById('btnCapture').addEventListener('click', async () => {
    await loadSettings();
    const answer = extractLatestResponse();
    if (!answer) {
      setMsg('未检测到页面回答文本，请先等 Gemini 输出完毕。', true);
      return;
    }
    try {
      if (activeJobId) {
        await fetch(`${hubUrl}/api/gemini-web/complete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobId: activeJobId, response: answer, authorMachine: `chrome-${accountId || 'web'}` })
        });
        setMsg('✅ 已回传到 T3 队列与共享黑板！');
        activeJobId = null;
        fetchJobs();
      } else {
        await fetch(`${hubUrl}/api/blackboard`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'Gemini 消费端手动回传笔记',
            summary: answer.slice(0, 3000),
            fromMachine: `chrome-${accountId || 'web'}`,
            kind: 'gemini-web-result'
          })
        });
        setMsg('✅ 已直接发布到 T3 共享黑板！');
      }
    } catch (err) {
      setMsg(`回传失败：${err.message}`, true);
    }
  });

  fetchJobs();
  setInterval(fetchJobs, 20000);
})();
