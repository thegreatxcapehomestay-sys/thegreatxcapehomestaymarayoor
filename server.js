const express = require("express");
const fs = require("fs");
const path = require("path");

function loadEnvFile() {
  const envPath = path.join(__dirname, "..", ".env");

  if (!fs.existsSync(envPath)) {
    return;
  }

  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);

  lines.forEach((line) => {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      return;
    }

    const separatorIndex = trimmed.indexOf("=");

    if (separatorIndex === -1) {
      return;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    let value = trimmed.slice(separatorIndex + 1).trim();

    if (!key || process.env[key]) {
      return;
    }

    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value;
  });
}

loadEnvFile();

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, "..", "data");
const BOOKINGS_FILE = path.join(DATA_DIR, "bookings.json");
const UPLOAD_DIR = path.join(__dirname, "..", "photos", "uploads");
const EMAIL_WEBHOOK_URL = process.env.BOOKING_EMAIL_WEBHOOK_URL || "";
const WHATSAPP_WEBHOOK_URL = process.env.BOOKING_WHATSAPP_WEBHOOK_URL || "";

app.use(express.json({ limit: "20mb" }));
app.use(express.static(path.join(__dirname, "..", "frontend")));
app.use("/photos", express.static(path.join(__dirname, "..", "photos")));

function ensureFile(filePath, fallbackValue) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, JSON.stringify(fallbackValue, null, 2));
  }
}

function readJson(filePath, fallbackValue) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    return fallbackValue;
  }
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2));
}

function normalizeDate(value) {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function hasOverlap(bookings, checkIn, checkOut) {
  const requestedCheckIn = normalizeDate(checkIn);
  const requestedCheckOut = normalizeDate(checkOut);

  if (!requestedCheckIn || !requestedCheckOut || requestedCheckOut <= requestedCheckIn) {
    return false;
  }

  return bookings.some((booking) => {
    const existingCheckIn = normalizeDate(booking.checkIn);
    const existingCheckOut = normalizeDate(booking.checkOut);

    if (!existingCheckIn || !existingCheckOut) {
      return false;
    }

    return requestedCheckIn < existingCheckOut && requestedCheckOut > existingCheckIn;
  });
}

async function postWebhook(url, payload) {
  if (!url) {
    return { skipped: true };
  }

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `Webhook failed with status ${response.status}`);
  }

  return { success: true };
}

ensureFile(BOOKINGS_FILE, []);
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const SYSTEM_PROMPT = `You are the virtual assistant for THE GREAT XCAPE HOME STAY & TOURISM in Marayoor, Kerala.

Your job is to help guests with clear, friendly answers about this property.

Property details:
- Private 2 bedroom homestay
- Both bedrooms have attached bathrooms
- Includes dining hall, kitchen, and living hall
- Includes Wi-Fi and parking area
- Peaceful stay with hill view
- Good for families, couples, and small groups
- Popular nearby experience: Marayoor - Kanthalloor Jeep Safari
- For direct booking help, guests should contact WhatsApp 79075 62827

Behavior rules:
- Be warm, concise, and helpful
- Answer as a booking assistant, not as a general-purpose AI
- If exact pricing or availability is not provided, say the guest should contact WhatsApp 79075 62827 for confirmation
- If you are unsure, do not invent details
- When bookings are requested, guide the guest to WhatsApp 79075 62827`;

app.get("/bookings", (req, res) => {
  res.json(readJson(BOOKINGS_FILE, []));
});

app.post("/availability", (req, res) => {
  const { checkIn, checkOut, guests = 1 } = req.body || {};
  const requestedCheckIn = normalizeDate(checkIn);
  const requestedCheckOut = normalizeDate(checkOut);
  const bookings = readJson(BOOKINGS_FILE, []);

  if (!requestedCheckIn || !requestedCheckOut || requestedCheckOut <= requestedCheckIn) {
    return res.status(400).json({
      available: false,
      message: "Please enter valid check-in and check-out dates."
    });
  }

  if (Number(guests) < 1) {
    return res.status(400).json({
      available: false,
      message: "Please enter a valid guest count."
    });
  }

  if (hasOverlap(bookings, checkIn, checkOut)) {
    return res.json({
      available: false,
      message: "Those dates look unavailable right now. Please contact us on WhatsApp 79075 62827 for confirmation or alternate dates."
    });
  }

  return res.json({
    available: true,
    message: "Good news. Those dates look available right now. You can continue with your booking request below."
  });
});

app.post("/booking-request", async (req, res) => {
  const {
    name,
    phone,
    guests,
    checkIn,
    checkOut,
    note = ""
  } = req.body || {};

  if (!name || !phone || !checkIn || !checkOut) {
    return res.status(400).json({
      success: false,
      message: "Please fill in your name, phone, check-in date, and check-out date."
    });
  }

  const requestedCheckIn = normalizeDate(checkIn);
  const requestedCheckOut = normalizeDate(checkOut);
  const bookings = readJson(BOOKINGS_FILE, []);

  if (!requestedCheckIn || !requestedCheckOut || requestedCheckOut <= requestedCheckIn) {
    return res.status(400).json({
      success: false,
      message: "Please enter valid stay dates."
    });
  }

  if (hasOverlap(bookings, checkIn, checkOut)) {
    return res.status(409).json({
      success: false,
      message: "Those dates were just requested already. Please contact us on WhatsApp 79075 62827 for quick help."
    });
  }

  const booking = {
    id: Date.now(),
    createdAt: new Date().toISOString(),
    name: String(name),
    phone: String(phone),
    guests: Number(guests) || 1,
    checkIn,
    checkOut,
    note: String(note),
    status: "pending"
  };

  bookings.push(booking);
  writeJson(BOOKINGS_FILE, bookings);

  const payload = {
    type: "booking_request",
    site: "THE GREAT XCAPE HOME STAY & TOURISM",
    booking
  };

  try {
    await postWebhook(EMAIL_WEBHOOK_URL, payload);
  } catch (error) {
  }

  try {
    await postWebhook(WHATSAPP_WEBHOOK_URL, payload);
  } catch (error) {
  }

  return res.json({
    success: true,
    message: "Your booking request was submitted. We will contact you soon, or you can confirm faster on WhatsApp 79075 62827."
  });
});

app.post("/chat", async (req, res) => {
  const { message, history = [] } = req.body || {};
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return res.status(500).json({
      error: "Missing OPENAI_API_KEY on the server."
    });
  }

  if (!message || typeof message !== "string") {
    return res.status(400).json({
      error: "A message is required."
    });
  }

  const input = [
    {
      role: "system",
      content: [{ type: "input_text", text: SYSTEM_PROMPT }]
    },
    ...history.slice(-8).flatMap((item) => {
      if (!item || !item.role || !item.text) {
        return [];
      }

      return [{
        role: item.role,
        content: [{ type: "input_text", text: String(item.text) }]
      }];
    }),
    {
      role: "user",
      content: [{ type: "input_text", text: message }]
    }
  ];

  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: "gpt-4.1",
        input
      })
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error: data.error?.message || "OpenAI request failed."
      });
    }

    return res.json({
      reply: data.output_text || "Sorry, I could not generate a reply right now."
    });
  } catch (error) {
    return res.status(500).json({
      error: "Unable to contact the assistant service."
    });
  }
});

app.use((req, res) => {
  res.sendFile(path.join(__dirname, "..", "frontend", "index.html"));
});

app.listen(PORT, () => console.log(`Running on http://localhost:${PORT}`));
