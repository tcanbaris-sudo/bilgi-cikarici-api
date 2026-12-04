import express from "express";
import cors from "cors";
import crypto from "crypto";

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const FREE_DAILY_LIMIT = Number(process.env.FREE_DAILY_LIMIT || 5);
const PRO_MONTHLY_LIMIT = Number(process.env.PRO_MONTHLY_LIMIT || 1000);
const MAX_INPUT_CHARS = Number(process.env.MAX_INPUT_CHARS || 15000);

const db = {
  installations: new Map(),
  licenses: new Map([
    ["PRO-TEST-1234", { licenseKey: "PRO-TEST-1234", plan: "pro", status: "active", maxDevices: 3 }]
  ])
};

function generateLicenseKey() {
  const part = () => crypto.randomBytes(2).toString("hex").toUpperCase();
  return `PRO-${part()}-${part()}`;
}

function getWindowKey(plan) {
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  return plan === "pro" ? `${yyyy}-${mm}` : `${yyyy}-${mm}-${dd}`;
}

function getOrCreateInstallation(installId) {
  const todayKey = getWindowKey("free");
  let inst = db.installations.get(installId);

  if (!inst) {
    inst = {
      installId,
      licenseKey: null,
      plan: "free",
      usageCount: 0,
      windowKey: todayKey
    };
    db.installations.set(installId, inst);
    return inst;
  }

  if (inst.licenseKey) {
    const lic = db.licenses.get(inst.licenseKey);
    const isValid = lic && lic.status === "active" && (!lic.expiresAt || new Date(lic.expiresAt) > new Date());
    inst.plan = isValid ? lic.plan : "free";
    if (!isValid) inst.licenseKey = null;
  } else {
    inst.plan = "free";
  }

  const expectedWindow = getWindowKey(inst.plan);
  if (inst.windowKey !== expectedWindow) {
    inst.windowKey = expectedWindow;
    inst.usageCount = 0;
  }

  return inst;
}

function getLimitForPlan(plan) {
  return plan === "pro" ? PRO_MONTHLY_LIMIT : FREE_DAILY_LIMIT;
}

function buildPrompt(mode, rawText) {
  const normalized = (mode || "").toLowerCase();

  if (normalized.includes("summary") || normalized.includes("faq") || normalized.includes("özet")) {
    return `Aşağıdaki metni analiz et ve yanıtı Türkçe, net ve düzenli biçimde iki bölüm halinde oluştur:

## Özet
- Metnin ana konusunu ve temel noktalarını kısa ve öz maddelerle özetle.

## Sık Sorulan Sorular
- Metindeki en önemli soruları ve kısa, net yanıtlarını şu formatta yaz:
  **Soru:** ...
  **Cevap:** ...

Yalnızca verilen metindeki bilgilere sadık kal.

Metin:
${rawText}`;
  }

  if (normalized.includes("flash") || normalized.includes("soru")) {
    return `Aşağıdaki metinden öğrenmeye yönelik net ve kısa Soru-Cevap Flashcard'lar üret.
Her kartı şu formatta yaz:
S: ...
C: ...
---

Metin:
${rawText}`;
  }

  if (normalized.includes("check") || normalized.includes("liste") || normalized.includes("görev")) {
    return `Aşağıdaki metinden uygulanabilir maddelerden oluşan bir kontrol listesi çıkar.
Her satır "- [ ] " ile başlasın ve net bir aksiyon içersin.

Metin:
${rawText}`;
  }

  if (normalized.includes("mind") || normalized.includes("zihin") || normalized.includes("harita")) {
    return `Aşağıdaki metnin ana fikirlerini ve alt kavramlarını gösteren geçerli bir Mermaid zihin haritası (mindmap) kodu üret. Yalnızca \`\`\`mermaid kod bloğu döndür.

Metin:
${rawText}`;
  }

  return `Aşağıdaki metni özetle ve ana noktaları maddeler halinde çıkar:\n\n${rawText}`;
}

async function callGemini(prompt) {
  if (!GEMINI_API_KEY) {
    throw new Error("Sunucuda GEMINI_API_KEY tanımlı değil.");
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }]
      })
    }
  );

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Gemini API hatası (${res.status})`);
  }

  const output =
    data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || "")
      .join("")
      .trim() || "";

  if (!output) {
    throw new Error("Modelden boş yanıt döndü.");
  }

  return output;
}

app.get("/health", (req, res) => {
  res.json({ ok: true });
});

app.get("/api/status", (req, res) => {
  const installId = String(req.headers["x-install-id"] || "").trim();
  if (!installId) {
    return res.status(400).json({ error: "x-install-id zorunludur." });
  }

  const inst = getOrCreateInstallation(installId);
  const limit = getLimitForPlan(inst.plan);

  return res.json({
    plan: inst.plan,
    used: inst.usageCount,
    limit,
    remaining: Math.max(0, limit - inst.usageCount)
  });
});

app.post("/api/license/activate", (req, res) => {
  const installId = String(req.headers["x-install-id"] || req.body?.installId || "").trim();
  const licenseKey = String(req.body?.licenseKey || "").trim();

  if (!installId || !licenseKey) {
    return res.status(400).json({ error: "installId ve licenseKey gereklidir." });
  }

  const lic = db.licenses.get(licenseKey);
  if (!lic || lic.status !== "active") {
    return res.status(404).json({ error: "Geçersiz veya aktif olmayan lisans anahtarı." });
  }

  let activeDevices = 0;
  for (const item of db.installations.values()) {
    if (item.licenseKey === licenseKey && item.installId !== installId) {
      activeDevices += 1;
    }
  }

  if (activeDevices >= (lic.maxDevices || 3)) {
    return res.status(409).json({ error: "Lisans maksimum cihaz aktivasyon sınırına ulaştı." });
  }

  const inst = getOrCreateInstallation(installId);
  inst.licenseKey = licenseKey;
  inst.plan = lic.plan;
  inst.windowKey = getWindowKey(inst.plan);
  inst.usageCount = 0;

  return res.json({
    ok: true,
    plan: inst.plan,
    limit: getLimitForPlan(inst.plan)
  });
});

app.post("/api/convert", async (req, res) => {
  try {
    const installId = String(req.headers["x-install-id"] || req.body?.installId || "").trim();
    const format = String(req.body?.format || "summary_faq").trim();
    const rawText = String(req.body?.text || "").trim();

    if (!installId) {
      return res.status(400).json({ error: "installId zorunludur." });
    }
    if (!rawText) {
      return res.status(400).json({ error: "Dönüştürülecek metin boş olamaz." });
    }

    const inst = getOrCreateInstallation(installId);
    const limit = getLimitForPlan(inst.plan);

    if (inst.usageCount >= limit) {
      return res.status(402).json({
        error: inst.plan === "free"
          ? "Günlük ücretsiz dönüştürme kotanız doldu. Pro'ya geçin."
          : "Aylık Pro dönüştürme kotanız doldu.",
        code: "QUOTA_EXCEEDED",
        plan: inst.plan,
        used: inst.usageCount,
        limit
      });
    }

    const trimmedText = rawText.slice(0, MAX_INPUT_CHARS);
    const prompt = buildPrompt(format, trimmedText);
    const result = await callGemini(prompt);

    inst.usageCount += 1;

    return res.json({
      result,
      plan: inst.plan,
      used: inst.usageCount,
      limit,
      remaining: Math.max(0, limit - inst.usageCount)
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Sunucu hatası oluştu." });
  }
});

app.post("/api/webhooks/billing", (req, res) => {
  const webhookSecret = process.env.BILLING_WEBHOOK_SECRET;
  if (webhookSecret) {
    const incomingSecret = String(req.headers["x-webhook-secret"] || "");
    if (incomingSecret !== webhookSecret) {
      return res.status(401).json({ error: "Geçersiz webhook anahtarı." });
    }
  }

  const {
    eventName = "order_created",
    licenseKey: providedKey,
    status = "active",
    expiresAt = null
  } = req.body || {};

  const licenseKey = String(providedKey || generateLicenseKey()).trim();

  const normalizedStatus =
    eventName === "subscription_cancelled" || eventName === "subscription_expired"
      ? "expired"
      : status;

  db.licenses.set(licenseKey, {
    licenseKey,
    plan: "pro",
    status: normalizedStatus,
    maxDevices: 3,
    expiresAt
  });

  return res.json({
    ok: true,
    licenseKey,
    status: normalizedStatus
  });
});

app.listen(PORT, () => {
  console.log(`API sunucusu http://localhost:${PORT} adresinde çalışıyor`);
});