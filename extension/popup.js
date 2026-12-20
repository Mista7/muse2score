// extension/popup.js
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

// Top-level variable declarations to guarantee global scope within this module
let currentBatch = null;

const authSection = document.getElementById("auth-section");
const userSection = document.getElementById("user-section");
const userEmail = document.getElementById("user-email");
const scoreTitleEl = document.getElementById("score-title");
const pageCountEl = document.getElementById("page-count");
const statusMsg = document.getElementById("status-msg");

async function getStoredSession() {
  const result = await chrome.storage.local.get(["sb_session"]);
  return result.sb_session || null;
}

async function updateUi() {
  const session = await getStoredSession();

  if (session && session.user) {
    if (authSection) authSection.classList.add("hidden");
    if (userSection) userSection.classList.remove("hidden");
    if (userEmail) userEmail.innerText = `Logged in: ${session.user.email}`;

    // Load active score batch from Chrome Storage
    chrome.storage.local.get(["activeBatch"], (result) => {
      currentBatch = result.activeBatch || null;
      if (currentBatch && currentBatch.pages) {
        const count = Object.keys(currentBatch.pages).length;
        if (scoreTitleEl)
          scoreTitleEl.innerText = currentBatch.title || "Active Score";
        if (pageCountEl) pageCountEl.innerText = `Captured pages: ${count}`;
      } else {
        if (scoreTitleEl) scoreTitleEl.innerText = "No Pages Captured";
        if (pageCountEl) pageCountEl.innerText = "Captured pages: 0";
      }
    });
  } else {
    if (authSection) authSection.classList.remove("hidden");
    if (userSection) userSection.classList.add("hidden");
  }
}

// Google OAuth Sign In
const googleBtn = document.getElementById("google-login-btn");
if (googleBtn) {
  googleBtn.addEventListener("click", async () => {
    if (statusMsg) statusMsg.innerText = "Launching Google Auth...";

    try {
      const redirectUri = chrome.identity.getRedirectURL();
      const authUrl = `${SUPABASE_URL}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectUri)}`;

      chrome.identity.launchWebAuthFlow(
        {
          url: authUrl,
          interactive: true,
        },
        async (callbackUrl) => {
          if (chrome.runtime.lastError) {
            console.error("[Auth Error]:", chrome.runtime.lastError);
            if (statusMsg)
              statusMsg.innerText = `Error: ${chrome.runtime.lastError.message}`;
            return;
          }

          if (!callbackUrl) {
            if (statusMsg) statusMsg.innerText = "Login canceled.";
            return;
          }

          if (statusMsg) statusMsg.innerText = "Authenticating session...";
          const url = new URL(callbackUrl);

          const hashParams = new URLSearchParams(url.hash.substring(1));
          const code = url.searchParams.get("code") || hashParams.get("code");
          const accessToken =
            url.searchParams.get("access_token") ||
            hashParams.get("access_token");
          const refreshToken =
            url.searchParams.get("refresh_token") ||
            hashParams.get("refresh_token");

          if (accessToken) {
            const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
              headers: {
                Authorization: `Bearer ${accessToken}`,
                apikey: SUPABASE_ANON_KEY,
              },
            });
            if (!userRes.ok) {
              if (statusMsg)
                statusMsg.innerText = "Auth Error: could not load user profile";
              return;
            }
            const userData = await userRes.json();
            const expiresIn = parseInt(
              url.searchParams.get("expires_in") ||
                hashParams.get("expires_in") ||
                "3600",
              10,
            );
            const expiresAt =
              parseInt(
                url.searchParams.get("expires_at") ||
                  hashParams.get("expires_at") ||
                  "0",
                10,
              ) || Math.floor(Date.now() / 1000) + expiresIn;

            const sessionData = {
              access_token: accessToken,
              refresh_token: refreshToken,
              expires_at: expiresAt,
              user: userData,
            };

            await chrome.storage.local.set({ sb_session: sessionData });
            if (statusMsg) statusMsg.innerText = "Login successful!";
            updateUi();
          } else if (code) {
            const response = await fetch(
              `${SUPABASE_URL}/auth/v1/token?grant_type=authorization_code`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  apikey: SUPABASE_ANON_KEY,
                },
                body: JSON.stringify({ auth_code: code }),
              },
            );

            const data = await response.json();

            if (data.access_token) {
              await chrome.storage.local.set({ sb_session: data });
              if (statusMsg) statusMsg.innerText = "Login successful!";
              updateUi();
            } else {
              if (statusMsg)
                statusMsg.innerText = `Auth Error: ${data.error_description || "Token exchange failed"}`;
            }
          } else {
            if (statusMsg)
              statusMsg.innerText = "No auth credentials returned.";
          }
        },
      );
    } catch (err) {
      console.error("[Click Exception]:", err);
      if (statusMsg) statusMsg.innerText = `Exception: ${err.message}`;
    }
  });
}

// Manual Sync & Scaled PDF Download
const syncBtn = document.getElementById("sync-btn");
if (syncBtn) {
  syncBtn.addEventListener("click", async () => {
    if (
      !currentBatch ||
      !currentBatch.pages ||
      Object.keys(currentBatch.pages).length === 0
    ) {
      return alert(
        "No pages captured yet! Scroll through a score on MuseScore first.",
      );
    }

    if (statusMsg) statusMsg.innerText = "1/2: Saving pages to Supabase DB...";

    chrome.runtime.sendMessage(
      { action: "SYNC_BATCH_TO_SUPABASE", payload: currentBatch },
      async (response) => {
        if (!response || !response.success) {
          if (statusMsg)
            statusMsg.innerText = `Sync failed: ${response?.error || "Unknown error"}`;
          return;
        }

        if (statusMsg) statusMsg.innerText = "2/2: Generating PDF file...";

        try {
          const sortedPages = Object.entries(currentBatch.pages).sort(
            (a, b) => parseInt(a[0], 10) - parseInt(b[0], 10),
          );

          const { jsPDF } = window.jspdf;
          let doc = null;

          for (let i = 0; i < sortedPages.length; i++) {
            const [pageNum, svgContent] = sortedPages[i];
            const parser = new DOMParser();
            const svgDoc = parser.parseFromString(svgContent, "image/svg+xml");
            const svgElement = svgDoc.documentElement;

            // Extract viewBox/dimensions to prevent cropping
            let viewBox = svgElement.getAttribute("viewBox");
            let svgWidth = parseFloat(svgElement.getAttribute("width"));
            let svgHeight = parseFloat(svgElement.getAttribute("height"));

            if (viewBox) {
              const parts = viewBox.split(/[\s,]+/).map(parseFloat);
              if (parts.length === 4) {
                svgWidth = parts[2];
                svgHeight = parts[3];
              }
            }

            svgWidth = svgWidth || 595.28;
            svgHeight = svgHeight || 841.89;

            if (i === 0) {
              doc = new jsPDF({
                unit: "pt",
                format: [svgWidth, svgHeight],
                orientation: svgWidth > svgHeight ? "landscape" : "portrait",
              });
            } else {
              doc.addPage(
                [svgWidth, svgHeight],
                svgWidth > svgHeight ? "landscape" : "portrait",
              );
            }

            await doc.svg(svgElement, {
              x: 0,
              y: 0,
              width: svgWidth,
              height: svgHeight,
            });
          }

          doc.save(`${currentBatch.title}.pdf`);
          if (statusMsg)
            statusMsg.innerText = "Done! PDF downloaded & saved to Dashboard.";
        } catch (pdfErr) {
          console.error("PDF generation failed:", pdfErr);
          if (statusMsg)
            statusMsg.innerText = "DB synced, but local PDF download failed.";
        }
      },
    );
  });
}

const clearBtn = document.getElementById("clear-btn");
if (clearBtn) {
  clearBtn.addEventListener("click", () => {
    chrome.storage.local.remove("activeBatch", () => {
      currentBatch = null;
      if (statusMsg) statusMsg.innerText = "Batch cleared.";
      updateUi();
    });
  });
}

const logoutBtn = document.getElementById("logout-btn");
if (logoutBtn) {
  logoutBtn.addEventListener("click", async () => {
    await chrome.storage.local.remove(["sb_session"]);
    if (statusMsg) statusMsg.innerText = "Logged out.";
    updateUi();
  });
}

updateUi();
