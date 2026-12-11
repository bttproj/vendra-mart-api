import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Product } from "../src/models/Product.js";
import { renderSitemap } from "../src/modules/products/sitemap.routes.js";
import { api, clearDb, createProduct, createVendor, seedReferenceData, startDb, stopDb } from "./helpers.js";

beforeAll(startDb);
afterAll(stopDb);
beforeEach(async () => {
  await clearDb();
  await seedReferenceData();
});

describe("renderSitemap", () => {
  it("escapes characters that are not allowed in XML", () => {
    const xml = renderSitemap("https://shop.example", [{ path: "/search/?q=a&b" }]);
    expect(xml).toContain("<loc>https://shop.example/search/?q=a&amp;b</loc>");
  });
});

describe("GET /api/sitemap.xml", () => {
  it("is public XML listing the fixed pages, categories, approved stores and their active products only", async () => {
    const live = await createVendor({ name: "Live Store" });
    const pending = await createVendor({ name: "Waiting Store", email: "pending@example.com", status: "PENDING" });
    const shown = await createProduct(live.vendor, { name: "Shown Yam" });
    const hidden = await createProduct(live.vendor, { name: "Hidden Yam" });
    await Product.updateOne({ _id: hidden._id }, { isActive: false });
    const unapproved = await createProduct(pending.vendor, { name: "Unapproved Yam" });

    const res = await api().get("/api/sitemap.xml");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/xml/);
    const xml = res.text;
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain("/categories/</loc>");
    expect(xml).toContain("/category/?slug=grains-and-flour</loc>");
    expect(xml).toContain(`/store/?slug=${live.vendor.slug}</loc>`);
    expect(xml).toContain(`/product/?slug=${shown.slug}</loc>`);
    expect(xml).not.toContain(hidden.slug);
    expect(xml).not.toContain(unapproved.slug);
    expect(xml).not.toContain(pending.vendor.slug);
    expect(xml).not.toContain("/cart/");
    expect(xml).not.toContain("/admin");
  });
});
