import {
  apps,
  architectures,
  clouds,
  fromPosition,
  toPosition,
  type Profile,
  type SliderKey,
} from "../domain/profile.js";

export const fieldKeys = [
  "name",
  "app",
  "dataGB",
  "users",
  "lifetimeMonths",
  "quality",
  "teamSize",
  "architecture",
  "cloud",
  "review",
] as const;
export type FieldKey = (typeof fieldKeys)[number];
export const fieldLabels: Record<FieldKey, string> = {
  name: "Project name",
  app: "Application",
  dataGB: "Persisted data",
  users: "Customers",
  lifetimeMonths: "Project lifetime",
  quality: "Tooling quality",
  teamSize: "Team size",
  architecture: "Architecture",
  cloud: "Hosting",
  review: "Review & create",
};
export const sliderKeys: readonly string[] = [
  "dataGB",
  "users",
  "lifetimeMonths",
  "quality",
];
const teams = [1, 2, 3, 5, 10, 20, 50, 100, 500, 1000];

function cycle<T>(values: readonly T[], current: T, direction: number): T {
  const index = values.indexOf(current);
  return (
    values[(Math.max(0, index) + direction + values.length) % values.length] ??
    current
  );
}
export function changeField(
  profile: Profile,
  field: FieldKey,
  direction: -1 | 1,
  extreme?: "min" | "max",
): Profile {
  if (field === "quality")
    return {
      ...profile,
      quality:
        extreme === "min"
          ? 0
          : extreme === "max"
            ? 100
            : Math.min(100, Math.max(0, profile.quality + direction * 5)),
    };
  if (sliderKeys.includes(field)) {
    const key = field as SliderKey;
    const current = toPosition(key, profile[key]);
    return {
      ...profile,
      [key]: fromPosition(
        key,
        extreme === "min"
          ? 0
          : extreme === "max"
            ? 1
            : current + direction * 0.025,
      ),
    };
  }
  if (field === "app")
    return {
      ...profile,
      app: cycle(apps, profile.app, direction),
      architecture: "auto",
      cloud: "auto",
    };
  if (field === "teamSize")
    return {
      ...profile,
      teamSize:
        direction === 1
          ? (teams.find((size) => size > profile.teamSize) ?? 1000)
          : (teams.findLast((size) => size < profile.teamSize) ?? 1),
    };
  if (field === "architecture")
    return {
      ...profile,
      architecture: cycle(architectures, profile.architecture, direction),
    };
  if (field === "cloud")
    return { ...profile, cloud: cycle(clouds, profile.cloud, direction) };
  return profile;
}
