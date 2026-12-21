
const CACHE_NAME = "ethio-jihad-pwa-v2";

const APP_FILES = [
  "/",
  "/index.html",
  "/manifest.json",
  "/app-icon.svg"
];

// =====================================
// INSTALL SERVICE WORKER
// =====================================
self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(APP_FILES);
    })
  );

  self.skipWaiting();
});

// =====================================
// ACTIVATE SERVICE WORKER
// =====================================
self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => {
      return Promise.all(
        keys
          .filter(key => key !== CACHE_NAME)
          .map(key => caches.delete(key))
      );
    })
  );

  self.clients.claim();
});

// =====================================
// OFFLINE WEBSITE SUPPORT
// =====================================
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);

  // Do not cache API requests or external services.
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/") ||
    url.pathname === "/config" ||
    url.pathname.startsWith("/telegram/")
  ) {
    return;
  }

  if (request.method !== "GET") {
    return;
  }

  event.respondWith(
    fetch(request)
      .then(response => {
        if (response && response.ok) {
          const copy = response.clone();

          caches.open(CACHE_NAME).then(cache => {
            cache.put(request, copy);
          });
        }

        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);

        if (cached) {
          return cached;
        }

        if (request.mode === "navigate") {
          return (
            await caches.match("/index.html")
          );
        }

        return new Response(
          "Offline",
          {
            status: 503,
            headers: {
              "Content-Type": "text/plain"
            }
          }
        );
      })
  );
});

// =====================================
// RECEIVE PUSH NOTIFICATION
// =====================================
self.addEventListener("push", event => {
  let data = {
    title: "ETHIO JIHAD",
    body: "አዲስ መልዕክት አለ።",
    url: "/"
  };

  try {
    if (event.data) {
      data = {
        ...data,
        ...event.data.json()
      };
    }
  } catch (error) {
    console.error("Push data error:", error);
  }

  event.waitUntil(
    self.registration.showNotification(
      data.title || "ETHIO JIHAD",
      {
        body: data.body || "አዲስ መልዕክት አለ።",
        icon: "/app-icon.svg",
        badge: "/app-icon.svg",
        data: {
          url: data.url || "/"
        }
      }
    )
  );
});

// =====================================
// OPEN WEBSITE WHEN NOTIFICATION IS TAPPED
// =====================================
self.addEventListener("notificationclick", event => {
  event.notification.close();

  const targetUrl =
    event.notification.data?.url || "/";

  event.waitUntil(
    self.clients.matchAll({
      type: "window",
      includeUncontrolled: true
    }).then(clientList => {

      for (const client of clientList) {
        if ("focus" in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }

      return self.clients.openWindow(targetUrl);
    })
  );
});
 
