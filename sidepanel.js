const API_BASE_URL = "http://localhost:3000"; // Canlıya alınca HTTPS adresinizle değiştirin
const CHECKOUT_URL = "https://example.com/pro"; // LemonSqueezy / Stripe checkout linkiniz

const runBtn = document.getElementById("run-btn");
const copyBtn = document.getElementById("copy-btn");
const formatEl = document.getElementById("format");
const statusEl = document.getElementById("status");
const quotaInfoEl = document.getElementById("quota-info");
const resultEl = document.getElementById("result");
const badgeEl = document.getElementById("badge");

const licenseKeyInput = document.getElementById("license-key");
const activateLicenseBtn = document.getElementById("activate-license-btn");
const upgradeLinkEl = document.getElementById("upgrade-link");
const convertBtn = document.getElementById("convert-btn");
const convertStatusEl = document.getElementById("convert-status");
const convertedResultEl = document.getElementById("converted-result");
const copyConvertedBtn = document.getElementById("copy-converted-btn");
const downloadBtn = document.getElementById("download-btn");

let memoryStore = {};
let lastExtractedMeta = {
  title: "icerik-notu",
  source: "Web",
  url: ""
};

function setConvertStatus(message) {
  if (convertStatusEl) {
    convertStatusEl.textContent = message;
  } else {
    statusEl.textContent = message;
  }
}

function storageGet(keys) {
  return new Promise((resolve) => {
    try {
      if (!chrome?.storage?.local) {
        const out = {};
        keys.forEach((k) => {
          out[k] = memoryStore[k];
        });
        resolve(out);
        return;
      }
      chrome.storage.local.get(keys, (data) => {
        if (chrome.runtime?.lastError) {
          const out = {};
          keys.forEach((k) => {
            out[k] = memoryStore[k];
          });
          resolve(out);
          return;
        }
        resolve(data || {});
      });
    } catch {
      resolve({});
    }
  });
}

function storageSet(obj) {
  memoryStore = { ...memoryStore, ...obj };
  return new Promise((resolve) => {
    try {
      if (!chrome?.storage?.local) {
        resolve(false);
        return;
      }
      chrome.storage.local.set(obj, () => {
        resolve(!chrome.runtime?.lastError);
      });
    } catch {
      resolve(false);
    }
  });
}

async function getOrCreateInstallId() {
  const data = await storageGet(["installId"]);
  if (data.installId) return data.installId;

  const newId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `inst_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

  await storageSet({ installId: newId });
  return newId;
}

function updatePlanAndQuotaUI({ plan = "free", used = 0, limit = 5, remaining = 5 }) {
  const normalizedPlan = String(plan).toLowerCase();
  if (badgeEl) {
    badgeEl.textContent = normalizedPlan === "pro" ? "PRO" : "FREE";
  }
  if (quotaInfoEl) {
    const periodLabel = normalizedPlan === "pro" ? "aylık" : "günlük";
    quotaInfoEl.textContent = `Plan: ${normalizedPlan.toUpperCase()} | ${periodLabel} kalan hak: ${remaining}/${limit} (kullanılan: ${used})`;
  }
  if (upgradeLinkEl) {
    upgradeLinkEl.href = CHECKOUT_URL;
    upgradeLinkEl.style.display = normalizedPlan === "pro" ? "none" : "inline";
  }
}

async function refreshStatus() {
  try {
    const installId = await getOrCreateInstallId();
    const res = await fetch(`${API_BASE_URL}/api/status`, {
      headers: { "x-install-id": installId }
    });
    if (!res.ok) return;
    const data = await res.json();
    updatePlanAndQuotaUI(data);
  } catch {
    if (quotaInfoEl) {
      quotaInfoEl.textContent = "Sunucu durumu kontrol edilemedi (API bağlantısını kontrol edin).";
    }
  }
}

function cleanOutput(text) {
  return (text || "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (/^bu videoda$/i.test(line)) return false;
      if (/videoda bahsedilen/i.test(line)) return false;
      if (/^ana git$/i.test(line)) return false;
      return true;
    })
    .join("\n");
}

async function getTargetTab() {
  const [focusedTab] = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true,
    windowType: "normal"
  });

  if (focusedTab?.id) {
    return focusedTab;
  }

  const allActive = await chrome.tabs.query({ active: true });
  return (
    allActive.find(
      (t) =>
        t.id &&
        t.url &&
        (t.url.startsWith("https://") || t.url.startsWith("http://"))
    ) || allActive[0]
  );
}

async function extractPageContent() {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const isYT =
    location.hostname.includes("youtube.com") && location.pathname === "/watch";

  if (isYT) {
    const title = document.title.replace(" - YouTube", "").trim();

    const readDomTranscript = () => {
      const panels = [
        ...document.querySelectorAll("ytd-engagement-panel-section-list-renderer")
      ];

      const transcriptPanel = panels.find((p) => {
        const visibility = p.getAttribute("visibility");
        const headerText = (p.innerText || "").toLowerCase();
        const targetId = (p.getAttribute("target-id") || "").toLowerCase();
        return (
          visibility === "ENGAGEMENT_PANEL_VISIBILITY_EXPANDED" &&
          (targetId.includes("transcript") ||
            headerText.includes("konuşma metni") ||
            headerText.includes("transkript") ||
            headerText.includes("transcript"))
        );
      });

      if (!transcriptPanel) {
        return "";
      }

      const timeRegex = /^\d{1,2}:\d{2}(?::\d{2})?$/;
      const spokenDurationRegex =
        /^(?:\d+\s*(?:saat|dakika|saniye|hour|hours|minute|minutes|second|seconds)\b[\s,]*)+$/i;

      const lines = [];
      const seenTexts = new Set();
      let currentTime = "";

      const walker = document.createTreeWalker(
        transcriptPanel,
        NodeFilter.SHOW_TEXT,
        null
      );

      let node;
      while ((node = walker.nextNode())) {
        const parentEl = node.parentElement;
        if (!parentEl) continue;

        if (
          parentEl.closest(
            "button, yt-chip-cloud-chip-renderer, [role='tab'], [aria-expanded='false']"
          )
        ) {
          continue;
        }

        const txt = (node.nodeValue || "").replace(/\s+/g, " ").trim();
        if (!txt) continue;

        if (timeRegex.test(txt)) {
          currentTime = txt;
          continue;
        }

        if (spokenDurationRegex.test(txt)) {
          continue;
        }

        if (
          txt === "Konuşma metni" ||
          txt === "Bu videoda" ||
          txt === "Bölümler" ||
          txt === "Transkriptte ara" ||
          txt === "Zaman damgalarını göster" ||
          /videoda bahsedilen/i.test(txt) ||
          /^\d+\.\s*bölüm:/i.test(txt) ||
          txt.length < 2
        ) {
          continue;
        }

        const formatted = currentTime ? `[${currentTime}] ${txt}` : txt;
        if (!seenTexts.has(formatted)) {
          seenTexts.add(formatted);
          lines.push(formatted);
          currentTime = "";
        }
      }

      return lines.join("\n");
    };

    let text = readDomTranscript();
    if (text) {
      return { source: "YouTube", title, text };
    }

    const expandBtn = document.querySelector(
      "#description-inline-expander #expand, ytd-text-inline-expander #expand"
    );
    if (expandBtn && expandBtn.offsetParent !== null) {
      expandBtn.click();
      await wait(400);
    }

    const transcriptBtn = [
      ...document.querySelectorAll(
        "ytd-video-description-transcript-section-renderer button, button, yt-button-shape button, tp-yt-paper-button"
      )
    ].find((el) => {
      const label = (
        el.getAttribute("aria-label") ||
        el.innerText ||
        el.textContent ||
        ""
      )
        .toLowerCase()
        .trim();

      return (
        label.includes("transkripti göster") ||
        label.includes("show transcript") ||
        label === "transkript" ||
        label === "transcript"
      );
    });

    if (transcriptBtn) {
      transcriptBtn.click();
      await wait(1500);
      text = readDomTranscript();
      if (text) {
        return { source: "YouTube", title, text };
      }
    }

    const playerData = window.ytInitialPlayerResponse;
    const tracks =
      playerData?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];

    if (tracks.length > 0) {
      const track =
        tracks.find((t) => t.languageCode === "tr") ||
        tracks.find((t) => t.languageCode === "en") ||
        tracks[0];

      if (track?.baseUrl) {
        try {
          const res = await fetch(`${track.baseUrl}&fmt=json3`, {
            credentials: "include"
          });
          const json = await res.json();
          const lines = (json.events || [])
            .filter((e) => Array.isArray(e.segs))
            .map((e) => e.segs.map((s) => s.utf8 || "").join("").trim())
            .filter(Boolean);

          if (lines.length > 0) {
            return { source: "YouTube", title, text: lines.join(" ") };
          }
        } catch {
          // Sessizce geç
        }
      }
    }

    return {
      source: "YouTube",
      title,
      text: "",
      error:
        "Transkript okunamadı. Videonun açıklama kısmından 'Transkripti göster' seçeneğini açın veya altyazısı olan bir video deneyin."
    };
  }

  const clone = document.body.cloneNode(true);
  clone
    .querySelectorAll(
      "script, style, nav, footer, header, aside, noscript, iframe, svg, form"
    )
    .forEach((el) => el.remove());

  const root =
    clone.querySelector("article") ||
    clone.querySelector("main") ||
    clone.querySelector('[role="main"]') ||
    clone;

  const blocks = [...root.querySelectorAll("h1, h2, h3, h4, p, li, pre, blockquote")]
    .map((el) => el.innerText?.trim())
    .filter((t) => t && t.length > 20);

  return {
    source: "Makale",
    title: document.title.trim(),
    text: [...new Set(blocks)].join("\n\n")
  };
}

runBtn.addEventListener("click", async () => {
  runBtn.disabled = true;
  resultEl.value = "";
  statusEl.textContent = "Sayfa okunuyor...";

  try {
    const tab = await getTargetTab();

    if (!tab?.id) {
      throw new Error("Aktif tarayıcı sekmesi bulunamadı.");
    }

    if (
      tab.url &&
      (tab.url.startsWith("chrome://") ||
        tab.url.startsWith("chrome-extension://") ||
        tab.url.startsWith("edge://") ||
        tab.url.startsWith("about:") ||
        tab.url.startsWith("chrome-search://"))
    ) {
      throw new Error(`Bu tarayıcı sayfası desteklenmiyor: ${tab.url}`);
    }

    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractPageContent,
      world: "MAIN"
    });

    const cleanedText = cleanOutput(result?.text);

    if (!cleanedText) {
      statusEl.textContent = result?.error || "Sayfadan anlamlı metin çıkarılamadı.";
      resultEl.value = "";
      return;
    }

    lastExtractedMeta = {
      title: result.title || tab.title || "icerik-notu",
      source: result.source || "Web",
      url: tab.url || ""
    };

    const words = cleanedText.trim().split(/\s+/).filter(Boolean).length;
    statusEl.textContent = `${result.title} (~${words} kelime)`;
    resultEl.value = cleanedText;
  } catch (err) {
    statusEl.textContent = err?.message || String(err);
  } finally {
    runBtn.disabled = false;
  }
});

copyBtn.addEventListener("click", async () => {
  if (!resultEl.value) return;
  await navigator.clipboard.writeText(resultEl.value);
  const prev = copyBtn.textContent;
  copyBtn.textContent = "Kopyalandı";
  setTimeout(() => {
    copyBtn.textContent = prev;
  }, 1200);
});

(async () => {
  await getOrCreateInstallId();
  const saved = await storageGet(["licenseKey"]);
  if (saved.licenseKey && licenseKeyInput) {
    licenseKeyInput.value = saved.licenseKey;
  }
  await refreshStatus();
})();

activateLicenseBtn?.addEventListener("click", async () => {
  const licenseKey = (licenseKeyInput?.value || "").trim();
  if (!licenseKey) {
    setConvertStatus("Lütfen bir lisans anahtarı girin.");
    return;
  }

  activateLicenseBtn.disabled = true;
  setConvertStatus("Lisans doğrulanıyor...");

  try {
    const installId = await getOrCreateInstallId();
    const res = await fetch(`${API_BASE_URL}/api/license/activate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-install-id": installId
      },
      body: JSON.stringify({ installId, licenseKey })
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || "Lisans doğrulanamadı.");
    }

    await storageSet({ licenseKey });
    await refreshStatus();
    setConvertStatus("Pro lisans aktifleştirildi.");
  } catch (err) {
    setConvertStatus(err?.message || String(err));
  } finally {
    activateLicenseBtn.disabled = false;
  }
});

async function convertViaBackend({ installId, format, text }) {
  const res = await fetch(`${API_BASE_URL}/api/convert`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-install-id": installId
    },
    body: JSON.stringify({ installId, format, text })
  });

  const data = await res.json();

  if (res.status === 402 || data?.code === "QUOTA_EXCEEDED") {
    if (upgradeLinkEl) {
      upgradeLinkEl.href = CHECKOUT_URL;
      upgradeLinkEl.style.display = "inline";
    }
    throw new Error(data?.error || "Dönüştürme kotanız doldu.");
  }

  if (!res.ok) {
    throw new Error(data?.error || `Sunucu hatası (${res.status})`);
  }

  if (data.plan !== undefined) {
    updatePlanAndQuotaUI(data);
  }

  if (!data?.result) {
    throw new Error("Sunucudan boş yanıt döndü.");
  }

  return data.result;
}

convertBtn?.addEventListener("click", async () => {
  const sourceText = (resultEl.value || "").trim();
  if (!sourceText) {
    setConvertStatus("Önce 'Sayfadaki İçeriği Çek' ile metin alın.");
    return;
  }

  convertBtn.disabled = true;
  convertedResultEl.value = "";
  setConvertStatus("Dönüştürme isteği gönderiliyor...");

  try {
    const installId = await getOrCreateInstallId();
    const output = await convertViaBackend({
      installId,
      format: formatEl.value,
      text: sourceText
    });
    convertedResultEl.value = output;
    setConvertStatus("Dönüştürme tamamlandı.");
  } catch (err) {
    setConvertStatus(err?.message || String(err));
  } finally {
    convertBtn.disabled = false;
  }
});

copyConvertedBtn?.addEventListener("click", async () => {
  if (!convertedResultEl?.value) return;
  await navigator.clipboard.writeText(convertedResultEl.value);
  const prev = copyConvertedBtn.textContent;
  copyConvertedBtn.textContent = "Kopyalandı";
  setTimeout(() => {
    copyConvertedBtn.textContent = prev;
  }, 1200);
});

function slugifyFilename(text) {
  return (text || "not")
    .toLowerCase()
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50) || "not";
}

function buildAnkiCsv(rawCards) {
  const blocks = rawCards.split(/\n-{3,}\n/);
  const rows = [];

  for (const block of blocks) {
    const qMatch = block.match(/S:\s*(.+)/i);
    const aMatch = block.match(/C:\s*([\s\S]+)/i);
    if (qMatch && aMatch) {
      const q = qMatch[1].trim().replace(/"/g, '""').replace(/\r?\n/g, " ");
      const a = aMatch[1].trim().replace(/"/g, '""').replace(/\r?\n/g, "<br>");
      rows.push(`"${q}";"${a}"`);
    }
  }

  return rows.length > 0 ? rows.join("\n") : rawCards;
}

function buildObsidianMarkdown(content) {
  const today = new Date().toISOString().slice(0, 10);
  const safeTitle = (lastExtractedMeta.title || "Not").replace(/"/g, "'");
  return `---
title: "${safeTitle}"
source: "${lastExtractedMeta.source}"
url: "${lastExtractedMeta.url}"
date: ${today}
tags:
  - bilgi-cikarici
  - ${lastExtractedMeta.source.toLowerCase()}
---

# ${lastExtractedMeta.title}

${content}
`;
}

downloadBtn?.addEventListener("click", () => {
  const output = (convertedResultEl?.value || "").trim();
  if (!output) {
    setConvertStatus("İndirilecek dönüştürülmüş çıktı bulunamadı.");
    return;
  }

  const mode = (formatEl.value || "").toLowerCase();
  const baseName = slugifyFilename(lastExtractedMeta.title);

  let fileContent = "";
  let fileName = "";
  let mimeType = "text/plain;charset=utf-8";

  if (mode.includes("flash")) {
    fileContent = "\uFEFF" + buildAnkiCsv(output);
    fileName = `${baseName}-anki.csv`;
    mimeType = "text/csv;charset=utf-8";
  } else {
    fileContent = buildObsidianMarkdown(output);
    fileName = `${baseName}.md`;
    mimeType = "text/markdown;charset=utf-8";
  }

  const blob = new Blob([fileContent], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);

  setConvertStatus(`${fileName} indirildi.`);
});