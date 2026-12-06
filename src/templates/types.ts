import type { Catalog } from "../domain/catalog.js";
import type { Recommendation } from "../domain/recommend.js";

export type FileMap = Record<string, string>;
export interface TemplateContext {
  catalog: Catalog;
  recommendation: Recommendation;
}
export const jsonFile = (value: unknown): string =>
  `${JSON.stringify(value, null, 2)}\n`;
