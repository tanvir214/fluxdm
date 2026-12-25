const DEFAULT_EXTENSIONS =
  "zip, rar, 7z, tar, gz, bz2, xz, zst, iso, exe, msi, dmg, deb, rpm, apk, appimage, mp4, mkv, avi, mov, webm, m4v, mp3, flac, wav, aac, ogg, m4a, pdf, epub, doc, docx, xls, xlsx, ppt, pptx";

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function showFeedback(text, isError = false) {
  const el = document.getElementById("feedback");
  el.textContent = text;
  el.className = `feedback${isError ? " error" : ""}`;
  setTimeout(() => el.classList.add("hidden"), 3500);
}

async function init() {
  const dot = document.getElementById("statusDot");
  const statusLabel = document.getElementById("statusLabel");
  const pairText = document.getElementById("pairText");
  const repairBtn = document.getElementById("repairBtn");
  const interceptToggle = document.getElementById("interceptToggle");
  const confirmToggle = document.getElementById("confirmToggle");
  const videoBtnToggle = document.getElementById("videoBtnToggle");
  const extFilterToggle = document.getElementById("extFilterToggle");
  const extInput = document.getElementById("extInput");
  const excludeInput = document.getElementById("excludeInput");
  const minSizeInput = document.getElementById("minSizeInput");
  const saveFiltersBtn = document.getElementById("saveFiltersBtn");
  const mediaList = document.getElementById("mediaList");

  const stored = await chrome.storage.local.get({
    interceptDownloads: true,
    askBeforeDownload: true,
    showVideoButton: true,
    filterByExtension: true,
    allowedExtensions: DEFAULT_EXTENSIONS,
    excludedDomains: "localhost, 127.0.0.1",
    minSizeKb: 0,
  });

  interceptToggle.checked = Boolean(stored.interceptDownloads);
  confirmToggle.checked = Boolean(stored.askBeforeDownload);
  videoBtnToggle.checked = Boolean(stored.showVideoButton);
  extFilterToggle.checked = Boolean(stored.filterByExtension);
  extInput.value = stored.allowedExtensions;
  excludeInput.value = stored.excludedDomains;
  minSizeInput.value = String(stored.minSizeKb || 0);

  interceptToggle.addEventListener("change", async () => {
    await chrome.storage.local.set({ interceptDownloads: interceptToggle.checked });
    showFeedback(interceptToggle.checked ? "Auto-grab enabled" : "Auto-grab paused");
  });

  confirmToggle.addEventListener("change", async () => {
    await chrome.storage.local.set({ askBeforeDownload: confirmToggle.checked });
    showFeedback(
      confirmToggle.checked ? "Confirm popup enabled" : "Downloads will start immediately",
    );
  });

  videoBtnToggle.addEventListener("change", async () => {
    await chrome.storage.local.set({ showVideoButton: videoBtnToggle.checked });
    showFeedback(
      videoBtnToggle.checked ? "Floating video button enabled" : "Floating video button hidden",
    );
  });

  repairBtn.addEventListener("click", () => {
    pairText.textContent = "Pairing...";
    chrome.runtime.sendMessage({ type: "REPAIR" }, (res) => {
      if (res && res.ok) {
        pairText.textContent = "Auto-paired ✓";
        showFeedback("Re-paired with FluxDM");
      } else {
        pairText.textContent = "Open FluxDM to pair";
        showFeedback("Could not reach FluxDM", true);
      }
    });
  });

  saveFiltersBtn.addEventListener("click", async () => {
    await chrome.storage.local.set({
      filterByExtension: extFilterToggle.checked,
      allowedExtensions: extInput.value.trim(),
      excludedDomains: excludeInput.value.trim(),
      minSizeKb: Math.max(0, parseInt(minSizeInput.value, 10) || 0),
    });
    showFeedback("Filters saved");
  });

  // Ping and auto-pair with FluxDM automatically.
  chrome.runtime.sendMessage({ type: "PING_AND_PAIR" }, (res) => {
    if (res && res.ok) {
      dot.className = "dot online";
      statusLabel.textContent = `Connected (v${res.version || "0.3"})`;
      pairText.textContent = res.paired ? "Auto-paired ✓" : "Connected (pair failed)";
    } else {
      dot.className = "dot offline";
      statusLabel.textContent = "FluxDM Offline";
      pairText.textContent = "Start FluxDM to auto-pair";
    }
  });

  // Load detected media for current active tab.
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;

  chrome.runtime.sendMessage({ type: "GET_MEDIA", tabId: tab.id }, (res) => {
    if (!res || !res.items || res.items.length === 0) return;
    mediaList.innerHTML = "";
    for (const item of res.items) {
      const card = document.createElement("div");
      card.className = "media-item";

      const meta = document.createElement("div");
      meta.className = "media-meta";

      const name = document.createElement("div");
      name.className = "media-name";
      name.title = item.url;
      name.textContent = item.fileName;

      const sub = document.createElement("div");
      sub.className = "media-sub";
      if (item.isHls) {
        const badge = document.createElement("span");
        badge.className = "badge-hls";
        badge.textContent = "HLS";
        sub.appendChild(badge);
      }
      const infoText = [item.contentType || "", formatBytes(item.size)].filter(Boolean).join(" · ");
      sub.appendChild(document.createTextNode(infoText || "stream"));

      meta.appendChild(name);
      meta.appendChild(sub);

      const btn = document.createElement("button");
      btn.className = "btn-primary";
      btn.textContent = "Download";
      btn.addEventListener("click", () => {
        btn.disabled = true;
        btn.textContent = "Sending...";
        chrome.runtime.sendMessage(
          {
            type: "SEND_ITEM",
            url: item.url,
            fileName: item.fileName,
            isHls: item.isHls,
            referer: item.referer || tab.url,
            tabUrl: tab.url,
            tabTitle: tab.title,
          },
          (sendRes) => {
            if (sendRes && sendRes.ok) {
              btn.textContent = "Sent!";
              showFeedback(`Added to FluxDM: ${sendRes.data?.fileName || item.fileName}`);
            } else {
              btn.disabled = false;
              btn.textContent = "Download";
              showFeedback(sendRes?.error || "Failed to send", true);
            }
          },
        );
      });

      card.appendChild(meta);
      card.appendChild(btn);
      mediaList.appendChild(card);
    }
  });
}

document.addEventListener("DOMContentLoaded", init);
