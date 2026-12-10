import { ImageResponse } from "next/og";
import { getCollectionBySlug } from "@/lib/server/collections";

export const runtime = "nodejs";
export const alt = "Contribution on Kolekt";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// The default image font has no ₦ sign, so draw it: an N with two bars through it.
function Naira({ size }: { size: number }) {
  const bar = { position: "absolute" as const, left: 0, right: 0, height: Math.max(4, size / 14), background: "white" };
  return (
    <div style={{ display: "flex", position: "relative", marginRight: size / 8 }}>
      <div style={{ display: "flex" }}>N</div>
      <div style={{ ...bar, top: size * 0.4 }} />
      <div style={{ ...bar, top: size * 0.6 }} />
    </div>
  );
}
const num = (n: number) => Number(n || 0).toLocaleString("en-NG");

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const c = await getCollectionBySlug(slug).catch(() => null);

  const title = c?.title ?? "Kolekt";
  const by = c?.organisation || c?.organiser_name || "";
  const amountValue = c && c.collection_type === "fixed" && c.fixed_amount ? Number(c.fixed_amount) : null;
  const targetValue = c && !amountValue && c.target_amount ? Number(c.target_amount) : null;
  const deadline = c?.deadline
    ? new Date(String(c.deadline).slice(0, 10) + "T12:00:00+01:00").toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" })
    : "";
  const closed = c?.status === "closed";

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 72, background: "linear-gradient(135deg, #5B2EE0 0%, #9468EE 100%)", color: "white" }}>
        <div style={{ display: "flex", fontSize: 34, fontWeight: 700, opacity: 0.9 }}>Kolekt</div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          {by ? <div style={{ display: "flex", fontSize: 36, opacity: 0.85, marginBottom: 12 }}>{by}</div> : null}
          <div style={{ display: "flex", fontSize: title.length > 40 ? 64 : 84, fontWeight: 800, lineHeight: 1.05 }}>{title.slice(0, 80)}</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", alignItems: "center", fontSize: 72, fontWeight: 800 }}>
              {amountValue ? (<><Naira size={72} />{num(amountValue)}</>) : targetValue ? (<>Target&nbsp;<Naira size={72} />{num(targetValue)}</>) : "Pay what you can"}
            </div>
            {deadline ? <div style={{ display: "flex", fontSize: 30, opacity: 0.85 }}>{closed ? "Closed" : `Pay by ${deadline}`}</div> : null}
          </div>
          <div style={{ display: "flex", background: "white", color: "#5B2EE0", fontSize: 36, fontWeight: 800, padding: "20px 36px", borderRadius: 24 }}>
            {closed ? "Collection closed" : "Pay securely"}
          </div>
        </div>
      </div>
    ),
    size,
  );
}
