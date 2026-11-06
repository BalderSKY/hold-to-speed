const box = document.getElementById('enabled');

chrome.storage.sync.get({ enabled: true }, (values) => {
  box.checked = values.enabled !== false;
});

box.addEventListener('change', () => {
  chrome.storage.sync.set({ enabled: box.checked });
});
