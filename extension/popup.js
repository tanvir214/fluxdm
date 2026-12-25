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
  const interceptToggle = document.getElementById("interceptToggle");
  const tokenInput = document.getElementById("tokenInput");
  const saveTokenBtn = document.getElementById("saveTokenBtn");
  const mediaList = document.getElementById("mediaList");

  const stored = await chrome.storage.local.get({
    token: "",
    interceptDownloads: false,
  });
  tokenInput.value = stored.token || "";
  interceptToggle.checked = Boolean(stored.interceptDownloads);

  interceptToggle.addEventListener("change", async () => {
    await chrome.storage.local.set({ interceptDownloads: interceptToggle.checked });
    showFeedback(interceptToggle.checked ? "Download interception enabled" : "Interception paused");
  });

  saveTokenBtn.addEventListener("click", async () => {
    await chrome.storage.local.set({ token: tokenInput.value.trim() });
    showFeedback("Pairing token saved");
  });

  // Ping FluxDM localhost bridge.
  chrome.runtime.sendMessage({ type: "PING" }, (res) => {
    if (res && res.ok) {
      dot.className = "dot online";
      statusLabel.textContent = `Connected (v${res.version || "0.2"})`;
    } else {
      dot.className = "dot offline";
      statusLabel.textContent = "FluxDM Offline";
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
