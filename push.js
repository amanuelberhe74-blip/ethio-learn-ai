
const webpush = require("web-push");

// =====================================
// ETHIO JIHAD PUSH NOTIFICATIONS
// =====================================

const PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY;
const PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;
const SUBJECT =
  process.env.VAPID_SUBJECT ||
  "https://ethio-learn-ai.onrender.com";

let pushReady = false;

// =====================================
// CONFIGURE VAPID
// =====================================

if (PUBLIC_KEY && PRIVATE_KEY) {
  try {
    webpush.setVapidDetails(
      SUBJECT,
      PUBLIC_KEY,
      PRIVATE_KEY
    );

    pushReady = true;
    console.log("Push notification system ready");

  } catch (error) {
    console.error(
      "VAPID configuration error:",
      error.message
    );
  }

} else {
  console.error("VAPID keys are missing");
}

// =====================================
// REGISTER PUSH ROUTES
// =====================================

function registerPushRoutes(
  app,
  { dbRequest, verifyUser }
) {

  // ===================================
  // PUBLIC VAPID KEY
  // ===================================

  app.get("/api/push/public-key", (req, res) => {
    if (!pushReady) {
      return res.status(503).json({
        error: "Push notifications unavailable"
      });
    }

    res.setHeader("Cache-Control", "no-store");

    return res.json({
      publicKey: PUBLIC_KEY
    });
  });

  // ===================================
  // SAVE USER SUBSCRIPTION
  // ===================================

  app.post("/api/push/subscribe", async (req, res) => {
    try {
      const user = await verifyUser(req);

      if (!user) {
        return res.status(401).json({
          error: "Login required"
        });
      }

      const subscription = req.body?.subscription;

      if (
        !subscription ||
        typeof subscription.endpoint !== "string" ||
        !subscription.keys?.p256dh ||
        !subscription.keys?.auth
      ) {
        return res.status(400).json({
          error: "Invalid subscription"
        });
      }

      await dbRequest("push_subscriptions", {
        method: "POST",

        headers: {
          Prefer: "resolution=merge-duplicates,return=minimal"
        },

        body: JSON.stringify({
          user_id: user.id,
          endpoint: subscription.endpoint,
          subscription,
          updated_at: new Date().toISOString()
        })
      });

      return res.json({
        success: true,
        message: "Notifications enabled"
      });

    } catch (error) {
      console.error(
        "Push subscribe error:",
        error.message
      );

      return res.status(500).json({
        error: "Could not save subscription"
      });
    }
  });

  // ===================================
  // REMOVE USER SUBSCRIPTION
  // ===================================

  app.post("/api/push/unsubscribe", async (req, res) => {
    try {
      const user = await verifyUser(req);

      if (!user) {
        return res.status(401).json({
          error: "Login required"
        });
      }

      const endpoint = req.body?.endpoint;

      if (!endpoint || typeof endpoint !== "string") {
        return res.status(400).json({
          error: "Endpoint required"
        });
      }

      await dbRequest(
        `push_subscriptions?user_id=eq.${encodeURIComponent(user.id)}&endpoint=eq.${encodeURIComponent(endpoint)}`,
        {
          method: "DELETE"
        }
      );

      return res.json({ success: true });

    } catch (error) {
      console.error(
        "Push unsubscribe error:",
        error.message
      );

      return res.status(500).json({
        error: "Could not unsubscribe"
      });
    }
  });

  // ===================================
  // SEND TEST NOTIFICATION TO CURRENT USER
  // ===================================

  app.post("/api/push/test", async (req, res) => {
    try {
      const user = await verifyUser(req);

      if (!user) {
        return res.status(401).json({
          error: "Login required"
        });
      }

      if (!pushReady) {
        return res.status(503).json({
          error: "Push system unavailable"
        });
      }

      const rows = await dbRequest(
        `push_subscriptions?select=id,subscription&user_id=eq.${encodeURIComponent(user.id)}`
      );

      if (!rows.length) {
        return res.status(404).json({
          error: "No active subscription found"
        });
      }

      const payload = JSON.stringify({
        title: "ETHIO JIHAD",
        body: "የPush Notification ሙከራ በትክክል ተልኳል።",
        url: "/"
      });

      const results = await Promise.allSettled(
        rows.map(row =>
          webpush.sendNotification(
            row.subscription,
            payload
          )
        )
      );

      const successful = results.some(
        result => result.status === "fulfilled"
      );

      if (!successful) {
        return res.status(502).json({
          error: "Notification delivery failed"
        });
      }

      return res.json({
        success: true,
        message: "Test notification sent"
      });

    } catch (error) {
      console.error(
        "Push test error:",
        error.message
      );

      return res.status(500).json({
        error: "Test notification failed"
      });
    }
  });

  // ===================================
  // SEND NOTIFICATION TO SUBSCRIBED USERS
  // ===================================

  async function sendPushToAll(
    payload,
    excludeUserId = null
  ) {
    if (!pushReady) {
      return;
    }

    try {
      const rows = await dbRequest(
        "push_subscriptions?select=id,user_id,subscription"
      );

      const targets = rows.filter(
        row => row.user_id !== excludeUserId
      );

      await Promise.allSettled(
        targets.map(async row => {
          try {
            await webpush.sendNotification(
              row.subscription,
              JSON.stringify(payload)
            );

          } catch (error) {
            console.error(
              "Push delivery error:",
              error.statusCode || error.message
            );

            // Remove expired subscriptions.
            if (
              error.statusCode === 404 ||
              error.statusCode === 410
            ) {
              try {
                await dbRequest(
                  `push_subscriptions?id=eq.${encodeURIComponent(row.id)}`,
                  { method: "DELETE" }
                );
              } catch (deleteError) {
                console.error(
                  "Expired subscription cleanup failed:",
                  deleteError.message
                );
              }
            }
          }
        })
      );

    } catch (error) {
      console.error(
        "Send push error:",
        error.message
      );
    }
  }

  return sendPushToAll;
}

module.exports = registerPushRoutes;
