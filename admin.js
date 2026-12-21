
const crypto = require("crypto");

function registerAdminRoutes(app, { dbRequest, telegram, getGroupId }) {
  const ADMIN_CODE = process.env.ADMIN_CODE || "";
  const SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || "";

  function safeEqual(a, b) {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));

    return x.length === y.length &&
      crypto.timingSafeEqual(x, y);
  }

  function createToken() {
    const payload = Buffer.from(JSON.stringify({
      admin: true,
      exp: Date.now() + 8 * 60 * 60 * 1000
    })).toString("base64url");

    const signature = crypto
      .createHmac("sha256", SESSION_SECRET)
      .update(payload)
      .digest("base64url");

    return payload + "." + signature;
  }

  function verifyAdmin(req, res, next) {
    try {
      if (!SESSION_SECRET) {
        return res.status(503).json({
          error: "Admin session is not configured"
        });
      }

      const header = req.headers.authorization || "";

      if (!header.startsWith("Bearer ")) {
        return res.sendStatus(401);
      }

      const parts = header.slice(7).split(".");

      if (parts.length !== 2) {
        return res.sendStatus(401);
      }

      const [payload, signature] = parts;

      const expected = crypto
        .createHmac("sha256", SESSION_SECRET)
        .update(payload)
        .digest("base64url");

      if (!safeEqual(signature, expected)) {
        return res.sendStatus(401);
      }

      const data = JSON.parse(
        Buffer.from(payload, "base64url").toString()
      );

      if (data.admin !== true || data.exp < Date.now()) {
        return res.sendStatus(401);
      }

      next();
    } catch (error) {
      return res.sendStatus(401);
    }
  }

  // ADMIN LOGIN
  app.post("/api/admin/login", (req, res) => {
    if (!ADMIN_CODE || !SESSION_SECRET) {
      return res.status(503).json({
        error: "Admin environment variables are missing"
      });
    }

    const code = String(req.body?.code || "");

    if (!safeEqual(code, ADMIN_CODE)) {
      return res.status(401).json({
        error: "የአስተዳዳሪ ኮዱ ትክክል አይደለም።"
      });
    }

    return res.json({
      success: true,
      token: createToken(),
      expiresIn: 8 * 60 * 60
    });
  });

  // LIST USERS
  app.get("/api/admin/users", verifyAdmin, async (req, res) => {
    try {
      const page = Math.max(1, Number(req.query.page) || 1);

      const response = await fetch(
        `${process.env.SUPABASE_URL}/auth/v1/admin/users?page=${page}&per_page=50`,
        {
          headers: {
            apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`
          }
        }
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.msg || "Could not load users");
      }

      const users = result.users || [];

      const bans = await dbRequest(
        "chat_bans?select=user_id,reason,created_at"
      );

      const banned = new Map(
        bans.map(x => [x.user_id, x])
      );

      return res.json({
        users: users.map(u => ({
          id: u.id,
          email: u.email,
          name: u.user_metadata?.full_name ||
                u.user_metadata?.name || "",
          created_at: u.created_at,
          banned: banned.has(u.id),
          ban: banned.get(u.id) || null
        }))
      });
    } catch (error) {
      console.error("Admin users error:", error.message);

      return res.status(500).json({
        error: "Users could not be loaded"
      });
    }
  });

  // LIST CHAT MESSAGES
  app.get("/api/admin/messages", verifyAdmin, async (req, res) => {
    try {
      const groupId = encodeURIComponent(getGroupId());

      const messages = await dbRequest(
        `chat_messages?select=id,sender_name,message_text,created_at,telegram_message_id,telegram_chat_id&telegram_chat_id=eq.${groupId}&order=created_at.desc&limit=100`
      );

      return res.json({ messages });
    } catch (error) {
      console.error("Admin messages error:", error.message);

      return res.status(500).json({
        error: "Messages could not be loaded"
      });
    }
  });

  // DELETE MESSAGE
  app.delete("/api/admin/messages/:id", verifyAdmin, async (req, res) => {
    try {
      const id = encodeURIComponent(req.params.id);

      const rows = await dbRequest(
        `chat_messages?select=id,telegram_chat_id,telegram_message_id&id=eq.${id}&limit=1`
      );

      if (!rows.length) {
        return res.status(404).json({
          error: "Message not found"
        });
      }

      const message = rows[0];

      if (String(message.telegram_chat_id) !== String(getGroupId())) {
        return res.sendStatus(403);
      }

      // First try deleting from Telegram.
      let telegramDeleted = false;
      let telegramError = "";

      if (message.telegram_message_id) {
        try {
          await telegram("deleteMessage", {
            chat_id: message.telegram_chat_id,
            message_id: message.telegram_message_id
          });

          telegramDeleted = true;
        } catch (error) {
          telegramError = error.message || "Telegram delete failed";

          console.warn(
            "Telegram message deletion failed:",
            telegramError
          );
        }
      } else {
        telegramError = "Telegram message ID is missing";
      }

      // Always remove the message from the website database.
      await dbRequest(
        `chat_messages?id=eq.${id}`,
        { method: "DELETE" }
      );

      return res.json({
        success: true,
        telegramDeleted,
        message: telegramDeleted
          ? "Message deleted from Telegram and website"
          : "Message deleted from website database",
        telegramError: telegramDeleted ? null : telegramError
      });

    } catch (error) {
      console.error("Admin delete error:", error.message);

      return res.status(500).json({
        error: "Message could not be deleted from website"
      });
    }
  });

  // BLOCK USER
  app.post("/api/admin/users/:id/ban", verifyAdmin, async (req, res) => {
    try {
      const userId = req.params.id;

      if (!/^[0-9a-f-]{36}$/i.test(userId)) {
        return res.status(400).json({
          error: "Invalid user ID"
        });
      }

      await dbRequest("chat_bans", {
        method: "POST",
        headers: {
          Prefer: "resolution=merge-duplicates"
        },
        body: JSON.stringify({
          user_id: userId,
          reason: String(req.body?.reason || "Admin block")
        })
      });

      return res.json({ success: true });
    } catch (error) {
      console.error("Admin block error:", error.message);

      return res.status(500).json({
        error: "User could not be blocked"
      });
    }
  });

  // UNBLOCK USER
  app.delete("/api/admin/users/:id/ban", verifyAdmin, async (req, res) => {
    try {
      const userId = req.params.id;

      if (!/^[0-9a-f-]{36}$/i.test(userId)) {
        return res.status(400).json({
          error: "Invalid user ID"
        });
      }

      await dbRequest(
        `chat_bans?user_id=eq.${encodeURIComponent(userId)}`,
        { method: "DELETE" }
      );

      return res.json({ success: true });
    } catch (error) {
      console.error("Admin unblock error:", error.message);

      return res.status(500).json({
        error: "User could not be unblocked"
      });
    }
  });
}

module.exports = registerAdminRoutes;
