import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

// Manifest V3 forbids loading remotely hosted code, so the Supabase JS client
// cannot be imported from a CDN here. Talk to the Supabase REST API directly.

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "SYNC_BATCH_TO_SUPABASE") {
    uploadBatchToSupabase(request.payload).then((res) => sendResponse(res));
    return true;
  }
  if (request.action === "GOOGLE_LOGIN") {
    signInWithGoogle().then((res) => sendResponse(res));
    return true;
  }
});

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function createPkcePair() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

async function fetchUser(accessToken) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      apikey: SUPABASE_ANON_KEY,
    },
  });
  if (!res.ok) throw new Error(`Could not load user profile (${res.status})`);
  return res.json();
}

// Runs here rather than in the popup, which Chrome closes when the Google
// window opens. Uses the PKCE flow: Supabase returns ?code=..., which is
// exchanged for a session together with the verifier.
async function signInWithGoogle() {
  try {
    const redirectUri = chrome.identity.getRedirectURL();
    const { verifier, challenge } = await createPkcePair();
    const authUrl =
      `${SUPABASE_URL}/auth/v1/authorize?provider=google` +
      `&redirect_to=${encodeURIComponent(redirectUri)}` +
      `&code_challenge=${challenge}&code_challenge_method=s256`;

    const callbackUrl = await chrome.identity.launchWebAuthFlow({
      url: authUrl,
      interactive: true,
    });
    if (!callbackUrl) return { success: false, error: "Login canceled" };

    const url = new URL(callbackUrl);
    const hash = new URLSearchParams(url.hash.substring(1));
    const param = (k) => url.searchParams.get(k) || hash.get(k);

    if (param("error")) {
      return {
        success: false,
        error: param("error_description") || param("error"),
      };
    }

    let session;
    const code = param("code");
    if (code) {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=pkce`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
      });
      const data = await res.json();
      if (!res.ok || !data.access_token) {
        return {
          success: false,
          error: data.error_description || data.msg || "Token exchange failed",
        };
      }
      session = data;
    } else if (param("access_token")) {
      session = {
        access_token: param("access_token"),
        refresh_token: param("refresh_token"),
        expires_in: parseInt(param("expires_in") || "3600", 10),
        expires_at: parseInt(param("expires_at") || "0", 10) || undefined,
      };
    } else {
      return {
        success: false,
        error:
          "No credentials returned. Check that this redirect URL is allowed in Supabase: " +
          redirectUri,
      };
    }

    if (!session.user) session.user = await fetchUser(session.access_token);
    session.expires_at =
      session.expires_at ||
      Math.floor(Date.now() / 1000) + (session.expires_in || 3600);

    await chrome.storage.local.set({ sb_session: session });
    return { success: true };
  } catch (err) {
    console.error("[Auth Error]:", err);
    return { success: false, error: err.message };
  }
}

async function refreshSession(session) {
  if (!session.refresh_token) return null;

  const res = await fetch(
    `${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    },
  );
  if (!res.ok) return null;

  const data = await res.json();
  if (!data.access_token) return null;

  const refreshed = {
    ...session,
    ...data,
    expires_at:
      data.expires_at ||
      Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
  };
  await chrome.storage.local.set({ sb_session: refreshed });
  return refreshed;
}

async function getValidSession() {
  const { sb_session: session } = await chrome.storage.local.get([
    "sb_session",
  ]);
  if (!session || !session.access_token) return null;

  const now = Math.floor(Date.now() / 1000);
  if (session.expires_at && session.expires_at - 60 < now) {
    return refreshSession(session);
  }
  return session;
}

async function rest(session, path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${session.access_token}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });

  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new Error(body?.message || `Request failed (${res.status})`);
  }
  return body;
}

async function uploadBatchToSupabase({ title, pages }) {
  const session = await getValidSession();

  if (!session) {
    return { success: false, error: "User not logged in" };
  }

  const userId = session.user?.id;
  if (!userId) {
    return { success: false, error: "Session has no user; log in again" };
  }

  try {
    const existing = await rest(
      session,
      `scores?select=id&user_id=eq.${encodeURIComponent(userId)}` +
        `&title=eq.${encodeURIComponent(title)}&limit=1`,
    );

    let scoreId = existing?.[0]?.id;

    if (!scoreId) {
      const created = await rest(session, "scores", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify([{ user_id: userId, title }]),
      });
      scoreId = created?.[0]?.id;
      if (!scoreId) throw new Error("Score was not created");
    }

    const pageRows = Object.entries(pages).map(([pageNum, svgContent]) => ({
      score_id: scoreId,
      user_id: userId,
      page_number: parseInt(pageNum, 10),
      svg_content: svgContent,
    }));

    await rest(session, "pages?on_conflict=score_id,page_number", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(pageRows),
    });

    return { success: true, scoreId };
  } catch (err) {
    console.error("[Background Sync Error]:", err);
    return { success: false, error: err.message };
  }
}
