import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

// Manifest V3 forbids loading remotely hosted code, so the Supabase JS client
// cannot be imported from a CDN here. Talk to the Supabase REST API directly.

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "SYNC_BATCH_TO_SUPABASE") {
    uploadBatchToSupabase(request.payload).then((res) => sendResponse(res));
    return true;
  }
});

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
