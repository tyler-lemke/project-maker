import { z } from "zod";
import { ProjectError } from "./errors.js";

export const apps = [
  "web",
  "mobile",
  "api",
  "static",
  "cli",
  "extension",
  "desktop",
] as const;
export const architectures = [
  "auto",
  "thin",
  "modular",
  "microservices",
] as const;
export const clouds = ["auto", "local", "managed", "aws"] as const;
const reserved = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|node_modules)$/i;

export const profileSchema = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9-]*$/)
    .refine((s) => !reserved.test(s)),
  app: z.enum(apps),
  dataGB: z.number().min(0).max(1_000_000),
  users: z.number().int().min(1).max(100_000_000),
  lifetimeMonths: z.number().min(0.25).max(120),
  quality: z.number().int().min(0).max(100),
  teamSize: z.number().int().min(1).max(1000),
  architecture: z.enum(architectures),
  cloud: z.enum(clouds),
});

export type Profile = z.infer<typeof profileSchema>;
export const DEFAULT_PROFILE: Profile = {
  name: "my-app",
  app: "web",
  dataGB: 10,
  users: 1000,
  lifetimeMonths: 12,
  quality: 65,
  teamSize: 2,
  architecture: "auto",
  cloud: "auto",
};

export function parseProfile(
  input: unknown,
  defaults: Profile = DEFAULT_PROFILE,
): Profile {
  const partial = profileSchema.partial().safeParse(input);
  if (!partial.success) {
    throw new ProjectError(
      "INVALID_PROFILE",
      "Invalid project profile.",
      2,
      partial.error.issues,
    );
  }
  return profileSchema.parse({ ...defaults, ...partial.data });
}

export function parseNumber(value: string, field: string): number {
  if (
    !/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ||
    !Number.isFinite(Number(value))
  ) {
    throw new ProjectError(
      "INVALID_NUMBER",
      `${field} must be a finite number, received ${JSON.stringify(value)}.`,
    );
  }
  return Number(value);
}

export type SliderKey = "dataGB" | "users" | "lifetimeMonths" | "quality";
export function fromPosition(field: SliderKey, position: number): number {
  const p = Math.min(1, Math.max(0, position));
  if (field === "quality") return Math.round(p * 100);
  if (field === "dataGB")
    return p === 1 ? 1_000_000 : Math.expm1(p * Math.log1p(1_000_000));
  if (field === "users") return Math.round(Math.exp(p * Math.log(100_000_000)));
  return p === 1 ? 120 : 0.25 * Math.exp(p * Math.log(480));
}

export function toPosition(field: SliderKey, value: number): number {
  if (field === "quality") return value / 100;
  if (field === "dataGB") return Math.log1p(value) / Math.log1p(1_000_000);
  if (field === "users") return Math.log(value) / Math.log(100_000_000);
  return Math.log(value / 0.25) / Math.log(480);
}

const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
export function formatValue(field: SliderKey, value: number): string {
  if (field === "users") return `${compact.format(value)} monthly customers`;
  if (field === "quality") return `${value} / 100`;
  if (field === "lifetimeMonths") {
    if (value < 1)
      return `${Math.round(value * 4)} week${value * 4 >= 1.5 ? "s" : ""}`;
    if (value >= 12)
      return `${Number((value / 12).toFixed(1))} year${Number((value / 12).toFixed(1)) === 1 ? "" : "s"}`;
    return `${Number(value.toFixed(1))} months`;
  }
  if (value >= 1_000_000) return "1 PB";
  if (value >= 1000) return `${Number((value / 1000).toPrecision(3))} TB`;
  if (value < 1 && value > 0)
    return `${Number((value * 1000).toPrecision(3))} MB`;
  return `${Number(value.toPrecision(3))} GB`;
}

export function titleOf(name: string): string {
  return name
    .split("-")
    .filter(Boolean)
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(" ");
}
