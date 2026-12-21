
const express = require("express");
const path = require("path");
const registerAdminRoutes = require("./admin");
const registerPushRoutes = require("./push");

const app = express();
const PORT = process.env.PORT || 10000;

// =====================================
// ENVIRONMENT VARIABLES
// =====================================
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_PUBLIC_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;
const TELEGRAM_GROUP_ID = String(
  process.env.TELEGRAM_GROUP_ID || ""
).trim();

const APP_URL = "https://ethio-learn-ai.onrender.com";

// Allow base64 uploads up to approximately 15 MB.
app.use(express.json({ limit: "22mb" }));

// =====================================
// SUPABASE DATABASE REQUEST
// =====================================
async function dbRequest(endpoint, options = {}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Supabase environment variables are missing");
  }

  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/${endpoint}`,
    {
      ...options,
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        "Content-Type": "application/json",
        ...(options.headers || {})
      }
    }
  );

  const result = await response.text();

  if (!response.ok) {
    throw new Error(result || "Supabase database error");
  }

  return result ? JSON.parse(result) : [];
}

// =====================================
// VERIFY WEBSITE USER + CHECK BLOCK
// =====================================
async function verifyUser(req) {
  if (!SUPABASE_URL || !SUPABASE_PUBLIC_KEY) {
    return null;
  }

  const auth = req.headers.authorization || "";

  if (!auth.startsWith("Bearer ")) {
    return null;
  }

  const response = await fetch(
    `${SUPABASE_URL}/auth/v1/user`,
    {
      headers: {
        apikey: SUPABASE_PUBLIC_KEY,
        Authorization: auth
      }
    }
  );

  if (!response.ok) {
    return null;
  }

  const user = await response.json();

  // Check whether this user is blocked by Admin.
  try {
    const bans = await dbRequest(
      `chat_bans?select=user_id&user_id=eq.${encodeURIComponent(user.id)}&limit=1`
    );

    if (bans.length > 0) {
      return null;
    }
  } catch (error) {
    console.error("User block check failed:", error.message);
    return null;
  }

  return user;
}

// =====================================
// REGISTER PUSH NOTIFICATION SYSTEM
// =====================================
const sendPushToAll = registerPushRoutes(app, {
  dbRequest,
  verifyUser
});

// =====================================
// SAVE MESSAGE TO SUPABASE
// =====================================
async function saveMessage(
  chatId,
  messageId,
  name,
  text,
  media = {}
) {
  return dbRequest("chat_messages", {
    method: "POST",
    headers: {
      Prefer: "resolution=ignore-duplicates"
    },
    body: JSON.stringify({
      telegram_chat_id: String(chatId),
      telegram_message_id: messageId,
      sender_name: name,
      message_text: text || "",
      media_type: media.type || "text",
      telegram_file_id: media.fileId || null,
      mime_type: media.mimeType || null,
      caption: media.caption || null
    })
  });
}

// =====================================
// TELEGRAM BOT API
// =====================================
async function telegram(method, body) {
  if (!BOT_TOKEN) {
    throw new Error("TELEGRAM_BOT_TOKEN is missing");
  }

  const response = await fetch(
    `https://api.telegram.org/bot${BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    }
  );

  const result = await response.json();

  if (!result.ok) {
    throw new Error(
      result.description || "Telegram API error"
    );
  }

  return result.result;
}

// =====================================
// FIXED TELEGRAM GROUP ID
// =====================================
function getGroupId() {
  if (!TELEGRAM_GROUP_ID) {
    throw new Error("TELEGRAM_GROUP_ID is not configured");
  }

  return TELEGRAM_GROUP_ID;
}

// =====================================
// DETECT INCOMING MEDIA
// =====================================
function getIncomingMedia(message) {
  if (message.photo?.length) {
    return {
      type: "photo",
      fileId: message.photo[message.photo.length - 1].file_id,
      mimeType: "image/jpeg"
    };
  }

  if (message.video) {
    return {
      type: "video",
      fileId: message.video.file_id,
      mimeType: message.video.mime_type || "video/mp4"
    };
  }

  if (message.voice) {
    return {
      type: "voice",
      fileId: message.voice.file_id,
      mimeType: message.voice.mime_type || "audio/ogg"
    };
  }

  return null;
}

// =====================================
// PUBLIC SUPABASE CONFIGURATION
// =====================================
app.get("/config", (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  res.json({
    supabaseUrl: SUPABASE_URL || "",
    supabaseKey: SUPABASE_PUBLIC_KEY || ""
  });
});

// =====================================
// HEALTH CHECK
// =====================================
app.get("/health", (req, res) => {
  res.json({
    status: "online",
    app: "ETHIO JIHAD"
  });
});

// =====================================
// TELEGRAM WEBHOOK: TELEGRAM -> WEBSITE
// =====================================
app.post("/telegram/webhook", async (req, res) => {
  try {
    if (
      !WEBHOOK_SECRET ||
      req.headers["x-telegram-bot-api-secret-token"] !== WEBHOOK_SECRET
    ) {
      console.log("Webhook rejected: invalid secret");
      return res.sendStatus(401);
    }

    const message =
      req.body?.message ||
      req.body?.edited_message;

    if (!message?.chat) {
      return res.sendStatus(200);
    }

    const chat = message.chat;

    console.log("========== TELEGRAM GROUP CHECK ==========");
    console.log("INCOMING GROUP ID:", String(chat.id));
    console.log("INCOMING GROUP NAME:", chat.title || "Unknown");
    console.log("CONFIGURED GROUP ID:", TELEGRAM_GROUP_ID || "NOT SET");
    console.log("INCOMING GROUP TYPE:", chat.type);
    console.log("===========================================");

    if (!["group", "supergroup"].includes(chat.type)) {
      console.log("Ignored: not a group message");
      return res.sendStatus(200);
    }

    if (
      !TELEGRAM_GROUP_ID ||
      String(chat.id).trim() !== TELEGRAM_GROUP_ID
    ) {
      console.log("GROUP ID MISMATCH - MESSAGE NOT SAVED");
      return res.sendStatus(200);
    }

    if (message.from?.is_bot) {
      return res.sendStatus(200);
    }

    if (message.text?.startsWith("/")) {
      return res.sendStatus(200);
    }

    const media = getIncomingMedia(message);
    const text = message.text || message.caption || "";

    if (!text && !media) {
      return res.sendStatus(200);
    }

    const name = [
      message.from?.first_name,
      message.from?.last_name
    ]
      .filter(Boolean)
      .join(" ") || "Telegram user";

    await saveMessage(
      chat.id,
      message.message_id,
      name,
      text,
      {
        ...(media || {}),
        caption: message.caption || ""
      }
    );

    // =================================
    // PUSH: TELEGRAM MESSAGE NOTIFICATION
    // =================================
    try {
      await sendPushToAll({
        title: "ETHIO JIHAD",
        body: text || "አዲስ የመልዕክት ማሳወቂያ አለ።",
        url: "/"
      });
    } catch (pushError) {
      console.error(
        "Telegram push error:",
        pushError.message
      );
    }

    console.log("TELEGRAM MESSAGE SAVED SUCCESSFULLY");

    return res.sendStatus(200);

  } catch (error) {
    console.error("Webhook error:", error.message);
    return res.sendStatus(500);
  }
});

// =====================================
// WEBSITE: READ GROUP MESSAGES
// =====================================
app.get("/api/chat/messages", async (req, res) => {
  try {
    const user = await verifyUser(req);

    if (!user) {
      return res.status(401).json({
        error: "Login required or account blocked"
      });
    }

    const chatId = getGroupId();
    const id = encodeURIComponent(chatId);

    const messages = await dbRequest(
      `chat_messages?select=id,sender_name,message_text,created_at,media_type,mime_type,caption&telegram_chat_id=eq.${id}&order=created_at.asc&limit=100`
    );

    return res.json({ messages });

  } catch (error) {
    console.error("Read messages error:", error.message);

    return res.status(500).json({
      error: "Could not load chat messages"
    });
  }
});

// =====================================
// WEBSITE: SEND TEXT, PHOTO, VIDEO, VOICE
// =====================================
app.post("/api/chat/send", async (req, res) => {
  try {
    const user = await verifyUser(req);

    if (!user) {
      return res.status(401).json({
        error: "Login required or account blocked"
      });
    }

    const chatId = getGroupId();

    const name =
      user.user_metadata?.full_name ||
      user.user_metadata?.name ||
      user.email ||
      "Website user";

    const text = String(req.body?.text || "").trim();
    const type = req.body?.type || "text";
    const caption = `🌐 ${name}`;

    let sent;
    let media = {};

    if (type === "text") {
      if (!text || text.length > 4000) {
        return res.status(400).json({
          error: "Message must contain 1 to 4000 characters"
        });
      }

      sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: `${caption}:\n${text}`
      });

    } else {
      const allowed = {
        photo: [
          "image/jpeg",
          "image/png",
          "image/webp"
        ],
        video: [
          "video/mp4",
          "video/webm",
          "video/quicktime"
        ],
        voice: [
          "audio/ogg",
          "audio/mpeg",
          "audio/mp4",
          "audio/webm"
        ]
      };

      if (!allowed[type]) {
        return res.status(400).json({
          error: "Unsupported media type"
        });
      }

      const mime = String(req.body?.mimeType || "");
      const base64 = String(req.body?.data || "");

      if (!allowed[type].includes(mime) || !base64) {
        return res.status(400).json({
          error: "Invalid media file"
        });
      }

      const buffer = Buffer.from(base64, "base64");

      if (
        !buffer.length ||
        buffer.length > 15 * 1024 * 1024
      ) {
        return res.status(400).json({
          error: "File must be under 15MB"
        });
      }

      const form = new FormData();

      form.append("chat_id", String(chatId));
      form.append("caption", caption);

      const blob = new Blob(
        [buffer],
        { type: mime }
      );

      const filename =
        type === "photo"
          ? "image"
          : type === "video"
            ? "video"
            : "voice";

      form.append(type, blob, filename);

      const method =
        "send" +
        type.charAt(0).toUpperCase() +
        type.slice(1);

      const response = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/${method}`,
        {
          method: "POST",
          body: form
        }
      );

      const result = await response.json();

      if (!result.ok) {
        throw new Error(
          result.description || "Telegram upload failed"
        );
      }

      sent = result.result;

      const item = sent[type];

      const file = Array.isArray(item)
        ? item[item.length - 1]
        : item;

      media = {
        type,
        fileId: file.file_id,
        mimeType: mime,
        caption
      };
    }

    await saveMessage(
      chatId,
      sent.message_id,
      name,
      text,
      media
    );

    // =================================
    // PUSH: WEBSITE MESSAGE NOTIFICATION
    // Do not notify the sender.
    // =================================
    try {
      await sendPushToAll(
        {
          title: "ETHIO JIHAD",
          body: text || "አዲስ የGroup መልዕክት አለ።",
          url: "/"
        },
        user.id
      );
    } catch (pushError) {
      console.error(
        "Website push error:",
        pushError.message
      );
    }

    return res.json({ success: true });

  } catch (error) {
    console.error("Send message error:", error.message);

    return res.status(500).json({
      error: "መልዕክቱ አልተላከም።"
    });
  }
});

// =====================================
// SECURE MEDIA DOWNLOAD
// =====================================
app.get("/api/chat/media/:id", async (req, res) => {
  try {
    const user = await verifyUser(req);

    if (!user) {
      return res.sendStatus(401);
    }

    const chatId = getGroupId();

    const rows = await dbRequest(
      `chat_messages?select=telegram_file_id,mime_type,telegram_chat_id&id=eq.${encodeURIComponent(req.params.id)}&limit=1`
    );

    if (
      !rows.length ||
      !rows[0].telegram_file_id ||
      String(rows[0].telegram_chat_id) !== String(chatId)
    ) {
      return res.sendStatus(404);
    }

    const result = await telegram("getFile", {
      file_id: rows[0].telegram_file_id
    });

    const fileUrl =
      `https://api.telegram.org/file/bot${BOT_TOKEN}/${result.file_path}`;

    const fileResponse = await fetch(fileUrl);

    if (!fileResponse.ok) {
      return res.sendStatus(502);
    }

    res.setHeader(
      "Content-Type",
      rows[0].mime_type || "application/octet-stream"
    );

    res.setHeader(
      "Cache-Control",
      "private, max-age=300"
    );

    const data = Buffer.from(
      await fileResponse.arrayBuffer()
    );

    return res.send(data);

  } catch (error) {
    console.error("Media download error:", error.message);
    return res.sendStatus(500);
  }
});

// =====================================
// REGISTER ADMIN API ROUTES
// =====================================
registerAdminRoutes(app, {
  dbRequest,
  telegram,
  getGroupId
});

// =====================================
// WEBSITE FILES
// =====================================
app.use(express.static(__dirname));

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// =====================================
// START SERVER
// =====================================
app.listen(PORT, "0.0.0.0", async () => {
  console.log("====================================");
  console.log("ETHIO JIHAD running on port", PORT);
  console.log("CONFIGURED TELEGRAM GROUP ID:", TELEGRAM_GROUP_ID || "NOT SET");
  console.log("====================================");

  if (!BOT_TOKEN || !WEBHOOK_SECRET || !TELEGRAM_GROUP_ID) {
    console.error(
      "Telegram webhook not registered: check BOT_TOKEN, WEBHOOK_SECRET and TELEGRAM_GROUP_ID"
    );
    return;
  }

  try {
    const result = await telegram("setWebhook", {
      url: `${APP_URL}/telegram/webhook`,
      secret_token: WEBHOOK_SECRET,
      allowed_updates: [
        "message",
        "edited_message"
      ]
    });

    console.log("Telegram webhook registered:", result);

  } catch (error) {
    console.error("Webhook setup failed:", error.message);
  }
});
