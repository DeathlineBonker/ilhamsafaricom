// Slice 8: visibility-driven SEO decisions, pure + tested.
export function robotsFor(visibility: string, indexable: boolean): string | undefined {
  return visibility === "private" || !indexable ? "noindex, nofollow" : undefined;
}
export function communityJsonLd(o: {
  name: string; description: string; url: string; image?: string | null;
  memberCount: number; priceLabel?: string;
  rating?: { average: number; count: number } | null;
}) {
  const ld: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: o.name,
    description: o.description,
    url: o.url,
    ...(o.image ? { image: o.image, logo: o.image } : {}),
    memberOf: undefined,
    interactionStatistic: {
      "@type": "InteractionCounter",
      interactionType: "https://schema.org/JoinAction",
      userInteractionCount: o.memberCount,
    },
  };
  delete ld.memberOf;
  if (o.rating && o.rating.count > 0) {
    ld.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: Number(o.rating.average.toFixed(1)),
      reviewCount: o.rating.count,
      bestRating: 5, worstRating: 1,
    };
  }
  return ld;
}
export function postJsonLd(o: { title: string; body: string; url: string; author: string; datePublished: string }) {
  return {
    "@context": "https://schema.org", "@type": "DiscussionForumPosting",
    headline: o.title, text: o.body.slice(0, 500), url: o.url,
    author: { "@type": "Person", name: o.author || "Member" },
    datePublished: o.datePublished,
  };
}
export function robotsTxt(origin: string, visibility: string): string {
  const lines = ["User-agent: *"];
  if (visibility === "private") lines.push("Disallow: /community/");
  lines.push("Disallow: /_emdash/", `Sitemap: ${origin}/sitemap.xml`, "");
  return lines.join("\n");
}
