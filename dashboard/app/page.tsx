// dashboard/app/page.tsx
"use client";

import { useState, useEffect } from "react";
import { createClient } from "@supabase/supabase-js";
import { jsPDF } from "jspdf";
import "svg2pdf.js";

// Define TypeScript interfaces for your Supabase tables
interface Page {
  id: string;
  score_id: string;
  page_number: number;
  svg_content: string;
}

interface Score {
  id: string;
  title: string;
  created_at: string;
  pages: Page[];
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
const supabase = createClient(supabaseUrl, supabaseAnonKey);

export default function Dashboard() {
  const [scores, setScores] = useState<Score[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  useEffect(() => {
    fetchScores();
  }, []);

  async function fetchScores() {
    setLoading(true);
    const { data, error } = await supabase
      .from("scores")
      .select("*, pages(id, score_id, page_number, svg_content)")
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Error fetching scores:", error.message);
    } else if (data) {
      setScores(data as Score[]);
    }
    setLoading(false);
  }

  async function generatePdf(score: Score) {
    if (!score.pages || score.pages.length === 0) {
      return alert("No SVG pages found for this score.");
    }

    setDownloadingId(score.id);

    try {
      // Sort pages by page_number ascending
      const sortedPages = [...score.pages].sort(
        (a, b) => a.page_number - b.page_number,
      );
      let doc: jsPDF | null = null;

      for (let i = 0; i < sortedPages.length; i++) {
        const page = sortedPages[i];
        const parser = new DOMParser();
        const svgDoc = parser.parseFromString(
          page.svg_content,
          "image/svg+xml",
        );
        const svgElement = svgDoc.documentElement;

        // Extract viewBox or native dimensions to match page size 1:1
        const viewBox = svgElement.getAttribute("viewBox");
        let svgWidth = parseFloat(svgElement.getAttribute("width") || "0");
        let svgHeight = parseFloat(svgElement.getAttribute("height") || "0");

        if (viewBox) {
          const parts = viewBox.split(/[\s,]+/).map(parseFloat);
          if (parts.length === 4) {
            svgWidth = parts[2];
            svgHeight = parts[3];
          }
        }

        // Standard A4 dimensions in points as fallback
        svgWidth = svgWidth || 595.28;
        svgHeight = svgHeight || 841.89;

        const orientation = svgWidth > svgHeight ? "landscape" : "portrait";

        if (i === 0) {
          doc = new jsPDF({
            unit: "pt",
            format: [svgWidth, svgHeight],
            orientation,
          });
        } else if (doc) {
          doc.addPage([svgWidth, svgHeight], orientation);
        }

        if (doc) {
          await doc.svg(svgElement, {
            x: 0,
            y: 0,
            width: svgWidth,
            height: svgHeight,
          });
        }
      }

      if (doc) {
        doc.save(`${score.title}.pdf`);
      }
    } catch (err) {
      console.error("PDF Generation Error:", err);
      alert("Failed to compile PDF. Check console for details.");
    } finally {
      setDownloadingId(null);
    }
  }

  return (
    <main
      style={{
        maxWidth: "800px",
        margin: "40px auto",
        padding: "0 20px",
        fontFamily: "system-ui, sans-serif",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "16px",
          border: "1px solid #e2e8f0",
          borderRadius: "8px",
          background: "#ffffff",
          color: "#000000",
        }}
      >
        <h2>My Saved Sheet Music</h2>
        <button
          onClick={fetchScores}
          style={{
            padding: "8px 16px",
            borderRadius: "6px",
            border: "1px solid #ccc",
            cursor: "pointer",
          }}
        >
          Refresh
        </button>
      </div>

      {loading ? (
        <p>Loading scores...</p>
      ) : scores.length === 0 ? (
        <p>No scores saved yet. Capture scores using your extension!</p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          {scores.map((score) => (
            <div
              key={score.id}
              style={{
                display: "flex",
                justify: "space-between",
                alignItems: "center",
                padding: "16px",
                border: "1px solid #e2e8f0",
                borderRadius: "8px",
                background: "#ffffff",
                color: "#000000",
              }}
            >
              <div>
                <h3 style={{ margin: "0 0 6px 0", fontSize: "16px" }}>
                  {score.title}
                </h3>
                <span style={{ fontSize: "13px", color: "#64748b" }}>
                  {score.pages?.length || 0} pages captured
                </span>
              </div>
              <button
                onClick={() => generatePdf(score)}
                disabled={downloadingId === score.id}
                style={{
                  padding: "8px 14px",
                  backgroundColor: "#0284c7",
                  color: "#ffffff",
                  border: "none",
                  borderRadius: "6px",
                  fontWeight: "bold",
                  cursor: "pointer",
                }}
              >
                {downloadingId === score.id
                  ? "Generating PDF..."
                  : "Download PDF"}
              </button>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
