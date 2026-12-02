# @ovelle/ui

Shared **React 19 + TypeScript** components for the Ovelle website and Electron renderer, with **Tailwind CSS 4** overrides. All 31 public Figma families have named exports and typed props. Default geometry and meaningful states are derived from their actual high fidelity source contexts; Inter and original Light/Dark assets are bundled.

[Figma components](https://www.figma.com/design/6jsC9SLa0LYsZKjJXxlY1K?node-id=4-2) · [Property mapping](./figma-manifest.json) · [Migration evidence](../../docs/design-system/migration/README.md) · [Glass audit](../../docs/design-system/glass-audit.md)

## Use in either app

Run `npm install` and `npm run build -w @ovelle/ui` from the repository root. Both apps already depend on this workspace package and load its stylesheet and Tailwind utilities. Their existing pages are preserved.

```tsx
import { Button, Field, OvelleProvider } from '@ovelle/ui';

export function Home() {
  return (
    <OvelleProvider material="liquid-glass" glassFrost={35}>
      <section className="mx-auto grid max-w-6xl gap-6 px-6 py-24">
        <Field label="Search contacts" kind="search"
          placeholder="Name or company" wrapperClassName="w-full" />
        <Button variant="primary" className="w-fit"
          onClick={() => console.log('Create contact')}>
          Add contact
        </Button>
      </section>
    </OvelleProvider>
  );
}
```

Use these source components as the implementation for designs composed in Figma. This is a maintained component library, not an automatic lossless Figma exporter. The manifest maps each Figma node and Appearance property to the corresponding React prop.

### Styling setup in another project

Import `@ovelle/ui/styles.css` once. For Tailwind 4, configure `@tailwindcss/vite` in the Vite/renderer plugins, import Tailwind, and include the package source if the app needs to scan it:

```css
@import "tailwindcss";
@source "../node_modules/@ovelle/ui/dist";
```

The path is relative to that stylesheet; adjust it for your project. In this monorepo the app stylesheets scan `packages/ui/src`. Existing apps import only Tailwind theme and utilities, without Preflight, to preserve their current page styles. All component CSS is in `@layer components`. Ordinary Tailwind utilities in the later `utilities` layer override normal component declarations. Existing `!important` declarations protect transparent wrapper surfaces, reduced-motion/transparency behavior and skeleton fallbacks; ordinary utilities do not override those declarations. Apply action-surface styling through the surface slot rather than the transparent outer wrapper. `className` styles the public wrapper; action controls expose `surfaceClassName` for the inner surface. `Field` and `Select` expose `wrapperClassName` for layout; Field exposes `inputClassName`.

## Exports

| Export | Main props |
| --- | --- |
| `Button` | `variant`, `tone`, `size`, `disabled`, `state`, `loadingLabel`, `successLabel` |
| `IconAction` | `icon`, accessible `label`, Button props |
| `Field` | `label`, `kind`, `value`/`defaultValue`, `hint`, `error`, `success` |
| `FileUpload` | `label`, `hint`, `accept`, `fileName`, `error`, `disabled`, `onFile`, `onInvalidDrop` |
| `Select` | `label`, `options`, `value`/`defaultValue`, `error`, `disabled` |
| `FilterChip` | `selected`, `tone`, `onClick`, `disabled` |
| `Checkbox` | `label`, `checked`/`defaultChecked`, `mixed`, `onChange` |
| `Switch` | `label`, `checked`/`defaultChecked`, `onChange` |
| `NavigationItem` | `href`, `current`, `disabled`, children |
| `SectionLabel` | `tone`, children |
| `StatusMessage` | `tone`, `title`, children |
| `FAQRow` | `number`, `question`, `answer`, `open`, `onToggle` |
| `FeatureCard` | `surface`, `icon`, `title`, children, `link` |
| `DownloadCard` | `platform`, `title`, children, `action`, `unavailable`, `icon` |
| `DownloadAction` | `href`, `download`, `label`, `detail`, `tone`, `unavailable`, `state` |
| `SiteNavigationDesktop` | `brand`, `links`, `action`, `githubStarCount`, `githubStarsLoading` |
| `SiteNavigationMobile` | `brand`, `links`, `action`, `githubStarCount`, `githubStarsLoading` |
| `GitHubLink` | `href` (Ovelle repository by default), `layout="compact" \| "menu"`, `disabled`, `contentClassName`, `starCount`, `starsLoading` |

| `SegmentedControl` | `label`, `options`, `value`/`defaultValue`, `onValueChange` |
| `ConfirmationDialog` | `open`, `onOpenChange`, `onConfirm`, `title`, children, `state`, `error`, `purpose`, `showTrigger` |
| `DatePicker` | `label`, `value`/`defaultValue`, `onValueChange`, `min`, `max`, `disabled`, `required`, `error`, `hint` |
| `Pagination` | `page`, `pageCount`, `onPageChange`, `disabled`, `size` |
| `EmptyState` | `title`, children, `icon`, `action`, `size`, `align`, content/action slot classes |
| `Skeleton` | children (real layout), `shape`, `width`, `height`, `animated` |
| `SkeletonRegion` | one accessible loading `label`, children |
| `LaunchView` | `className` |
| `TideRibbons` | `className` applied to each decorative SVG layer |

`<LaunchView />` is the full-window Ovelle wordmark, waves, and Loading status used at Electron startup. The renderer holds it for at least 4.2 seconds and fades it over the destination. The three wave layers keep rolling at different speeds through the hold and fade. The view follows the provider's light or dark theme. With provider or system reduced motion, the artwork and Loading text stay still. Assistive technology reads Loading as a single status. The backdrop is opaque, and glass, frost, skeleton placeholders, and interaction states are inapplicable.

`<TideRibbons className="your-ribbon-class" />` renders the same three decorative wave layers used in onboarding. The caller styles the `data-plane` layers and owns any motion. The SVGs are hidden from assistive technology.

The shared site header replaces the desktop Download navigation item with a GitHub mark and label. Mobile keeps Download and adds GitHub inside the dropdown. `githubHref` selects the repository; pass `null` to either navigation component to opt out. Get Ovelle continues to use the Download destination. `GitHubLink` composes `NavigationItem`, inherits material, frost, transparency and theme settings, supports `className` and anchor props, and opens the repository in a new tab with `noopener noreferrer`. Its exact Figma SVG is 16×16 in both themes. Hover, press, focus and disabled feedback come from the navigation control; selected, success, error and open states are inapplicable to the external action; count loading is described below.

```tsx
import { GitHubLink } from '@ovelle/ui';
<GitHubLink material="liquid-glass" glassFrost={35} />
<GitHubLink layout="menu" />
<GitHubLink starCount={0} />
<GitHubLink starCount={1337} />
<GitHubLink starCount={null} starsLoading />
```

Star counts are caller data: `starCount={undefined}` omits the badge, `null` displays an unavailable dash, and `0` is a valid count. Large values use compact notation with the exact count available to assistive technology and in the tooltip. `starsLoading` applies the dynamic `LoadingBoundary` to the badge while leaving the repository link usable. The badge reserves 40×24px and the compact control reserves 152×44px throughout loading. Both site navigation components accept `githubStarCount` and `githubStarsLoading`. Home reads the public repository API, shares the request through StrictMode, uses a five-second timeout, validates nonnegative integer counts and caches successful responses for 15 minutes. No authentication token is needed or shipped.

[Dynamic loading workflow](../../docs/design-system/skeleton-workflow.md). `LoadingBoundary` measures the actual mounted page layout and accepts `loading`, `label`, `regionClassName`, material settings and Skeleton props. Loading controls are inert; finishing loading restores the same mounted content. Initial requests need representative content or an expected layout. There is no Figma Skeleton sheet. DatePicker and Pagination are reusable controls, previewed at website `/components` and desktop `?components`.

All surfaces accept `material`, `glassFrost`, `reduceTransparency`, `className` and `style`. Native events and attributes are exposed on the appropriate HTML element. Icons and links are React nodes, so consumers can supply their own icon library or router link. IconAction requires an accessible label.

Section labels use content-based width, a 6px tone marker, an 8px internal gap, 12px vertical / 16px horizontal padding, and a 44px minimum height. These dimensions match the linked Figma masters.

## Design tokens

`@ovelle/ui/tokens.json` exports all 25 semantic Figma colors in Light/Dark modes. The stylesheet uses matching `--ov-surface-*`, `--ov-text-*`, `--ov-border-*`, `--ov-action-*` and `--ov-status-*` CSS variables. Semantic colors were resolved directly from the Figma variable collection; spacing, radius and component dimensions are implemented in the component stylesheet.

`tokens.json` is the maintained local color source. `src/tokens.css` is its
checked-in generated artifact, including derived RGB channels. After an authorized
token change with the required Figma evidence, run
`npm run tokens:generate -w @ovelle/ui`. Do not edit the generated CSS separately.
Package checks and builds run the generator's regression tests and compare its
output byte-for-byte with the checked-in stylesheet; they never silently rewrite it.
This local parity check does not synchronize or verify the current Figma variables.

## States and behavior

Hover, pressed and focus-visible states come from CSS automatically. Native inputs provide keyboard behavior; Select uses a source-matched combobox/listbox with arrow, Home/End, Enter, Escape and type-ahead handling. Checked/selected values can be controlled or uncontrolled. Native `details` drives FAQ; the mobile menu supports controlled or uncontrolled open state. SegmentedControl uses radios, including native arrow-key navigation. ConfirmationDialog uses `showModal()`, providing browser focus containment, Escape handling and restoration; the caller owns its open state. Keep the dialog mounted while toggling `open`.

Loading, success and validation are application state; components do not simulate network requests or downloads. Example:

```tsx
<Button state={saving ? 'loading' : saved ? 'success' : 'default'}
  onClick={saveContact}>Save contact</Button>
```

Pass `unavailable` to both DownloadCard and its DownloadAction when the download is unavailable. Navigation links use normal anchors; desktop renderer navigation targets should match your app routing. Responsive composition uses Tailwind (for example separate `hidden md:flex` and `md:hidden` navigation instances), rather than assuming one desktop breakpoint for every app.

`DownloadCard` uses a decorative Apple or Windows mark for the corresponding
`platform`, including unavailable cards. It follows the active text color in
either theme. Pass `icon` to replace it without changing the card's visible
platform title or download action. See [platform mark sources](assets/platform-marks-NOTICES.md).

## Continuous glass

`glassFrost` accepts any finite number: **0 = liquid → 100 = frosted**, default **35**. Decimals work; out-of-range values clamp and non-finite values fall back to 35. Change the provider for all components or override any individual surface. Bind it directly to your accessibility/settings slider; React updates its CSS variables immediately.

```tsx
<OvelleProvider material="liquid-glass" glassFrost={frost}
  reduceTransparency={reduceTransparency} reduceMotion={reduceMotion}
  theme="dark">
  {children}
</OvelleProvider>
```

Glass samples actual colors and content **behind** the component via `backdrop-filter`; keep the surface over real backgrounds to see it. Text/icons remain opaque. Panel blur progresses 0–40px; controls 0–24px; menu blur 8–32px. Pigmented and dark surfaces use stronger tint for readable labels. Reduce Transparency makes surfaces opaque without changing the frost setting. OS reduced-motion/reduced-transparency preferences and forced colors have CSS fallbacks; unsupported backdrop filtering uses opaque surfaces.

Native Figma GLASS refraction cannot be reproduced identically by CSS. Select menus and native checkbox/switch skins retain the Figma visual slots and exact Light/Dark SVGs. The glass tuner plugin edits Figma effects; it is not required at runtime in the apps. Student-plan Code Connect publishing is unavailable; use the checked-in manifest and the React export descriptions on the Figma assets.

## Adding custom components

Every new custom component belongs in both this shared package and the Figma **05 Components** sheet. Match the established tokens and Apple Design conventions, establish all applicable variants and states, and update the manifest and Figma asset description with its React export. Keep the sheet's horizontal family columns and vertical variant layout.

Compose existing parts with linked Figma instances and existing React components. For example, a new toolbar should contain instances of `Ovelle / Button` and `Ovelle / Field` in Figma and render `<Button>` and `<Field>` in React. Expose their nested properties rather than redrawing or detaching them. If an existing part needs a new capability, extend its source variant so other compositions can reuse it.

The repository's [AGENTS.md](../../AGENTS.md) records these requirements for future development. Updates propagate through instances within Figma and through imports within React; maintaining parity between Figma and code is an explicit development step.

## Verification

`npm run test -w @ovelle/ui`, `npm run check`, `npm run lint`, `npm run build`. Tests cover export coverage, semantic markup, state/label forwarding and continuous material values. Run `node scripts/check-figma-fidelity.mjs` and `node scripts/check-content-components.mjs` against the web preview and built desktop renderer. Set `OVELLE_PLAYWRIGHT_MODULE` if Playwright is installed elsewhere, and `OVELLE_PREVIEW_URL` for the desktop URL. Figma reference captures and source/variant inventories live in `docs/design-system/migration`. The fidelity check verifies native root dimensions for all 31 families, action child geometry/typography/states, keyboard/focus and exact SVG geometry; screenshots still require human inspection.

Compact Button loading/success states use icon-only content to preserve square geometry. Supply `aria-label` for a contextual accessible label.

## Website compositions

The website and Electron renderer share `apps/shared/Home.tsx`. Routing, HTTP requests and Electron's restricted native IPC stay in the apps. The following compositions reuse the public controls, cards, fields and labels; their native Figma component sets and nested property mappings are recorded in `figma-manifest.json`.

| Export | Props and behavior |
| --- | --- |
| `WorkflowPreview` | `stage` (`find`, `enrich`, `follow-up`), `onStageChange`, `layout`, `showControls`, `interactive`; hover/focus reveals source context. |
| `WorkflowSection` | Same stage/layout API, `onExplore(stage)`; desktop and mobile source layouts. |
| `MobileWorkflow` | `stage`, `onStageChange`, `onExplore(stage)`; source heights vary with stage. |
| `PinnedWorkflow` | Stage API, `motion`, `presentation`, optional overall `progress` (0–1), and optional `minPinnedViewportHeight` (701 CSS px by default); scroll fills each segment continuously and crossfades stages for 400 ms ease-out, reduced motion/short viewports show all three in normal flow. `presentation="stage"` renders the static Figma specimen. |
| `HeroWorkflowScene` | Stage API, `size` (`regular`, `compact`), `onExplore(stage)`; selector opens the linked stage sheet. |
| `HeroStageSheet` | `stage`, `onStageChange`, `open`, `onClose`, `presentation` (`modal`, `inline`), optional `titleId`/`refElement`; native modal keyboard/focus handling, solid material only. |
| `ProgramOverview` | `onOpportunityClick`, `onProgramClick`; reuses summary-density `FeatureCard`. |
| `EmailDownloadLink` | `onSend(email): Promise<void>`, optional controlled `state`; default/focused/sending/sent/invalid/error/disabled variants. Validation prevents sending, retries preserve the address, repeated submission cannot start duplicate requests. |
| `DeviceAwareDownloadCTA` | `releases: DesktopRelease[]`, optional `device`; OS recommendations retain manual architecture choices and availability from real R2 metadata. Mobile Home uses `EmailDownloadLink`. |

All visual compositions inherit Light/Dark and the provider's reduced-motion preference, accept `className`, and support material/frost/transparency overrides where the source has glass variants. Stage sheets have no glass variant; static compositions have no artificial loading/success states. Nested interactive components retain their own hover, pressed, focus and disabled behavior. `FeatureCard` adds `density="summary"`; `Field` adds `supportingText="hidden"` to preserve the email form's native field geometry without hiding validation semantics.

```tsx
<EmailDownloadLink onSend={async email => {
  const response = await fetch('/api/download-email', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  if (!response.ok || !(await response.json()).sent) throw new Error('Delivery unavailable');
}} />
```

See [source captures and implementation evidence](../../docs/design-system/migration/website-2026-10-11/README.md). Source motion uses the authored 120/220/350/400ms transitions and FAQ spring; OS/provider reduced motion removes interpolation. Run `check:figma`, `check:loading` and `check:website` in both consumers, plus `check:electron-downloads` against the built native app. The fidelity inventory now checks 31 families and independent email/mobile state dimensions. Figma and React remain separately maintained; Code Connect publishing requires an eligible Figma plan/seat.

The homepage uses the optional `PinnedWorkflow.renderWalkthrough` slot to compose its app examples. The slot receives the selected stage, an explicit stage selection handler, and normalized scroll progress while the section is pinned. In ordinary flow it receives the selected stage without scroll progress, so the example can change immediately for small screens and reduced motion. The default specimen retains its original stage controls.

### Site footer

Use `SiteFooter` at the end of a marketing layout, outside the main landmark. Pass
`homeHref` and the named `groups` of `{ label, href }` links owned by the app.
`className`, `contentClassName`, and `tideClassName` style the section, content, and art.
The surface is deliberately opaque. The existing Switch receives the provider
or component material, frost and reduced-transparency settings.
The decorative tide sits below both navigation columns, does no work offscreen, and respects system reduced motion.
The optional animation setting is saved in local storage and does not affect links.
Pass `tideMotion="static"` to keep the tide art still and omit the motion control.
See the [native Penpot variant mapping](./penpot-manifest.json) and the
[visual review](../../docs/design-system/migration/site-footer/README.md).

### File upload

`FileUpload` is a reusable single-file picker and drop target. Pass an accessible
`label`, a short `hint`, an optional native `accept` filter, and `onFile`. The
caller validates file type and size, owns processing and persistence, and passes
`fileName`, `error`, and `disabled` back to the component. `onInvalidDrop` handles
multiple or empty drops. The native file input remains keyboard-accessible.

```tsx
<FileUpload
  label="Event cover"
  hint="JPEG, PNG or WebP · up to 1 MB"
  accept="image/jpeg,image/png,image/webp"
  fileName={coverName}
  error={coverError}
  onFile={chooseCover}
/>
```

The component inherits theme, material, frost and reduced-transparency settings,
accepts wrapper `className` and `style` overrides, and shows default, dragging,
focus, disabled, selected-file and error states. It does not upload on its own;
network progress, success and cancellation belong to the caller's workflow.

`WorkspaceFolio` presents an onboarding draft in a sloped glass sheet with a separate action area. Pass `organizationName`, optional `eventTitle` (omitting it displays “Add later”), and shared buttons via `actions`. The schedule illustration is decorative. The caller owns navigation, submission, and pending states. The frame accepts `className` and the shared material, frost and transparency settings.

### DemoPointer

`DemoPointer` is a decorative arrow for guided walkthroughs. Pass a viewport
`point` in CSS pixels and set `pressed` during a simulated click. The tip stays
anchored to that point. Optional `travelMs` synchronizes curved travel with the
walkthrough's actions. Either the OS preference or `reduceMotion` skips travel
and press scaling, retaining a brief opacity cue. The compact SVG has an ink
arrow, white edge, and soft violet halo. It accepts `className` and never
intercepts input. Glass and transparency settings do not apply.

### Record rows and dialogs

Use `RecordRow` inside list items for an identity, optional leading visual, metadata, and contextual actions. Its `line` and `tile` layouts can show the same record with different densities. `onOpen` makes the title a keyboard-operable button. Place secondary controls in `actions` so they are never nested in the title button.

Mount `RecordDialog` while editing a record and unmount it on close. The native dialog supplies modal focus and Escape handling. Pass `busy` during a save, use `footer` for persistent actions, and use `bodyClassName` to arrange form groups. The body scrolls independently on short windows. Material settings use the provider or explicit overrides. Record rows are solid content with no glass treatment. Neither component animates by default.

```tsx
<li><RecordRow title={record.name} subtitle={record.detail} onOpen={openEditor} /></li>
{editing && <RecordDialog title="Edit record" busy={saving} onClose={closeEditor}>
  {editor}
</RecordDialog>}
```

### Account menu

Use `AccountMenu` for an avatar-triggered account popover. Pass `title`, optional
`subtitle`, and `onProfile`, `onSettings`, and `onSignOut` callbacks. The app owns
identity, modal destinations, and sign-out. `signOutDisabled` keeps destructive
navigation unavailable during a write. `onOpenChange` reports native popover
visibility. The public Button and browser popover supply keyboard activation,
light dismiss, and Escape. Continued Tab navigation uses normal button order.

The popover defaults to soft glass and accepts shared `material`, `glassFrost`,
and `reduceTransparency` props. It follows theme tokens and does not animate.
`className` styles the wrapper and `panelClassName` styles the popover. The
profile, settings, and sign-out actions have fixed meanings, so size, selected
state, and tone variants are not needed.

### Anchored dialog

Use `AnchoredDialog` for contextual editing that needs to stay near a trigger. Pass the clicked element as `anchor`, provide a short `title`, and conditionally render it while open. Give the trigger `aria-haspopup="dialog"` and keep `aria-expanded` in sync. Add `data-dialog-initial-focus` to an editable control when opening directly into a form. The dialog is nonmodal. It joins the browser top layer, adapts to viewport space, and dismisses on Escape, an outside press or the originating trigger unless it is busy. For an explicit Cancel control, pass children as a render function and call its dismiss argument. This gives that action the same focus-return behavior and short exit as the native trigger.

The default is soft glass. The component accepts `material`, `glassFrost`, `reduceTransparency`, `className`, and `contentClassName`. Reduce Transparency uses an opaque surface independently of the frost value. Reduced motion is inherited from the browser or the provider. The consuming app owns inputs, persistence, permissions, and handling changes that move or remove the trigger.

The schedule instance and its editable Penpot states are documented in [Schedule calendar](../../docs/design-system/schedule-calendar.md).

### Date and time picker

Use `DateTimePicker` for a local date and time without browser picker chrome. It composes the Ovelle `DatePicker` and a styled `Field` for exact 24-hour time. Pass the local draft as `value` with `onValueChange`. Each half can be incomplete while editing. The caller validates and converts the draft before persisting it. Use `readOnly`, `disabled`, `invalid` and `describedBy` for locked and validation states, and the shared material props for frost and transparency. Opening the calendar keeps it inside its parent, and Escape closes the calendar first. In a keyboard session, the calendar supports arrows, Home, End, and Page Up or Down.

[Editable Penpot states](https://design.penpot.app/?screen=viewer&file-id=51f2d744-23b9-8138-8008-f3bdd65662b2&page-id=b0bba1e7-a2a7-80b2-8009-06e68ad9e209&section=interactions&frame-id=b84657c8-151b-8084-8009-07fad84596e4) use the public Date and time picker asset and linked Date Picker and Field states. The app renders a tighter calendar below the date and time row and retains the parent dialog's scroll bounds.

### Drawer

`Drawer` is a controlled modal side panel for longer content. Set `open`, `title` and `onOpenChange`; pass content as children. It supports the shared material, frost, transparency and `className` props, plus `contentClassName` for the scrollable slot. Escape and Close dismiss the panel and focus returns to the opener. Set `dismissOnOutsideClick` to allow dismissal by clicking the backdrop; leave it disabled while an action must finish.

The [editable Penpot variants](https://design.penpot.app/?screen=workspace&team-id=51f2d744-23b9-8138-8008-f26e22c5d30e&file-id=51f2d744-23b9-8138-8008-f3bdd65662b2&page-id=2afdd151-2efd-80d3-8008-f3bd24d05187) show wide and narrow light and dark examples with a linked Ovelle Button. Penpot uses representative README text and static surface fills; the website loads actual Markdown, while glass sampling, continuous frost, reduced transparency and keyboard behavior are implemented in React. The closed state is not visible, and size and tone do not apply to the panel itself.

### Autocomplete

`Autocomplete` combines the shared search field and suggestion menu. Supply `value`, `onChange`, `options` (`{ value, label }`), and `onSelect`; the caller owns filtering and async requests. It supports keyboard navigation, loading and empty states, disabled state, material settings, and wrapper/menu class overrides.

### Drawer

`Drawer` is a controlled modal side panel for longer content. Set `open`, `title` and `onOpenChange`; pass content as children. It supports the shared material, frost, transparency and `className` props, plus `contentClassName` for the scrollable slot. Escape and Close dismiss the panel and focus returns to the opener.

The [editable Penpot variants](https://design.penpot.app/?screen=workspace&team-id=51f2d744-23b9-8138-8008-f26e22c5d30e&file-id=51f2d744-23b9-8138-8008-f3bdd65662b2&page-id=2afdd151-2efd-80d3-8008-f3bd24d05187) show wide and narrow light and dark examples with a linked Ovelle Button. Penpot uses representative README text and static surface fills; the website loads actual Markdown, while glass sampling, continuous frost, reduced transparency and keyboard behavior are implemented in React. The closed state is not visible, and size and tone do not apply to the panel itself.
