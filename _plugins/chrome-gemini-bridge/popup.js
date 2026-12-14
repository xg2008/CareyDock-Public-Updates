const hubInput = document.getElementById('hubUrl');
const accSelect = document.getElementById('accountId');
const statusEl = document.getElementById('status');

chrome.storage.local.get(['hubUrl', 'accountId'], (res) => {
  hubInput.value = res.hubUrl || 'http://127.0.0.1:4399';
  accSelect.value = res.accountId || '';
});

document.getElementById('btnSave').addEventListener('click', async () => {
  const hubUrl = (hubInput.value.trim() || 'http://127.0.0.1:4399').replace(/\/$/, '');
  const accountId = accSelect.value;
  await chrome.storage.local.set({ hubUrl, accountId });

  try {
    const r = await fetch(`${hubUrl}/api/health`);
    const data = await r.json();
    statusEl.style.color = '#6ee7b7';
    statusEl.textContent = data.ok ? `✅ 已连上中枢 (${data.machineId})` : '⚠ 中枢返回异常';
  } catch (err) {
    statusEl.style.color = '#fda4af';
    statusEl.textContent = `❌ 连接失败：${err.message}`;
  }
});
