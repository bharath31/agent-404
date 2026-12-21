import type { MetadataRoute } from "next";
import { CANONICAL_ORIGIN } from "../config";

// Only the public, indexable pages. Dashboard/report/auth routes are
// per-owner and deliberately excluded.
export default function sitemap(): MetadataRoute.Sitemap {
	return [{ url: `${CANONICAL_ORIGIN}/` }, { url: `${CANONICAL_ORIGIN}/demo` }];
}
