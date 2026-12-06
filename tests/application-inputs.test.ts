import { createHash } from "node:crypto";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  correctiveHint,
  executionProblem,
  featureRows,
  problemGuidance,
  setupDisclosure,
  toggleFeature,
} from "../src/application/guidance.js";
import {
  INPUT_LIMITS,
  clearInput,
  loadInput,
  movePolicy,
  removePolicy,
} from "../src/application/inputs.js";
import {
  createDraft,
  editDraft,
  effectiveExecution,
  type DraftEdit,
  type IntentDraft,
} from "../src/application/intent.js";
import { previewDraft } from "../src/application/preview.js";
import { parseIntent, parseRequirements } from "../src/domain/intent.js";
import { bundledSnapshot } from "../src/setup/resolver.js";
import { catalog, draftOf, teamPolicy } from "./application-fixture.js";

const apply = (
  draft: IntentDraft,
  result: { edit: DraftEdit } | { rejected: string },
) => {
  if ("rejected" in result) throw new Error(`rejected: ${result.rejected}`);
  return editDraft(draft, result.edit);
};
const row = (draft: IntentDraft, id: string) =>
  featureRows(draft).find((r) => r.id === id)!;

describe("feature dependencies", () => {
  it("keeps explicit selections separate from implied ones and locks removal only while required", () => {
    let draft = draftOf({ profile: { app: "web" }, features: ["uploads"] });
    expect(row(draft, "uploads")).toMatchObject({
      state: "explicit",
      locked: false,
    });
    expect(row(draft, "auth")).toMatchObject({
      state: "implied",
      locked: false,
    });
    expect(row(draft, "auth").reason).toMatch(/uploads/i);
    expect(draft.features).toEqual(["uploads"]);
    // Pinning an implied dependency makes it explicit without changing the project.
    draft = apply(draft, toggleFeature(draft, "auth"));
    expect(draft.features.slice().sort()).toEqual(["auth", "uploads"]);
    expect(row(draft, "auth")).toMatchObject({
      state: "explicit",
      locked: true,
    });
    expect(row(draft, "auth").lockReason).toMatch(/uploads.*require.*auth/i);
    // It cannot be removed alone while uploads needs it.
    expect(toggleFeature(draft, "auth")).toMatchObject({
      rejected: expect.stringMatching(/uploads/),
    });
    // Removing uploads leaves the explicit auth in place, now removable.
    draft = apply(draft, toggleFeature(draft, "uploads"));
    expect(draft.features).toEqual(["auth"]);
    expect(row(draft, "auth")).toMatchObject({
      state: "explicit",
      locked: false,
    });
    expect(previewDraft(draft).status).toBe("valid");
    draft = apply(draft, toggleFeature(draft, "auth"));
    expect(draft.features).toEqual([]);
  });
  it("preserves an explicit backend when the shared-data condition that implied it goes away, and locks it while shared", () => {
    let draft = draftOf({
      profile: { app: "mobile" },
      explicitRequirements: { sharing: "shared" },
    });
    expect(row(draft, "backend")).toMatchObject({ state: "implied" });
    draft = apply(draft, toggleFeature(draft, "backend"));
    expect(draft.features).toEqual(["backend"]);
    expect(row(draft, "backend")).toMatchObject({
      state: "explicit",
      locked: true,
    });
    expect(row(draft, "backend").lockReason).toMatch(/shared|server/i);
    expect(toggleFeature(draft, "backend")).toHaveProperty("rejected");
    // Shared -> device: the explicit backend survives and can now be removed.
    draft = editDraft(draft, { requirements: { sharing: "device" } });
    expect(draft.features).toEqual(["backend"]);
    expect(previewDraft(draft).status).toBe("valid");
    expect(row(draft, "backend")).toMatchObject({
      state: "explicit",
      locked: false,
    });
    // Without the pin, switching to device would have dropped the dependency.
    const unpinned = editDraft(
      draftOf({
        profile: { app: "mobile" },
        explicitRequirements: { sharing: "shared" },
      }),
      { requirements: { sharing: "device" } },
    );
    expect(row(unpinned, "backend").state).toBe("off");
  });
  it("blocks unsupported additions with the shared analysis' reason and a corrective edit", () => {
    const web = draftOf({ profile: { app: "web" } });
    expect(row(web, "backend").blocked).toMatchObject({
      reason: expect.stringContaining("already include a backend"),
      fix: expect.stringContaining("Mobile or Static"),
      fields: ["features", "profile.app"],
    });
    expect(toggleFeature(web, "backend")).toMatchObject({
      rejected: expect.stringMatching(
        /already include a backend.*Mobile or Static/,
      ),
    });
    const mobile = draftOf({ profile: { app: "mobile" } });
    expect(row(mobile, "auth").blocked?.fix).toMatch(/backend feature/i);
    const withBackend = apply(mobile, toggleFeature(mobile, "backend"));
    expect(row(withBackend, "auth").blocked?.reason).toMatch(
      /Native authentication/,
    );
    const services = draftOf({
      profile: { app: "api", architecture: "microservices" },
    });
    expect(row(services, "jobs").blocked?.fix).toMatch(/thin or modular/);
    // Nothing was changed by a rejected toggle.
    expect(web.features).toEqual([]);
  });
  it("retains a conflicting explicit choice when the app changes and explains the corrective edit", () => {
    const mobile = apply(
      draftOf({ profile: { app: "mobile" } }),
      toggleFeature(draftOf({ profile: { app: "mobile" } }), "backend"),
    );
    const web = editDraft(mobile, { profile: { app: "web" } });
    expect(web.features).toEqual(["backend"]);
    const guidance = problemGuidance(web);
    expect(guidance).toMatchObject({
      code: "BACKEND_APP_CONFLICT",
      fields: ["features", "profile.app"],
      fix: expect.stringContaining("Remove the backend feature"),
    });
    // Rows still compute for an invalid draft, and the explicit selection stays removable.
    expect(row(web, "backend")).toMatchObject({ state: "explicit" });
    expect(previewDraft(apply(web, toggleFeature(web, "backend"))).status).toBe(
      "valid",
    );
  });
  it("has a corrective edit for every controlling failure the preview can report", () => {
    for (const code of [
      "SSR_APP_CONFLICT",
      "SSR_TOPOLOGY_CONFLICT",
      "BACKEND_APP_CONFLICT",
      "FEATURE_BACKEND_REQUIRED",
      "FEATURE_TOPOLOGY_UNSUPPORTED",
      "NATIVE_AUTH_UNSUPPORTED",
      "SYNC_UNSUPPORTED",
      "OFFLINE_SERVER_UNSUPPORTED",
      "POLICY_ADAPTER_DENIED",
      "POLICY_CHANNEL_DENIED",
      "POLICY_PIN_CONFLICT",
      "PACK_RECIPE_MISMATCH",
      "POLICY_SNAPSHOT_CONFLICT",
      "SSR_REQUIRED",
      "REQUIREMENT_ADAPTER_CONFLICT",
    ])
      expect(correctiveHint(code), code).toMatch(/\w/);
    expect(correctiveHint("SOMETHING_ELSE")).toBeUndefined();
  });
});

describe("requirements and exact parity", () => {
  it("produces the same typed intent as parseIntent/parseRequirements on independently supplied JSON", () => {
    const imported = {
      schemaVersion: 2,
      profile: { app: "static", users: 5000 },
      requirements: {
        sharing: "shared",
        workload: "read-heavy",
        concurrency: 300,
        reliability: "redundant",
      },
      features: ["jobs"],
    };
    const independent = parseIntent(imported);
    const draft = createDraft({
      catalog,
      imported,
      explicitRequirements: { budget: "flexible" },
    });
    expect(draft.requirements).toEqual(
      parseRequirements({ ...independent.requirements, budget: "flexible" }),
    );
    expect(draft.features).toEqual(independent.features);
    expect(draft.profile).toMatchObject({ app: "static", users: 5000 });
    // Edited requirements are exactly what the strict schema would accept.
    const edited = editDraft(draft, {
      requirements: { rendering: "spa", concurrency: 999999 },
    });
    expect(parseRequirements(edited.requirements)).toEqual(edited.requirements);
    expect(previewDraft(edited).status).toBe("valid");
    // Concurrency is independent of customers, and quality of reliability.
    expect(edited.profile.users).toBe(5000);
    expect(edited.profile.quality).toBe(draft.profile.quality);
  });
});

describe("setup settings", () => {
  it("makes verify imply install without clearing a separately explicit install", () => {
    let draft = draftOf();
    expect(effectiveExecution(draft.execution)).toEqual({
      install: false,
      verify: false,
    });
    draft = editDraft(draft, { execution: { verify: true } });
    expect(draft.execution).toMatchObject({ install: false, verify: true });
    expect(effectiveExecution(draft.execution)).toEqual({
      install: true,
      verify: true,
    });
    draft = editDraft(draft, { execution: { install: true } });
    draft = editDraft(draft, { execution: { verify: false } });
    expect(effectiveExecution(draft.execution)).toEqual({
      install: true,
      verify: false,
    });
    const implied = editDraft(draftOf(), { execution: { verify: true } });
    expect(
      effectiveExecution(
        editDraft(implied, { execution: { verify: false } }).execution,
      ).install,
    ).toBe(false);
  });
  it("describes creator downloads separately from application dependency installation", () => {
    const vite = setupDisclosure(
      editDraft(draftOf(), { execution: { install: true } }),
      "vite",
    );
    expect(vite.creator).toMatch(/create-vite.*executes/);
    expect(vite.dependencies).toMatch(/Installs application dependencies/);
    const builtin = setupDisclosure(draftOf(), "builtin");
    expect(builtin.creator).toMatch(/No creator/);
    expect(builtin.dependencies).toMatch(/not installed/);
    expect(
      setupDisclosure(
        editDraft(draftOf(), { execution: { verify: true } }),
        "builtin",
      ).dependencies,
    ).toMatch(/implied by verify/);
    expect(
      setupDisclosure(editDraft(draftOf(), { channel: "fresh" }), "vite")
        .metadata,
    ).toMatch(/unverified candidate/);
    expect(
      executionProblem(
        editDraft(draftOf(), { execution: { databaseEnv: "/x.env" } }),
      ),
    ).toMatch(/needs Verify/);
    expect(
      executionProblem(
        editDraft(draftOf(), {
          execution: { databaseEnv: "/x.env", verify: true },
        }),
      ),
    ).toBeUndefined();
  });
});

describe("explicit bounded input loading", () => {
  const files = async () => {
    const dir = await mkdtemp(join(tmpdir(), "pm-inputs-"));
    const write = async (name: string, value: unknown) => {
      const path = join(dir, name);
      await writeFile(
        path,
        typeof value === "string" ? value : JSON.stringify(value),
      );
      return path;
    };
    return { dir, write };
  };
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");

  it("loads a policy as an ordered, digest-referenced edit and keeps the original draft", async () => {
    const f = await files();
    const policy = { schemaVersion: 1, id: "floor", minimumQuality: 90 };
    const text = JSON.stringify(policy);
    const path = await f.write("floor.json", text);
    const draft = draftOf({ profile: { quality: 30 } });
    const loaded = await loadInput("policy", path, draft);
    expect(loaded.ref).toEqual({ path, sha256: sha(text), id: "floor" });
    const next = editDraft(draft, loaded.edit);
    expect(next.policies.map((p) => p.id)).toEqual(["floor"]);
    expect(next.provenance.policies).toEqual([loaded.ref]);
    expect(draft.policies).toEqual([]);
    // The floor applies to the effective project without rewriting the request.
    const preview = previewDraft(next);
    expect(preview.status === "valid" && preview.qualityFloor).toMatchObject({
      requested: 30,
      effective: 90,
    });
    expect(next.profile.quality).toBe(30);
    // A duplicate id is refused.
    await expect(loadInput("policy", path, next)).rejects.toMatchObject({
      code: "DUPLICATE_POLICY",
    });
  });
  it("refuses malformed, oversized, unknown-field, linked and non-file inputs and leaves the draft untouched", async () => {
    const f = await files();
    const draft = draftOf();
    const before = structuredClone(draft);
    await expect(
      loadInput("policy", await f.write("bad.json", "{not json"), draft),
    ).rejects.toMatchObject({ code: "INVALID_JSON" });
    await expect(
      loadInput(
        "policy",
        await f.write("unknown.json", {
          schemaVersion: 1,
          id: "x",
          hook: "rm -rf /",
        }),
        draft,
      ),
    ).rejects.toMatchObject({ code: "INVALID_POLICY" });
    await expect(
      loadInput(
        "policy",
        await f.write("huge.json", " ".repeat(INPUT_LIMITS.policy + 1)),
        draft,
      ),
    ).rejects.toMatchObject({ code: "INPUT_TOO_LARGE" });
    await expect(loadInput("policy", f.dir, draft)).rejects.toMatchObject({
      code: "INVALID_FILE",
    });
    const real = await f.write("real.json", { schemaVersion: 1, id: "real" });
    await symlink(real, join(f.dir, "link.json"));
    await expect(
      loadInput("policy", join(f.dir, "link.json"), draft),
    ).rejects.toMatchObject({ code: "INVALID_FILE" });
    await expect(
      loadInput("policy", join(f.dir, "missing.json"), draft),
    ).rejects.toMatchObject({ code: "READ_FAILED" });
    await expect(loadInput("policy", "", draft)).rejects.toMatchObject({
      code: "INVALID_PATH",
    });
    await expect(
      loadInput("policy", "x".repeat(5000), draft),
    ).rejects.toMatchObject({ code: "INVALID_PATH" });
    expect(draft).toEqual(before);
  });
  it("overlays requirements strictly and rejects unknown fields", async () => {
    const f = await files();
    const draft = draftOf({ explicitRequirements: { workload: "batch" } });
    const loaded = await loadInput(
      "requirements",
      await f.write("req.json", { sharing: "shared", concurrency: 7 }),
      draft,
    );
    const next = editDraft(draft, loaded.edit);
    expect(next.requirements).toMatchObject({
      workload: "batch",
      sharing: "shared",
      concurrency: 7,
    });
    await expect(
      loadInput(
        "requirements",
        await f.write("req2.json", { rendering: "ssr", mystery: 1 }),
        draft,
      ),
    ).rejects.toMatchObject({ code: "INVALID_REQUIREMENTS" });
    await expect(
      loadInput(
        "requirements",
        await f.write("req3.json", { concurrency: 0 }),
        draft,
      ),
    ).rejects.toMatchObject({ code: "INVALID_REQUIREMENTS" });
  });
  it("surfaces a pack for the wrong recipe and a snapshot missing a policy pin through the preview and planner errors", async () => {
    const f = await files();
    const draft = draftOf({ profile: { app: "cli" } });
    const pack = await loadInput(
      "pack",
      await f.write("pack.json", {
        schemaVersion: 1,
        recipe: "web-next",
        files: [{ path: "NOTES.md", content: "x" }],
      }),
      draft,
    );
    const withPack = editDraft(draft, pack.edit);
    expect(previewDraft(withPack)).toMatchObject({
      status: "invalid",
      code: "PACK_RECIPE_MISMATCH",
      fields: ["pack", "profile.app", "profile.architecture"],
    });
    expect(
      previewDraft(editDraft(withPack, clearInput("pack", withPack, catalog)))
        .status,
    ).toBe("valid");
    const snap = await loadInput(
      "snapshot",
      await f.write("snap.json", bundledSnapshot(catalog)),
      draft,
    );
    const pinned = editDraft(draft, {
      ...snap.edit,
      policies: [teamPolicy({ versions: { typescript: "5.9.4" } })],
    });
    expect(previewDraft(pinned)).toMatchObject({
      status: "invalid",
      code: "POLICY_SNAPSHOT_CONFLICT",
      fields: ["snapshot", "policies"],
    });
    const cleared = editDraft(pinned, clearInput("snapshot", pinned, catalog));
    expect(cleared.snapshot).toBeUndefined();
    expect(cleared.provenance.snapshot).toBeUndefined();
    expect(previewDraft(cleared).status).toBe("valid");
  });
  it("loads a validated catalog and restores the default on clear", async () => {
    const f = await files();
    const custom = { ...catalog, id: "team-catalog", title: "Team catalog" };
    const draft = draftOf();
    const loaded = await loadInput(
      "catalog",
      await f.write("catalog.json", custom),
      draft,
    );
    const next = editDraft(draft, loaded.edit);
    expect(next.catalog.id).toBe("team-catalog");
    expect(next.provenance.catalog?.id).toBe("team-catalog");
    const restored = editDraft(next, clearInput("catalog", next, catalog));
    expect(restored.catalog.id).toBe(catalog.id);
    expect(restored.provenance.catalog).toBeUndefined();
    await expect(
      loadInput(
        "catalog",
        await f.write("bad-catalog.json", {
          ...custom,
          rules: [{ nonsense: true }],
        }),
        draft,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CATALOG" });
  });
  it("records only reference metadata for a verification env file and rejects control-bearing values without echo", async () => {
    const f = await files();
    const secret = "Top-Secret-Value-4711";
    const path = await f.write(
      "db.env",
      `DATABASE_URL=postgres://u:${secret}@h/db\nBETTER_AUTH_SECRET=${secret}\n`,
    );
    const loaded = await loadInput("databaseEnv", path, draftOf());
    expect(JSON.stringify(loaded)).not.toContain(secret);
    expect(loaded.ref).toMatchObject({
      path,
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    const next = editDraft(draftOf(), loaded.edit);
    expect(
      JSON.stringify(next.execution) + JSON.stringify(next.provenance),
    ).not.toContain(secret);
    expect(next.execution.databaseEnv).toBe(path);
    const bad = await f.write(
      "bad.env",
      'DATABASE_URL=postgres://h/d\nBETTER_AUTH_SECRET="a\nb"\n',
    );
    const error = (await loadInput("databaseEnv", bad, draftOf()).catch(
      (e: Error) => e,
    )) as Error;
    expect(error).toMatchObject({ code: "INVALID_VERIFICATION_VALUE" });
    expect(error.message).not.toMatch(/a\nb/);
    const cleared = editDraft(next, clearInput("databaseEnv", next, catalog));
    expect(cleared.execution.databaseEnv).toBeUndefined();
    expect(cleared.provenance.verificationEnv).toBeUndefined();
  });
  it("reorders and removes policies with matching provenance and lets order decide the winner", async () => {
    const thin = teamPolicy({ preferredArchitecture: "thin" }, "thin-first");
    const modular = teamPolicy(
      { preferredArchitecture: "modular" },
      "modular-second",
    );
    const draft = draftOf({
      profile: { app: "web", architecture: "auto" },
      policies: [thin, modular],
    });
    const winner = (d: IntentDraft) => {
      const p = previewDraft(d);
      return p.status === "valid" ? p.effective.profile.architecture : p.code;
    };
    expect(winner(draft)).toBe("thin");
    const moved = editDraft(draft, movePolicy(draft, 0, 1)!);
    expect(moved.policies.map((p) => p.id)).toEqual([
      "modular-second",
      "thin-first",
    ]);
    expect(moved.provenance.policies.map((r) => r.id)).toEqual([
      "modular-second",
      "thin-first",
    ]);
    expect(winner(moved)).toBe("modular");
    expect(movePolicy(draft, 0, -1)).toBeUndefined();
    expect(movePolicy(draft, 1, 1)).toBeUndefined();
    const removed = editDraft(moved, removePolicy(moved, 0)!);
    expect(removed.policies.map((p) => p.id)).toEqual(["thin-first"]);
    expect(removed.provenance.policies.map((r) => r.id)).toEqual([
      "thin-first",
    ]);
    expect(removePolicy(removed, 5)).toBeUndefined();
    // Conflicting pins stay visible and cannot be bypassed.
    const conflicting = editDraft(draft, {
      policies: [
        teamPolicy({ versions: { typescript: "5.9.3" } }, "a"),
        teamPolicy({ versions: { typescript: "5.9.4" } }, "b"),
      ],
    });
    expect(previewDraft(conflicting)).toMatchObject({
      status: "invalid",
      code: "POLICY_PIN_CONFLICT",
      fields: ["policies"],
    });
  });
  it("makes a missing sub-directory fixture not exist: loads only what is named", async () => {
    const f = await files();
    await mkdir(join(f.dir, "nested"));
    await expect(
      loadInput("policy", join(f.dir, "nested"), draftOf()),
    ).rejects.toMatchObject({ code: "INVALID_FILE" });
  });
});
