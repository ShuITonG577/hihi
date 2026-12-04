((Dayflow) => {
  'use strict';

  const { isNativeApp, nativeBridge, APP_VERSION, el } = Dayflow.dom;
  const { state, uniqueEvents, validEvent, captureUndo, saveEvents, showUndoToast } = Dayflow.store;
  const { dateKey, startOfDay, startOfMonth } = Dayflow.date;
  const { renderAll } = Dayflow.render;
  const { closeDialog } = Dayflow.editor;

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    if (isNativeApp) {
      if (blob.size > 10 * 1024 * 1024) {
        Dayflow.main.showToast('保存失败：文件超过 10 MB');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const dataUrl = String(reader.result || '');
          const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
          const message = nativeBridge.saveFile(filename, mime, base64);
          Dayflow.main.showToast(message || '已保存到下载目录');
        } catch (error) {
          Dayflow.main.showToast('保存失败，请重试');
        }
      };
      reader.onerror = () => Dayflow.main.showToast('保存失败，请重试');
      reader.readAsDataURL(blob);
      return;
    }
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function exportJson() {
    const payload = {
      app: 'Dayflow',
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      events: state.events
    };
    downloadFile(`dayflow-backup-${dateKey(new Date())}.json`, JSON.stringify(payload, null, 2), 'application/json');
    if (!isNativeApp && !window.__dayflowDesktopDownload) Dayflow.main.showToast('JSON 备份已导出');
  }

  async function importJsonFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const rawEvents = Array.isArray(parsed) ? parsed : parsed.events;
      if (!Array.isArray(rawEvents)) throw new Error('Format');
      const imported = uniqueEvents(rawEvents.map(validEvent).filter(Boolean));
      if (!imported.length) throw new Error('Empty');
      const confirmed = window.confirm(`将导入 ${imported.length} 个日程，并替换当前的 ${state.events.length} 个日程。继续吗？`);
      if (!confirmed) return;
      captureUndo('导入备份');
      state.events = imported;
      saveEvents();
      state.focusDate = startOfDay(new Date());
      state.miniMonth = startOfMonth(new Date());
      Dayflow.render.pendingScroll = 'auto';
      renderAll();
      closeDialog(el.settingsDialog);
      showUndoToast(`已导入 ${imported.length} 个日程`);
    } catch (_) {
      Dayflow.main.showToast('导入失败：请选择有效的 Dayflow JSON 备份');
    } finally {
      el.importFile.value = '';
    }
  }

  function clearAllData() {
    if (!state.events.length) {
      Dayflow.main.showToast('目前没有日程');
      return;
    }
    const confirmed = window.confirm('确定清空全部日程吗？清空后可以点「撤回」恢复，仍建议先导出备份。');
    if (!confirmed) return;
    captureUndo('清空日程');
    state.events = [];
    saveEvents();
    renderAll();
    closeDialog(el.settingsDialog);
    showUndoToast('全部日程已清空');
  }

  Dayflow.backup = {
    downloadFile, exportJson, importJsonFile, clearAllData,
  };
})(globalThis.Dayflow);
