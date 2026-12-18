
const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 10000;

app.use(express.json({ limit: "22mb" }));

// =====================================
// ENVIRONMENT VARIABLES
// =====================================
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_PUBLIC_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;

// Add this in Render after finding the Group ID.
const TELEGRAM_GROUP_ID = process.env.TELEGRAM_GROUP_ID || "";

const APP_URL = "https://ethio-learn-ai.onrender.com";

// =====================================
// SUPABASE DATABASE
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
    throw new Error(result || "Database error");
  }

  return result ? JSON.parse(result) : [];
}

// =====================================
// VERIFY WEBSITE USER
// =====================================
async function verifyUser(req) {
  const auth = req.headers.authorization || "";

  if (!auth.startsWith("Bearer ")) return null;

  const response = await fetch(
    `${SUPABASE_URL}/auth/v1/user`,
    {
      headers: {
        apikey: SUPABASE_PUBLIC_KEY,
        Authorization: auth
      }
    }
  );

  if (!response.ok) return null;

  return response.json();
}

// =====================================
// SAVE CHAT MESSAGE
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
// TELEGRAM API
// =====================================
async function telegram(method, body) {
  if (!BOT_TOKEN) {
    throw new Error("Telegram bot token is missing");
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
      result.description || "Telegram error"
    );
  }

  return result.result;
}

// =====================================
// GET GROUP ID
// =====================================
async function getGroupId() {
  // Use fixed group ID when configured.
  if (TELEGRAM_GROUP_ID) {
    return TELEGRAM_GROUP_ID;
  }

  // Otherwise use the latest saved Telegram group.
  const rows = await dbRequest(
    "chat_messages?select=telegram_chat_id&order=created_at.desc&limit=1"
  );

  return rows.length
    ? rows[0].telegram_chat_id
    : null;
}

// =====================================
// INCOMING MEDIA
// =====================================
function getIncomingMedia(message) {
  if (message.photo?.length) {
    return {
      type: "photo",
      fileId:
        message.photo[message.photo.length - 1].file_id,
      mimeType: "image/jpeg"
    };
  }

  if (message.video) {
    return {
      type: "video",
      fileId: message.video.file_id,
      mimeType:
        message.video.mime_type || "video/mp4"
    };
  }

  if (message.voice) {
    return {
      type: "voice",
      fileId: message.voice.file_id,
      mimeType:
        message.voice.mime_type || "audio/ogg"
    };
  }

  return null;
}

// =====================================
// PUBLIC CONFIGURATION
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
// TELEGRAM -> WEBSITE WEBHOOK
// =====================================
app.post("/telegram/webhook", async (req, res) => {
  try {
    if (
      !WEBHOOK_SECRET ||
      req.headers["x-telegram-bot-api-secret-token"] !==
        WEBHOOK_SECRET
    ) {
      return res.sendStatus(401);
    }

    const message =
      req.body.message ||
      req.body.edited_message;

    if (!message?.chat) {
      return res.sendStatus(200);
    }

    if (
      !["group", "supergroup"].includes(
        message.chat.type
      )
    ) {
      return res.sendStatus(200);
    }

    // Get and log Telegram group information.
    const chat = message.chat;

    console.log(
      "TELEGRAM_GROUP_ID:",
      chat.id
    );

    console.log(
      "TELEGRAM_GROUP_NAME:",
      chat.title
    );

    // If a fixed group ID is configured,
    // accept messages from that group only.
    if (
      TELEGRAM_GROUP_ID &&
      String(chat.id) !== String(TELEGRAM_GROUP_ID)
    ) {
      console.log("Ignored message from another group");
      return res.sendStatus(200);
    }

    if (message.from?.is_bot) {
      return res.sendStatus(200);
    }

    if (message.text?.startsWith("/")) {
      return res.sendStatus(200);
    }

    const media = getIncomingMedia(message);

    const text =
      message.text ||
      message.caption ||
      "";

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

    return res.sendStatus(200);

  } catch (error) {
    console.error(
      "Webhook error:",
      error.message
    );

    return res.sendStatus(500);
  }
});

// =====================================
// WEBSITE -> READ CHAT MESSAGES
// =====================================
app.get("/api/chat/messages", async (req, res) => {
  try {
    const user = await verifyUser(req);

    if (!user) {
      return res.status(401).json({
        error: "Login required"
      });
    }

    const chatId = await getGroupId();

    if (!chatId) {
      return res.json({ messages: [] });
    }

    const id = encodeURIComponent(chatId);

    const messages = await dbRequest(
      `chat_messages?select=id,sender_name,message_text,created_at,media_type,mime_type,caption&telegram_chat_id=eq.${id}&order=created_at.asc&limit=100`
    );

    return res.json({ messages });

  } catch (error) {
    console.error("Read error:", error.message);

    return res.status(500).json({
      error: "Could not load messages"
    });
  }
});

// =====================================
// WEBSITE -> TELEGRAM SEND MESSAGE
// =====================================
app.post("/api/chat/send", async (req, res) => {
  try {
    const user = await verifyUser(req);

    if (!user) {
      return res.status(401).json({
        error: "Login required"
      });
    }

    const chatId = await getGroupId();

    if (!chatId) {
      return res.status(400).json({
        error: "Telegram Group ID is not configured yet."
      });
    }

    const name =
      user.user_metadata?.full_name ||
      user.user_metadata?.name ||
      user.email ||
      "Website user";

    const text = String(
      req.body.text || ""
    ).trim();

    const type = req.body.type || "text";

    const caption = `🌐 ${name}`;

    let sent;
    let media = {};

    if (type === "text") {
      if (!text || text.length > 4000) {
        return res.status(400).json({
          error: "Invalid text"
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

      const mime = String(
        req.body.mimeType || ""
      );

      const base64 = String(
        req.body.data || ""
      );

      if (
        !allowed[type].includes(mime) ||
        !base64
      ) {
        return res.status(400).json({
          error: "Invalid media file"
        });
      }

      const buffer = Buffer.from(
        base64,
        "base64"
      );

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
          result.description || "Upload failed"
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

    return res.json({ success: true });

  } catch (error) {
    console.error("Send error:", error.message);

    return res.status(500).json({
      error: "መልዕክቱ አልተላከም።"
    });
  }
});

// =====================================
// SECURE TELEGRAM MEDIA
// =====================================
app.get("/api/chat/media/:id", async (req, res) => {
  try {
    const user = await verifyUser(req);

    if (!user) {
      return res.sendStatus(401);
    }

    const rows = await dbRequest(
      `chat_messages?select=telegram_file_id,mime_type&id=eq.${encodeURIComponent(req.params.id)}&limit=1`
    );

    if (
      !rows.length ||
      !rows[0].telegram_file_id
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
      rows[0].mime_type ||
        "application/octet-stream"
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
    console.error("Media error:", error.message);
    return res.sendStatus(500);
  }
});

// =====================================
// WEBSITE FILES
// =====================================
app.use(express.static(__dirname));

app.get("*", (req, res) => {
  res.sendFile(
    path.join(__dirname, "index.html")
  );
});

// =====================================
// START SERVER + REGISTER WEBHOOK
// =====================================
app.listen(PORT, "0.0.0.0", async () => {
  console.log(
    "ETHIO JIHAD running on port " + PORT
  );

  if (BOT_TOKEN && WEBHOOK_SECRET) {
    try {
      const result = await telegram(
        "setWebhook",
        {
          url: `${APP_URL}/telegram/webhook`,
          secret_token: WEBHOOK_SECRET,
          allowed_updates: [
            "message",
            "edited_message"
          ]
        }
      );

      console.log(
        "Telegram webhook registered:",
        result
      );

    } catch (error) {
      console.error(
        "Webhook setup failed:",
        error.message
      );
    }
  } else {
    console.log(
      "Telegram webhook not registered: missing environment variables"
    );
  }
});
