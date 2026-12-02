const API_BASE_URL = "https://bilgi-cikarici-api.onrender.com";
const CHECKOUT_URL = "https://tcanbaris.gumroad.com/l/osliun?wanted=true"; // LemonSqueezy / Stripe checkout linkiniz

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

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatTextForPdfHtml(rawText, mode) {
  const normalizedMode = (mode || "").toLowerCase();

  if (normalizedMode.includes("flash")) {
    const blocks = rawText
      .split(/\n-{3,}\n/)
      .map((b) => b.trim())
      .filter(Boolean);

    if (blocks.length > 0) {
      return blocks
        .map((block, idx) => {
          const qMatch = block.match(/S:\s*([\s\S]*?)(?=\nC:|$)/i);
          const aMatch = block.match(/C:\s*([\s\S]*)/i);

          if (qMatch && aMatch) {
            const qHtml = escapeHtml(qMatch[1].trim()).replace(/\r?\n/g, "<br>");
            const aHtml = escapeHtml(aMatch[1].trim()).replace(/\r?\n/g, "<br>");
            return `
              <div class="card">
                <div class="card-index">Kart #${idx + 1}</div>
                <div class="card-q"><strong>Soru:</strong> ${qHtml}</div>
                <div class="card-a"><strong>Cevap:</strong> ${aHtml}</div>
              </div>
            `;
          }

          return `<div class="card">${escapeHtml(block).replace(/\r?\n/g, "<br>")}</div>`;
        })
        .join("");
    }
  }

  const paragraphs = rawText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  return paragraphs
    .map((p) => `<p class="body-p">${escapeHtml(p).replace(/\r?\n/g, "<br>")}</p>`)
    .join("");
}

function exportAsPdf(content, mode) {
  const title = lastExtractedMeta.title || "İçerik Notu";
  const source = lastExtractedMeta.source || "Web";
  const url = lastExtractedMeta.url || "";
  const today = new Date().toLocaleDateString("tr-TR");
  const modeLabel = mode ? mode.toUpperCase() : "ÇIKTI";
  const bodyHtml = formatTextForPdfHtml(content, mode);

  const printWin = window.open("", "_blank");
  if (!printWin) {
    throw new Error(
      "PDF penceresi açılamadı. Tarayıcıda açılır pencere (pop-up) engelleyicisini kontrol edin."
    );
  }

  printWin.document.open();
  printWin.document.write(`<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page {
      size: A4;
      margin: 18mm;
    }
    * {
      box-sizing: border-box;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      color: #111827;
      line-height: 1.55;
      margin: 0;
      padding: 0;
      font-size: 13px;
    }
    .header {
      border-bottom: 2px solid #111827;
      padding-bottom: 12px;
      margin-bottom: 20px;
    }
    .title {
      font-size: 20px;
      font-weight: 700;
      margin: 0 0 8px 0;
      color: #0f172a;
    }
    .meta {
      font-size: 11.5px;
      color: #4b5563;
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
    }
    .url {
      word-break: break-all;
      color: #374151;
    }
    .body-p {
      margin: 0 0 12px 0;
      page-break-inside: avoid;
    }
    .card {
      border: 1px solid #d1d5db;
      border-radius: 8px;
      padding: 12px 14px;
      margin-bottom: 12px;
      background: #fafafa;
      page-break-inside: avoid;
    }
    .card-index {
      font-size: 11px;
      font-weight: 700;
      color: #6b7280;
      text-transform: uppercase;
      margin-bottom: 4px;
    }
    .card-q {
      margin-bottom: 6px;
      color: #111827;
    }
    .card-a {
      color: #1f2937;
    }
    @media print {
      body {
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
    }
  </style>
</head>
<body>
  <div class="header">
    <h1 class="title">${escapeHtml(title)}</h1>
    <div class="meta">
      <span><strong>Kaynak:</strong> ${escapeHtml(source)}</span>
      <span><strong>Format:</strong> ${escapeHtml(modeLabel)}</span>
      <span><strong>Tarih:</strong> ${escapeHtml(today)}</span>
    </div>
    ${url ? `<div class="meta url"><span><strong>Bağlantı:</strong> ${escapeHtml(url)}</span></div>` : ""}
  </div>
  <main>
    ${bodyHtml}
  </main>
</body>
</html>`);
  printWin.document.close();

  printWin.onload = () => {
    setTimeout(() => {
      printWin.focus();
      printWin.print();
    }, 150);
  };
}

downloadBtn?.addEventListener("click", () => {
  const output = (convertedResultEl?.value || "").trim();
  if (!output) {
    setConvertStatus("İndirilecek dönüştürülmüş çıktı bulunamadı.");
    return;
  }

  try {
    const mode = (formatEl?.value || "").toLowerCase();
    exportAsPdf(output, mode);
    setConvertStatus("PDF yazdırma penceresi açıldı (Hedef: PDF olarak kaydet).");
  } catch (err) {
    setConvertStatus(err?.message || String(err));
  }
});