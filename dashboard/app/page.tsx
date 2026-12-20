"use client";

import { useState, useEffect } from "react";
import { createClient } from "@supabase/supabase-js";
import JSZip from "jszip";

interface Page {
  id: string;
  score_id: string;
  page_number: number;
  svg_content: string;
  instrument_name?: string | null;
}

interface Score {
  id: string;
  title: string;
  created_at: string;
  split_by_instrument?: boolean | null;
  pages: Page[];
}

type ExportMode = "full" | "instrument";

function getSupabaseClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    return null;
  }

  return createClient(supabaseUrl, supabaseAnonKey);
}

export default function Dashboard() {
  const [scores, setScores] = useState<Score[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [exportMode, setExportMode] = useState<ExportMode>("full");

  useEffect(() => {
    fetchScores();
  }, []);

  async function fetchScores() {
    const supabase = getSupabaseClient();

    if (!supabase) {
      setScores([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    const { data, error } = await supabase
      .from("scores")
      .select("*, pages(*)")
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Error fetching scores:", error.message);
    } else if (data) {
      setScores(data as Score[]);
    }
    setLoading(false);
  }

  function renderSvgToCanvas(svgContent: string) {
    return new Promise<HTMLCanvasElement>((resolve, reject) => {
      const parser = new DOMParser();
      const svgDoc = parser.parseFromString(svgContent, "image/svg+xml");
      const svgElement = svgDoc.documentElement;
      const serializer = new XMLSerializer();
      const svgText = serializer.serializeToString(svgElement);
      const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const img = new Image();

      img.onload = () => {
        const canvas = document.createElement("canvas");
        const width = img.naturalWidth || 595;
        const height = img.naturalHeight || 841;
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");

        if (!ctx) {
          URL.revokeObjectURL(url);
          reject(new Error("Could not create canvas context"));
          return;
        }

        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        URL.revokeObjectURL(url);
        resolve(canvas);
      };

      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("Failed to render SVG"));
      };

      img.src = url;
    });
  }

  type Band = { top: number; bottom: number };
  type PageRender = { canvas: HTMLCanvasElement; bands: Band[] };

  async function renderPage(
    page: Page,
    cache: Map<string, Promise<PageRender>>,
  ) {
    let entry = cache.get(page.id);
    if (!entry) {
      entry = (async () => {
        const canvas = await renderSvgToCanvas(page.svg_content);
        return { canvas, bands: detectStaffBands(canvas) };
      })();
      cache.set(page.id, entry);
    }
    return entry;
  }

  function detectStaffBands(canvas: HTMLCanvasElement): Band[] {
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) return [];

      const { width, height } = canvas;
      const imageData = ctx.getImageData(0, 0, width, height).data;
      const rowHits: number[] = [];

      for (let y = 0; y < height; y += 2) {
        let darkPixels = 0;
        for (let x = 0; x < width; x += 2) {
          const idx = (y * width + x) * 4;
          const r = imageData[idx];
          const g = imageData[idx + 1];
          const b = imageData[idx + 2];
          const luminance = (r + g + b) / 3;
          if (luminance < 210) {
            darkPixels += 1;
          }
        }

        if (darkPixels > width * 0.15) {
          rowHits.push(y);
        }
      }

      if (rowHits.length === 0) return [];

      const ranges: Array<[number, number]> = [];
      let start = rowHits[0];
      let prev = rowHits[0];

      for (let i = 1; i < rowHits.length; i++) {
        const current = rowHits[i];
        if (current - prev <= 6) {
          prev = current;
          continue;
        }

        if (current - start >= 6) {
          ranges.push([start, prev]);
        }
        start = current;
        prev = current;
      }

      if (rowHits[rowHits.length - 1] - start >= 6) {
        ranges.push([start, rowHits[rowHits.length - 1]]);
      }

      const merged: Array<[number, number]> = [];
      for (const [top, bottom] of ranges) {
        if (!merged.length) {
          merged.push([top, bottom]);
          continue;
        }

        const last = merged[merged.length - 1];
        if (top - last[1] <= 18) {
          last[1] = Math.max(last[1], bottom);
        } else {
          merged.push([top, bottom]);
        }
      }

      return merged.map(([top, bottom]) => ({
        top: Math.max(0, top - 8),
        bottom: Math.min(height, bottom + 8),
      }));
    } catch {
      return [];
    }
  }

  async function buildInstrumentGroups(
    pages: Page[],
    cache: Map<string, Promise<PageRender>>,
  ) {
    const sortedPages = [...pages].sort(
      (a, b) => a.page_number - b.page_number,
    );
    const groupMap = new Map<number, Page[]>();

    for (const page of sortedPages) {
      let bands: Band[] = [];
      try {
        ({ bands } = await renderPage(page, cache));
      } catch {
        bands = [];
      }
      if (bands.length === 0) {
        const existing = groupMap.get(0) || [];
        existing.push(page);
        groupMap.set(0, existing);
        continue;
      }

      for (let bandIndex = 0; bandIndex < bands.length; bandIndex += 1) {
        const existing = groupMap.get(bandIndex) || [];
        existing.push(page);
        groupMap.set(bandIndex, existing);
      }
    }

    const groups = [...groupMap.entries()]
      .filter(([, groupPages]) => groupPages.length > 0)
      .map(([labelIndex, groupPages]) => ({
        label: `Instrument ${String(labelIndex + 1).padStart(2, "0")}`,
        pages: groupPages,
      }));

    return groups.length > 1
      ? groups
      : [{ label: "default", pages: sortedPages }];
  }

  async function generatePdf(score: Score, mode: ExportMode = exportMode) {
    if (!score.pages || score.pages.length === 0) {
      return alert("No SVG pages found for this score.");
    }

    setDownloadingId(score.id);

    try {
      const { jsPDF } = await import("jspdf");
      await import("svg2pdf.js");

      const sortedPages = [...score.pages].sort(
        (a, b) => a.page_number - b.page_number,
      );
      const renderCache = new Map<string, Promise<PageRender>>();
      const instrumentGroups =
        mode === "instrument"
          ? await buildInstrumentGroups(sortedPages, renderCache)
          : [];

      if (mode === "instrument" && instrumentGroups.length <= 1) {
        alert(
          "Could not detect separate instrument staves; exporting the full score instead.",
        );
      }

      if (mode === "instrument" && instrumentGroups.length > 1) {
        const zip = new JSZip();
        const archiveFolder = zip.folder(
          `${String(score.title).trim() || "score"} - instruments`,
        );

        for (let i = 0; i < instrumentGroups.length; i++) {
          const group = instrumentGroups[i];
          const bandPages = [...group.pages].sort(
            (a, b) => a.page_number - b.page_number,
          );

          const pageImages: { src: string; width: number; height: number }[] =
            [];
          for (const page of bandPages) {
            const { canvas, bands } = await renderPage(page, renderCache);
            const bandIndex = Math.min(i, Math.max(0, bands.length - 1));
            const targetBand = bands[bandIndex] || {
              top: 0,
              bottom: canvas.height,
            };
            const margin = 18;
            const cropTop = Math.max(0, targetBand.top - margin);
            const cropBottom = Math.min(
              canvas.height,
              targetBand.bottom + margin,
            );
            const cropHeight = cropBottom - cropTop;
            if (cropHeight <= 0) continue;

            const cropCanvas = document.createElement("canvas");
            cropCanvas.width = canvas.width;
            cropCanvas.height = cropHeight;
            const cropCtx = cropCanvas.getContext("2d");

            if (cropCtx) {
              cropCtx.drawImage(
                canvas,
                0,
                cropTop,
                canvas.width,
                cropHeight,
                0,
                0,
                canvas.width,
                cropHeight,
              );
              pageImages.push({
                src: cropCanvas.toDataURL("image/png"),
                width: cropCanvas.width,
                height: cropCanvas.height,
              });
            }
          }

          if (pageImages.length === 0) continue;

          const first = pageImages[0];
          const doc = new jsPDF({
            unit: "px",
            format: [first.width, first.height],
            orientation: first.width > first.height ? "landscape" : "portrait",
          });

          pageImages.forEach((image, pageIndex) => {
            if (pageIndex > 0) {
              doc.addPage(
                [image.width, image.height],
                image.width > image.height ? "landscape" : "portrait",
              );
            }

            doc.addImage(
              image.src,
              "PNG",
              0,
              0,
              image.width,
              image.height,
              undefined,
              "FAST",
            );
          });

          const safeLabel = String(group.label)
            .replace(/[^a-zA-Z0-9-_ ]/g, "")
            .trim();
          const fileName = `${safeLabel || `instrument-${i + 1}`}.pdf`;
          const pdfBlob = doc.output("blob");
          archiveFolder?.file(fileName, pdfBlob);
        }

        const zipBlob = await zip.generateAsync({ type: "blob" });
        const zipUrl = URL.createObjectURL(zipBlob);
        const anchor = document.createElement("a");
        anchor.href = zipUrl;
        anchor.download = `${String(score.title).trim() || "score"} - instruments.zip`;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(zipUrl), 10_000);
        return;
      }

      let doc: InstanceType<typeof jsPDF> | null = null;

      for (let i = 0; i < sortedPages.length; i++) {
        const page = sortedPages[i];
        const parser = new DOMParser();
        const svgDoc = parser.parseFromString(
          page.svg_content,
          "image/svg+xml",
        );
        const svgElement = svgDoc.documentElement;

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
    <main className="dashboard-shell">
      <div className="dashboard-noise" aria-hidden="true" />

      <section className="topbar panel">
        <div>
          <p className="eyebrow">MuseScore workspace</p>
          <h1>Saved sheet music</h1>
        </div>

        <button className="refresh-button" onClick={fetchScores}>
          Refresh
        </button>
      </section>

      <section className="info-grid">
        <div className="panel stat-card glow-card">
          <span className="stat-label">Scores</span>
          <strong>{scores.length}</strong>
        </div>
        <div className="panel stat-card">
          <span className="stat-label">Pages captured</span>
          <strong>
            {scores.reduce(
              (total, score) => total + (score.pages?.length || 0),
              0,
            )}
          </strong>
        </div>
        <div className="panel stat-card">
          <span className="stat-label">Default export</span>
          <div className="segmented-control" aria-label="Export mode selection">
            <button
              className={exportMode === "full" ? "active" : ""}
              onClick={() => setExportMode("full")}
            >
              Full score
            </button>
            <button
              className={exportMode === "instrument" ? "active" : ""}
              onClick={() => setExportMode("instrument")}
            >
              By instrument
            </button>
          </div>
        </div>
      </section>

      <section className="panel list-panel">
        <div className="panel-header">
          <div>
            <p className="eyebrow">Library</p>
            <h2>Recent captures</h2>
          </div>
        </div>

        {loading ? (
          <div className="empty-state">
            <div className="loading-orb" aria-hidden="true" />
            <p>Loading scores…</p>
          </div>
        ) : scores.length === 0 ? (
          <div className="empty-state">
            <p>
              No scores saved yet. Capture a score with the extension to begin.
            </p>
          </div>
        ) : (
          <div className="score-list">
            {scores.map((score) => (
              <article key={score.id} className="score-card panel">
                <div className="score-meta">
                  <span className="score-tag">
                    {score.pages?.length || 0} pages
                  </span>
                  <h3>{score.title}</h3>
                </div>

                <div className="score-actions">
                  <button
                    className="secondary-button compact"
                    onClick={() => generatePdf(score, "full")}
                    disabled={downloadingId === score.id}
                  >
                    {downloadingId === score.id ? (
                      <>
                        <span className="button-spinner" aria-hidden="true" />
                        Generating…
                      </>
                    ) : (
                      "Full score"
                    )}
                  </button>
                  <button
                    className="primary-button compact"
                    onClick={() => generatePdf(score, "instrument")}
                    disabled={downloadingId === score.id}
                  >
                    {downloadingId === score.id ? (
                      <>
                        <span className="button-spinner" aria-hidden="true" />
                        Exporting…
                      </>
                    ) : (
                      "Split by instrument"
                    )}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
