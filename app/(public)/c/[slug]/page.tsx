import type { Metadata } from "next";
import { appUrl } from "@/lib/server/app-url";
import {
  getCollectionBySlug,
  isOpen,
  toCollection,
} from "@/lib/server/collections";
import { publicSupporters, rosterProgress } from "@/lib/server/members";
import ContributeForm from "./contribute-form";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const c = await getCollectionBySlug(slug);
  if (!c) return { title: "Collection not found · Kolekt" };
  const by = c.organisation || c.organiser_name || "";
  const amount =
    c.collection_type === "fixed" && c.fixed_amount
      ? `₦${Number(c.fixed_amount).toLocaleString("en-NG")}`
      : c.target_amount
        ? `target ₦${Number(c.target_amount).toLocaleString("en-NG")}`
        : "";
  const deadline = c.deadline
    ? new Date(
        String(c.deadline).slice(0, 10) + "T12:00:00+01:00",
      ).toLocaleDateString("en-NG", { day: "numeric", month: "short" })
    : "";
  const title = `${c.title}${by ? ` · ${by}` : ""}`;
  const description = [
    c.status === "closed"
      ? "This collection is closed."
      : `Contribute${amount ? ` ${amount}` : ""}${by ? ` to ${by}` : ""}${deadline ? `, pay by ${deadline}` : ""}.`,
    "Pay securely in a minute. No account needed.",
  ].join(" ");
  return {
    title,
    description,
    openGraph: { title, description, siteName: "Kolekt", type: "website" },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function PublicCollectionPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const row = await getCollectionBySlug(slug);
  if (!row)
    return <ContributeForm collection={null} progress={null} supporters={[]} />;
  const [progress, supporters] = await Promise.all([
    rosterProgress(row.id),
    row.show_public_names !== false && isOpen(row)
      ? publicSupporters(row.id)
      : Promise.resolve([]),
  ]);
  return (
    <ContributeForm
      collection={toCollection(row, await appUrl())}
      progress={progress}
      supporters={supporters}
    />
  );
}
