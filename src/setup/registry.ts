import { ProjectError } from "../domain/errors.js";
import type { Requirements } from "../domain/intent.js";
import { apps, type Profile } from "../domain/profile.js";
import type { AdapterId, Creator } from "./contracts.js";

export const ADAPTER_VERSION = "1.0.0";
export const LAYER_VERSION = "1.0.0";
export const SETUP_SUITE = "project-maker-setup-v1";
export interface Adapter {
  id: AdapterId;
  title: string;
  apps: readonly Profile["app"][];
  source: string;
  creator?: {
    package: Creator["package"];
    version?: string;
    range: string;
    entrypoint: string;
    template: string;
    integrity?: string;
  };
}
export const adapters: readonly Adapter[] = [
  {
    id: "builtin",
    title: "Built-in offline starter",
    apps,
    source: "https://github.com/",
  },
  {
    id: "vite",
    title: "Official Vite creator + Project Maker layers",
    apps: ["web", "static"],
    source: "https://vite.dev/guide/",
    creator: {
      package: "create-vite",
      version: "9.1.1",
      range: "^9.1.1",
      entrypoint: "index.js",
      template: "react-ts",
      integrity:
        "sha512-5iqlfg6gmxRLxkYu4lZDcdeLj32usAvyec9Hb47j4OYcuSyHRwwjLi3sbi7bcyV9QrFomWDsXhamkJzwgutNpQ==",
    },
  },
  {
    id: "expo",
    title: "Official Expo creator + Project Maker layers",
    apps: ["mobile"],
    source: "https://docs.expo.dev/more/create-expo/",
    creator: {
      package: "create-expo-app",
      version: "4.0.0",
      range: "^4.0.0",
      entrypoint: "bin/create-expo.js",
      template: "blank-typescript",
      integrity:
        "sha512-bZX0CuE6ZdJWKZUtJRnZYt6t1tbU6o/tHjffhZTJnpR2no+GncxQ2Okvc4+AyCBMx4Za2G85szrbAicgo4Qz9w==",
    },
  },
  {
    id: "next",
    title: "Next.js App Router SSR",
    apps: ["web"],
    source: "https://nextjs.org/docs/app/api-reference/cli/create-next-app",
    creator: {
      package: "create-next-app",
      range: ">=16.3.8 <17",
      entrypoint: "dist/index.js",
      template: "app-router-typescript",
    },
  },
];
export function adapterFor(id: string, app?: Profile["app"]): Adapter {
  const adapter = adapters.find((a) => a.id === id);
  if (!adapter || (app && !adapter.apps.includes(app)))
    throw new ProjectError(
      "UNSUPPORTED_ADAPTER",
      `Setup adapter ${id} does not support ${app ?? "this project"}. Choose ${adapters
        .filter((a) => !app || a.apps.includes(app))
        .map((a) => a.id)
        .join(", ")}.`,
    );
  return adapter;
}
export function defaultAdapter(app: Profile["app"]): AdapterId {
  return app === "web" || app === "static"
    ? "vite"
    : app === "mobile"
      ? "expo"
      : "builtin";
}
/** The Next adapter only implements the server-rendered recipe. */
export function requireSsrForNext(
  adapter: AdapterId | undefined,
  requirements: Requirements | undefined,
): void {
  if (adapter === "next" && requirements?.rendering !== "ssr")
    throw new ProjectError(
      "SSR_REQUIRED",
      "The Next adapter requires explicit SSR requirements.",
    );
}
/** Requirements that select an adapter (SSR) cannot be planned with another one. */
export function requireRequiredAdapter(
  required: AdapterId | undefined,
  adapter: AdapterId,
): void {
  if (required && required !== adapter)
    throw new ProjectError(
      "REQUIREMENT_ADAPTER_CONFLICT",
      "SSR requirements need the Next.js setup adapter.",
    );
}
