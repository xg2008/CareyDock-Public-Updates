(() => {
  const modal = document.getElementById('wbVideoDecisionModal');
  if (!modal) return;
  const openBtn = document.getElementById('btnVideoDecisionWb');
  const closeBtn = document.getElementById('btnCloseVideoDecision');
  const cancelBtn = document.getElementById('btnCancelVideoDecision');
  const refreshBtn = document.getElementById('btnRefreshVideoDecision');
  const dispatchBtn = document.getElementById('btnConfirmVideoDecision');
  const titleEl = document.getElementById('vdTitle');
  const durEl = document.getElementById('vdDuration');
  const speechEl = document.getElementById('vdSpeech');
  const zhEl = document.getElementById('vdChinese');
  const seriesEl = document.getElementById('vdSeries');
  const promptEl = document.getElementById('vdPrompt');
  const summaryEl = document.getElementById('vdSummary');
  const optionsEl = document.getElementById('vdOptions');

  let currentPlan = null;
  let selectedId = null;

  function stationId() {
    return document.getElementById('wbLocalStationSelect')?.value || 'office-b';
  }

  function showToast(msg) {
    const t = document.getElementById('wbToast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._tm);
    t._tm = setTimeout(() => t.classList.remove('show'), 3600);
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  async function loadOptions() {
    summaryEl.textContent = '正在评估各视频平台优劣势与本工位余量...';
    optionsEl.innerHTML = '';
    try {
      const res = await fetch('/api/media/video/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          machineId: stationId(),
          title: titleEl.value.trim() || '新视频任务',
          durationSec: Number(durEl.value) || 30,
          hasSpeech: speechEl.checked,
          isChineseSpeech: zhEl.checked,
          isMultiEpisode: seriesEl.checked,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '评估失败');
      currentPlan = data;
      selectedId = data.recommendedId;
      summaryEl.textContent = data.summaryRule;
      renderOptions();
    } catch (err) {
      summaryEl.textContent = `加载失败：${err.message}`;
    }
  }

  function renderOptions() {
    if (!currentPlan) return;
    optionsEl.innerHTML = (currentPlan.options || [])
      .map((o) => {
        const active = selectedId === o.id;
        return `
          <div class="vd-card ${active ? 'selected' : ''}" data-opt-id="${esc(o.id)}" style="border:1px solid ${active ? 'var(--accent, #38bdf8)' : 'rgba(148,163,184,0.28)'};border-radius:10px;padding:10px 12px;margin-bottom:8px;cursor:pointer;background:${active ? 'rgba(56,189,248,0.09)' : 'transparent'};">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">
              <strong>${o.recommended ? '⭐ 推荐 · ' : ''}${esc(o.label)}</strong>
              <span class="wb-chip">${esc(o.estimatedCost)}</span>
            </div>
            <div class="wb-muted" style="font-size:12px;margin-bottom:4px;">适用：${esc(o.fitFor)}</div>
            <div style="font-size:12px;color:#34d399;">✓ 优势：${esc((o.pros || []).join('；'))}</div>
            <div style="font-size:12px;color:#fbbf24;">⚠ 注意：${esc((o.cons || []).join('；'))}</div>
          </div>
        `;
      })
      .join('');
    optionsEl.querySelectorAll('.vd-card').forEach((card) => {
      card.addEventListener('click', () => {
        selectedId = card.dataset.optId;
        renderOptions();
      });
    });
  }

  function openModal(prefill = {}) {
    if (prefill.title) titleEl.value = prefill.title;
    if (prefill.durationSec) durEl.value = String(prefill.durationSec);
    if (prefill.hasSpeech !== undefined) speechEl.checked = Boolean(prefill.hasSpeech);
    if (prefill.isChineseSpeech !== undefined) zhEl.checked = Boolean(prefill.isChineseSpeech);
    if (prefill.isMultiEpisode !== undefined) seriesEl.checked = Boolean(prefill.isMultiEpisode);
    if (prefill.prompt) promptEl.value = prefill.prompt;
    modal.classList.remove('hidden');
    loadOptions();
  }

  function closeModal() {
    modal.classList.add('hidden');
  }

  async function confirmAndDispatch() {
    if (!currentPlan || !selectedId) return;
    const chosen = (currentPlan.options || []).find((o) => o.id === selectedId);
    if (!chosen) return;
    const prompt = promptEl.value.trim() || titleEl.value.trim() || '视频制作任务';
    if (chosen.channel === 'flow') {
      window.open('https://labs.google/fx/tools/flow', '_blank', 'noopener');
      showToast(`已选定 Google Flow（${currentPlan.stationAccount}），可在 T3 对话自动执行或直接核验`);
      closeModal();
      return;
    }
    const confirmApi = chosen.engine === 'magi2_api'
      ? window.confirm('MAGI-2 API 桥接模式会调用第三方云端 API 产生按秒计费，确定已配置 Colab Secret 并授权执行吗？')
      : false;
    if (chosen.engine === 'magi2_api' && !confirmApi) return;

    dispatchBtn.disabled = true;
    try {
      const res = await fetch('/api/media/colab/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId: currentPlan.stationAccount,
          engine: chosen.engine,
          title: titleEl.value.trim() || 'video-job',
          prompt,
          durationSec: Number(durEl.value) || 15,
          confirmExternalApi: confirmApi,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '派单失败');
      showToast(`已派单到 ${data.accountId} Colab（${data.engine}）队列：${data.jobId}${data.uploadedViaRclone ? '（已自动同步上云）' : '（已写入本地部署包队列）'}`);
      closeModal();
    } catch (err) {
      showToast(`派单失败：${err.message}`);
    } finally {
      dispatchBtn.disabled = false;
    }
  }

  openBtn?.addEventListener('click', () => openModal());
  closeBtn?.addEventListener('click', closeModal);
  cancelBtn?.addEventListener('click', closeModal);
  refreshBtn?.addEventListener('click', loadOptions);
  [durEl, speechEl, zhEl, seriesEl].forEach((el) => el?.addEventListener('change', loadOptions));
  dispatchBtn?.addEventListener('click', confirmAndDispatch);
  window.openCareyVideoDecisionModal = openModal;
})();
