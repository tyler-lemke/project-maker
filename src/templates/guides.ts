import type { Recommendation } from "../domain/recommend.js";
import type { SetupPlan } from "../setup/contracts.js";

/** README wording for applications with their own run, verify and release story. */
export interface ClientGuide {
  /** Extra tools needed beyond Node.js and npm. */
  prerequisites?: string;
  /** How to open the running application. */
  run: string;
  /** The command that produces the distributable artifact. */
  package: string;
  deployment: string;
}

export function clientGuide(rec: Recommendation): ClientGuide | undefined {
  if (rec.profile.app === "extension")
    return {
      run: "`npm run dev` starts WXT with hot reload and opens a development browser with the extension loaded (`npm run dev:firefox` for Firefox). To load a build by hand, run `npm run build`, open chrome://extensions (or edge://extensions), enable Developer mode and choose Load unpacked on `.output/chrome-mv3`. For Firefox use about:debugging and Load Temporary Add-on on `.output/firefox-mv3/manifest.json`.",
      package:
        "npm run zip          # .output/*-chrome.zip for Chrome and Edge\nnpm run zip:firefox  # Firefox zip plus the sources archive Mozilla reviews",
      deployment:
        rec.hosting === "managed"
          ? "Publish through the Chrome Web Store, Microsoft Edge Add-ons and addons.mozilla.org. Add icons and a store listing, complete each store's privacy and permission disclosures, and review the built manifests before each release. See docs/EXTENSION.md. No store account was created and no extension was published."
          : "Load the unpacked build locally while you iterate. Add icons, a privacy disclosure and a store listing before publishing; see docs/EXTENSION.md. No store account was created.",
    };
  if (rec.profile.app === "desktop")
    return {
      prerequisites:
        "The Rust toolchain (install rustup; rust-toolchain.toml pins the version) and your platform's Tauri system libraries are also required: https://v2.tauri.app/start/prerequisites/.",
      run: "`npm run dev` starts Vite and opens the desktop window with hot reload. The first run compiles the Rust dependencies, which takes several minutes. `npm run icons` runs automatically and writes placeholder icons only where none exist.",
      package:
        "npm run build    # release binary without installers\nnpm run bundle   # installers for the current operating system",
      deployment:
        rec.hosting === "managed"
          ? "Build installers in CI on a runner for each operating system, then sign and notarize them (Developer ID and notarization on macOS, a code-signing certificate on Windows). Host them on a download page or GitHub Releases and, if you add automatic updates, use the Tauri updater with a signing key kept outside the repository. See docs/DESKTOP.md. No signing identity, update server or release was created."
          : "Run npm run build for a local release binary. Before sharing installers, replace the identifier and icons and sign them; see docs/DESKTOP.md. No signing identity was created.",
    };
  return undefined;
}

/** Deployment handoff wording for the apps that do not deploy to a server or container. */
export function clientHandoff(
  plan: SetupPlan,
): { guidance: string; references: string; version: string } | undefined {
  const versions = plan.snapshot.catalog.versions;
  if (plan.profile.app === "extension")
    return {
      guidance:
        "Build with npm run build (Chrome, Edge) and npm run build:firefox, then package with npm run zip and npm run zip:firefox. Publish through the Chrome Web Store, Microsoft Edge Add-ons and addons.mozilla.org after adding icons, a privacy disclosure and a store listing. Replace the placeholder Firefox gecko id. Load the unpacked build in each target browser before release; this tool did not run the extension in a browser.",
      references:
        "[WXT publishing](https://wxt.dev/guide/essentials/publishing.html), [Chrome Web Store](https://developer.chrome.com/docs/webstore/publish), [Firefox extension publishing](https://extensionworkshop.com/documentation/publish/), [Microsoft Edge Add-ons](https://learn.microsoft.com/microsoft-edge/extensions/publish/publish-extension)",
      version: `WXT ${versions.wxt}; [WXT guide](https://wxt.dev/guide/); Valibot ${versions.valibot}.`,
    };
  if (plan.profile.app === "desktop")
    return {
      guidance:
        "Install the Rust toolchain, run npm run check, then npm run build for a release binary or npm run bundle for installers on the current operating system. Build in CI on a runner for each operating system you support. Sign and notarize the installers (Developer ID and notarization on macOS, a code-signing certificate on Windows) and replace the app identifier and icons first. If you add automatic updates, keep the updater signing key outside the repository. This tool did not compile the Rust code or open the window.",
      references:
        "[Tauri distribution](https://v2.tauri.app/distribute/), [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), [macOS signing and notarization](https://v2.tauri.app/distribute/sign/macos/), [Windows signing](https://v2.tauri.app/distribute/sign/windows/), [Tauri updater](https://v2.tauri.app/plugin/updater/)",
      version: `Tauri ${versions.tauri}; Rust ${versions.rust}; [Tauri guide](https://v2.tauri.app/start/).`,
    };
  return undefined;
}
