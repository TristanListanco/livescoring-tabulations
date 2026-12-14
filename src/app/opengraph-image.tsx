import { ImageResponse } from "next/og";
import { INTER_REGULAR, INTER_SEMIBOLD } from "@/lib/pdf-fonts";

/*
 * The picture a shared link shows (in a chat, a post), for every page that doesn't have its own: the start page's
 * mark, name and line, on its navy. Drawn once, at build.
 */
export const alt = "Tabulous: judges score on their own phones, and the results update as they score.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const font = (dataUrl: string) => Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", width: "100%", height: "100%", padding: "0 104px", background: "#0b2545", color: "#eef4ed", fontFamily: "Inter" }}>
        {/* The tally mark, as on the start page (TallyMark in components/brand). */}
        <svg width="120" height="120" viewBox="0 0 48 48" fill="none" stroke="#8da9c4" strokeWidth="5" strokeLinecap="round">
          <path d="M12 11v26M20 11v26M28 11v26M36 11v26" />
          <path d="M5.5 33.5 42.5 14.5" />
        </svg>
        <div style={{ marginTop: 28, fontSize: 132, fontWeight: 600, letterSpacing: -4, lineHeight: 1 }}>Tabulous</div>
        <div style={{ marginTop: 32, maxWidth: 900, fontSize: 38, lineHeight: 1.4, color: "#8da9c4" }}>
          Judges score from their own devices. Averages and rankings update on the live results page the moment a score is submitted.
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Inter", data: font(INTER_REGULAR), weight: 400 },
        { name: "Inter", data: font(INTER_SEMIBOLD), weight: 600 },
      ],
    },
  );
}
