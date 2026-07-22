import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "SYNC_BATCH_TO_SUPABASE") {
    uploadBatchToSupabase(request.payload).then((res) => sendResponse(res));
    return true;
  }
});

async function uploadBatchToSupabase({ title, pages }) {
  const result = await chrome.storage.local.get(["sb_session"]);
  const session = result.sb_session;

  if (!session || !session.access_token) {
    return { success: false, error: "User not logged in" };
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${session.access_token}` } },
  });

  const userId = session.user.id;

  try {
    let { data: existingScore } = await supabase
      .from("scores")
      .select("id")
      .eq("user_id", userId)
      .eq("title", title)
      .single();

    let scoreId = existingScore?.id;

    if (!scoreId) {
      const { data: newScore, error: createError } = await supabase
        .from("scores")
        .insert([{ user_id: userId, title }])
        .select()
        .single();

      if (createError) throw createError;
      scoreId = newScore.id;
    }

    const pageRows = Object.entries(pages).map(([pageNum, svgContent]) => ({
      score_id: scoreId,
      user_id: userId,
      page_number: parseInt(pageNum, 10),
      svg_content: svgContent,
    }));

    const { error: pagesError } = await supabase
      .from("pages")
      .upsert(pageRows, { onConflict: "score_id,page_number" });

    if (pagesError) throw pagesError;

    return { success: true, scoreId };
  } catch (err) {
    console.error("[Background Sync Error]:", err);
    return { success: false, error: err.message };
  }
}
