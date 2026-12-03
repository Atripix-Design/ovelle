# Ovelle component system

## Electron feature planning and rubric priorities

- The next phase is a solid feature list driven by the topic's rubric. The user will provide planning documents to speed up implementation of the Electron application; use those documents and the rubric to prioritize features before implementation.
- Treat code quality as a rubric priority: keep responsibilities decoupled, with clear boundaries between shared UI, application logic, data access and native Electron integrations.
- Write useful comments that explain intent, non-obvious behavior and architectural decisions. Keep comments accurate as the code changes.
- Do not invent rubric requirements before the user supplies them.

## Iconography

- Do not use Unicode glyphs, emoji, or text characters as interface icons. Use tailored SVG assets consistent with the Ovelle icon system; ordinary punctuation and text remain text.

## Shared website and desktop UI

- **OV-UI-001 — explicit owner requirement from Jeremy Mathew on December 1, 2026.** Keep the Electron workspace sidebar icon-only at every width, with accessible destination names and tooltips on hover and keyboard focus. Do not override or remove this requirement without Jeremy's explicit removal request. The project Codex hook protects its implementation and regression test. The owner can review, trust, or disable the hook in Codex Settings > Hooks. See `.codex/design-constraints.json`.

- Keep decorative demo, sample-data, and preview badges out of the app interface. Label demo controls and prompts when the label helps someone take an action.

- Use 1920×1080 for primary design boards and visual reference captures. Verify responsive layouts separately at smaller sizes.
- Use `@ovelle/ui` in both the website and Electron renderer. Keep shared component implementations in `packages/ui`; app-specific routing, data and native desktop integrations belong in their apps.
- Follow the Apple Design skill and the established Ovelle design tokens, geometry, typography, glass materials and interaction conventions for new custom components.

## Ovelle controls instead of browser defaults

- Use shared Ovelle controls for user-facing widgets. Do not introduce browser-default date/time, select, checkbox, slider, color, or file-picker UI. Native HTML remains the semantic and keyboard foundation of custom controls. Hidden primitives used by a shared control are not its visible UI.
- Use `DateTimePicker` or `DatePicker` for date and time. `npm run check:native-widgets` runs during the self-hosted typecheck and rejects native date/time inputs and new unmanaged specialized widgets. The explicit existing inventory is migration debt. Remove entries as those controls move to Ovelle, and do not add a new entry to bypass the guard.

## Every new custom component

- Use the Docker-hosted Ovelle Penpot instance for design-source work; see `docs/design-system/docker-penpot.md`. Verify the project, file and page before edits, preserve other work, and confirm whether a local file is a current copy before claiming parity with another Penpot instance.
- For new or changed components, inspect the relevant Penpot source and export reference captures and exact available assets. Preserve geometry, typography and asset slots where a source exists; document any discrepancies.
- Maintain component variants and meaningful states in the existing Penpot library and typed React props, including applicable styles, tones, sizes, themes, materials and interaction states. Document inapplicable states.
- Support continuous `glassFrost` (0 liquid to 100 frosted), independent `reduceTransparency`, reduced motion and shared token styling. Glass must sample real backdrop content. Use the established material utilities and provider.
- Add the TypeScript React export, its props and usage documentation to `packages/ui`. Support Tailwind overrides through `className`, and expose wrapper/slot styling when needed for composition.
- Use the dynamic `LoadingBoundary` around real data-dependent page regions. Follow `docs/design-system/skeleton-workflow.md`; verify layout, inert loading controls, mounted-state retention, theme/material and responsive behavior in both consumers. Do not create a separate Skeleton sheet or per-component mask registry.
- Document the React export and usage in the shared package and keep the corresponding Penpot component description current where supported.
- Verify applicable behavior, keyboard/focus semantics, responsive layouts and both website/desktop consumption. Visually inspect new variants and material states in Penpot and the rendered app before claiming visual parity.

## Compose existing parts

- In Penpot, use **linked instances of the public `Ovelle /` components** inside new composite components. Do not redraw, copy into detached shapes or detach a reused button, input, navigation item or other existing part.
- Expose nested instance properties and instance swaps as appropriate so a parent can configure the reused component's appearance while retaining its link to the source component.
- In React, import and render the existing `@ovelle/ui` component; inside the package, reuse its existing implementation. Do not duplicate its markup, styling, state logic or tokens in a new component.
- Extend the source component with a reusable variant when a new composition requires a capability it does not yet provide. Update the Penpot source and React API together, and preserve existing callers.
- Source component changes must propagate through nested Penpot instances and React composition. Penpot and source code remain separately maintained; do not imply automatic synchronization between them.

## Finish

- Follow the user's global development-branch publishing instructions. Stage only task files, verify changes, and invoke `push-development-on-finish` before committing/pushing to `origin/development`. Never publish directly to `main` or `master`.

## Mandatory code structure contract

- For code changes, use `.agents/skills/ovelle-code-structure/SKILL.md` and follow
  `docs/architecture/code-structure.md`; `architecture/ownership.json` owns boundaries.
- Run `npm run check:architecture` and relevant behavior checks before publishing.
- Never silently expand architecture exceptions, allowed dependencies or suppressions
  to pass checks. Describe the reason, scope and removal condition for any exception.
- Existing migration exceptions are unfinished work, not proof of full compliance.
