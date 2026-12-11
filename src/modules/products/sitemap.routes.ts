import { Router } from "express";
import { primaryClientOrigin } from "../../config/env.js";
import { Category } from "../../models/Category.js";
import { Product } from "../../models/Product.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { visibleVendors } from "./catalog.service.js";

// The website's sitemap, built from the live catalogue. The website is a set of plain files, so it cannot list its own
// products; the build copies this answer to /sitemap (client/scripts/sitemap.mjs). Public, no login.
export const sitemapRouter = Router();

/** A sitemap file may list at most 50,000 addresses. Stay under it so the file is always accepted. */
const MAX_URLS = 45000;

/** The pages that always exist. Private pages (cart, account, dashboards) are left out, like robots.txt. */
export const STATIC_PAGES = ["/", "/search/", "/categories/", "/help/", "/terms/", "/returns/", "/payout-policy/"];

export interface SitemapUrl {
  path: string;
  lastmod?: Date;
}

const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** Renders the sitemap XML for a website address (no trailing slash) and a list of addresses on it. */
export function renderSitemap(origin: string, urls: SitemapUrl[]): string {
  const rows = urls
    .slice(0, MAX_URLS)
    .map((u) => `  <url><loc>${xmlEscape(origin + u.path)}</loc>${u.lastmod ? `<lastmod>${u.lastmod.toISOString().slice(0, 10)}</lastmod>` : ""}</url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows}\n</urlset>\n`;
}

/** Every public address: the fixed pages, each category, each approved store and each active product of those stores. */
export async function sitemapUrls(): Promise<SitemapUrl[]> {
  const q = (page: string, slug: string) => `/${page}/?slug=${encodeURIComponent(slug)}`;
  const [categories, vendors] = await Promise.all([Category.find().sort({ sortOrder: 1 }).select("slug updatedAt"), visibleVendors()]);
  const products = await Product.find({ isActive: true, vendorId: { $in: vendors.map((v) => v._id) } })
    .sort({ createdAt: -1 })
    .limit(MAX_URLS)
    .select("slug updatedAt");
  return [
    ...STATIC_PAGES.map((path) => ({ path })),
    ...categories.map((c) => ({ path: q("category", c.slug), lastmod: c.updatedAt })),
    ...vendors.map((v) => ({ path: q("store", v.slug), lastmod: v.updatedAt })),
    ...products.map((p) => ({ path: q("product", p.slug), lastmod: p.updatedAt })),
  ];
}

sitemapRouter.get(
  "/sitemap.xml",
  asyncHandler(async (_req, res) => {
    res
      .type("application/xml")
      .set("Cache-Control", "public, max-age=3600")
      .send(renderSitemap(primaryClientOrigin.replace(/\/$/, ""), await sitemapUrls()));
  }),
);
