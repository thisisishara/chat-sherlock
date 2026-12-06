import { DOCS } from "./content";

/** Serializable list for the client nav (DOCS holds render functions). */
export const DOC_NAV = DOCS.map(({ slug, title }) => ({ slug, title }));
